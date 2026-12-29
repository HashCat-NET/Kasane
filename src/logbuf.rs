//! 实时 `tracing` 日志环形缓冲与广播模块。
//!
//! 维护固定容量的内存日志队列并向 WebUI SSE 流推送增量事件。
//! SECURITY: 敏感字段名与常见凭据前缀在入队前统一脱敏，且单条消息会按长度截断。
use super::*;
use std::{
    collections::{BTreeSet, VecDeque},
    sync::Mutex,
};
use tokio::sync::broadcast;
use tracing::{
    Event,
    field::{Field, Visit},
};
use tracing_subscriber::{Layer, layer::Context as LayerContext};

/// 环形缓冲保留的最大日志条数。
const MAX_ENTRIES: usize = 1000;
/// 实时广播通道容量；慢消费者滞后会收到 `Lagged` 通知。
const CHANNEL_CAPACITY: usize = 256;

/// 单条已脱敏的结构化日志记录。
#[derive(Clone, Debug, serde::Serialize)]
pub struct LogEntry {
    /// 单调递增序列号，从 1 开始，用于增量拉取与去重。
    pub seq: u64,
    /// 写入缓冲时的 Unix 毫秒时间戳。
    pub ts: i64,
    /// 小写日志级别名称（如 `info`、`warn`）。
    pub level: String,
    /// `tracing` 事件目标模块路径。
    pub target: String,
    /// 已脱敏并截断后的日志正文。
    pub message: String,
    /// 除 `message` 外的结构化字段；为空时不序列化。
    #[serde(skip_serializing_if = "serde_json::Map::is_empty")]
    pub fields: serde_json::Map<String, Value>,
}

/// 受互斥锁保护的缓冲状态。
struct Inner {
    /// 下一条日志将分配的序列号。
    next_seq: u64,
    /// 因超出 `MAX_ENTRIES` 被淘汰的累计条数。
    dropped: u64,
    /// 按时间顺序排列的有界日志队列。
    entries: VecDeque<LogEntry>,
}

/// 线程安全的内存日志缓冲与广播器。
///
/// 通过 `Arc<LogBuffer>` 在 `tracing` 图层与 WebUI 查询/SSE 接口间共享；
/// 推送时先在锁内更新队列并释放锁，再向 `broadcast::Sender` 发送克隆副本。
pub struct LogBuffer {
    inner: Mutex<Inner>,
    tx: broadcast::Sender<LogEntry>,
}

impl LogBuffer {
    /// 创建带预分配队列和广播通道的日志缓冲。
    pub fn new() -> Arc<Self> {
        let (tx, _) = broadcast::channel(CHANNEL_CAPACITY);
        Arc::new(Self {
            inner: Mutex::new(Inner {
                next_seq: 1,
                dropped: 0,
                entries: VecDeque::with_capacity(MAX_ENTRIES),
            }),
            tx,
        })
    }

    /// 脱敏消息文本并写入环形缓冲，随后向所有活跃订阅者广播。
    ///
    /// NOTE: `fields` 应已由 `FieldVisitor` 完成键名与字符串值脱敏。
    pub fn push(
        &self,
        level: String,
        target: String,
        message: String,
        fields: serde_json::Map<String, Value>,
    ) {
        let entry = {
            // THREADING: 锁中毒时仍恢复内部数据，避免日志写入触发级联 panic。
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let seq = inner.next_seq;
            inner.next_seq += 1;
            let entry = LogEntry {
                seq,
                ts: chrono::Utc::now().timestamp_millis(),
                level,
                target,
                message: scrub_text(&message),
                fields,
            };
            if inner.entries.len() >= MAX_ENTRIES {
                inner.entries.pop_front();
                inner.dropped += 1;
            }
            inner.entries.push_back(entry.clone());
            entry
        };
        let _ = self.tx.send(entry);
    }

    /// 订阅后续新写入的日志事件。
    pub fn subscribe(&self) -> broadcast::Receiver<LogEntry> {
        self.tx.subscribe()
    }

    /// 按游标、最低级别、模块前缀和关键字查询缓冲日志。
    ///
    /// `limit` 会被钳制在 `1..=500`；匹配结果超过 `limit` 时仅保留最新的部分。
    /// 返回 JSON 同时包含当前缓冲中出现过的全部模块名列表 `targets`、最新序列号和累计淘汰数。
    pub fn query(
        &self,
        after: u64,
        level: Option<&str>,
        target: Option<&str>,
        search: Option<&str>,
        limit: usize,
    ) -> Value {
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let min_rank = level.map(level_rank).unwrap_or(0);
        let target_filter = target.map(str::trim).filter(|s| !s.is_empty());
        let q_lower = search
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase);
        let limit = limit.clamp(1, 500);
        let mut targets = BTreeSet::new();
        let mut matched = Vec::new();
        for entry in &inner.entries {
            targets.insert(entry.target.clone());
            if entry.seq <= after {
                continue;
            }
            if min_rank > 0 && level_rank(&entry.level) < min_rank {
                continue;
            }
            if let Some(tf) = target_filter
                && !entry.target.eq_ignore_ascii_case(tf)
                && !entry.target.starts_with(tf)
            {
                continue;
            }
            if let Some(ref ql) = q_lower {
                let in_msg = entry.message.to_lowercase().contains(ql);
                let in_target = entry.target.to_lowercase().contains(ql);
                let in_fields = entry.fields.iter().any(|(k, v)| {
                    k.to_lowercase().contains(ql) || v.to_string().to_lowercase().contains(ql)
                });
                if !in_msg && !in_target && !in_fields {
                    continue;
                }
            }
            matched.push(entry.clone());
        }
        if matched.len() > limit {
            matched = matched.split_off(matched.len() - limit);
        }
        let latest_seq = inner.next_seq.saturating_sub(1);
        json!({
            "entries": matched,
            "latest_seq": latest_seq,
            "dropped": inner.dropped,
            "capacity": MAX_ENTRIES,
            "targets": targets.into_iter().collect::<Vec<_>>(),
        })
    }
}

/// 创建接入 `tracing_subscriber` 的内存日志采集层。
pub fn layer(buf: Arc<LogBuffer>) -> BufferLayer {
    BufferLayer { buf }
}

/// 将 `tracing` 事件转入 `LogBuffer` 的订阅器图层。
pub struct BufferLayer {
    buf: Arc<LogBuffer>,
}

impl<S: tracing::Subscriber> Layer<S> for BufferLayer {
    fn on_event(&self, event: &Event<'_>, _ctx: LayerContext<'_, S>) {
        let meta = event.metadata();
        let mut visitor = FieldVisitor::default();
        event.record(&mut visitor);
        self.buf.push(
            meta.level().as_str().to_lowercase(),
            meta.target().to_string(),
            visitor.message,
            visitor.fields,
        );
    }
}

/// 采集单条 `tracing` 事件中的 `message` 与结构化字段，并执行敏感字段脱敏。
#[derive(Default)]
struct FieldVisitor {
    message: String,
    fields: serde_json::Map<String, Value>,
}

impl FieldVisitor {
    /// 根据字段名决定原样记录、脱敏或替换字符串中的凭据片段。
    fn record_val(&mut self, field: &Field, value: Value) {
        let name = field.name();
        if name == "message" {
            self.message = match value {
                Value::String(s) => s,
                other => other.to_string(),
            };
            return;
        }
        if is_sensitive_key(name) {
            self.fields.insert(name.to_string(), json!("[redacted]"));
        } else if let Value::String(s) = value {
            self.fields.insert(name.to_string(), json!(scrub_text(&s)));
        } else {
            self.fields.insert(name.to_string(), value);
        }
    }
}

impl Visit for FieldVisitor {
    fn record_debug(&mut self, field: &Field, value: &dyn std::fmt::Debug) {
        self.record_val(field, json!(format!("{value:?}")));
    }
    fn record_str(&mut self, field: &Field, value: &str) {
        self.record_val(field, json!(value));
    }
    fn record_i64(&mut self, field: &Field, value: i64) {
        self.record_val(field, json!(value));
    }
    fn record_u64(&mut self, field: &Field, value: u64) {
        self.record_val(field, json!(value));
    }
    fn record_bool(&mut self, field: &Field, value: bool) {
        self.record_val(field, json!(value));
    }
}

/// 将日志级别名称映射为可比较的优先级数值；未知级别返回 0。
fn level_rank(level: &str) -> u8 {
    match level.to_ascii_lowercase().as_str() {
        "trace" => 1,
        "debug" => 2,
        "info" => 3,
        "warn" | "warning" => 4,
        "error" => 5,
        _ => 0,
    }
}

/// 判断字段名是否包含常见敏感凭据关键词（大小写不敏感）。
fn is_sensitive_key(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    [
        "secret",
        "token",
        "password",
        "passwd",
        "authorization",
        "cookie",
        "csrf",
        "otp",
        "signature",
        "api_key",
        "app_secret",
        "access_token",
    ]
    .iter()
    .any(|needle| k.contains(needle))
}

/// 对日志文本中的常见认证头/查询参数凭据值进行原地遮蔽，并按 UTF-8 字符边界截断至 1024 字节。
fn scrub_text(input: &str) -> String {
    let mut out = input.to_string();
    for prefix in [
        "Bearer ",
        "QQBot ",
        "access_token=",
        "clientSecret=",
        "password=",
    ] {
        if let Some(pos) = out.find(prefix) {
            let start = pos + prefix.len();
            let end = out[start..]
                .find(|c: char| c.is_whitespace() || matches!(c, '&' | '"' | '\'' | ',' | ';'))
                .map(|rel| start + rel)
                .unwrap_or(out.len());
            if end > start {
                out.replace_range(start..end, "[redacted]");
            }
        }
    }
    const MAX_LEN: usize = 1024;
    if out.len() > MAX_LEN {
        // INVARIANT: 向前回退到合法 UTF-8 字符边界，避免 truncate 触发 panic。
        let mut end = MAX_LEN;
        while !out.is_char_boundary(end) {
            end -= 1;
        }
        out.truncate(end);
        out.push('…');
    }
    out
}
