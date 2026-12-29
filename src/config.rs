//! 配置解析、凭据读取与启动/热重载前约束校验模块。
//!
//! 定义全部 `config.toml` 反序列化结构（统一启用 `deny_unknown_fields` 防止字段拼写错误静默失效）。
//! 凭据字段优先读取直填值，仅当直填为空且显式配置 `*_env` 时才读取 shell 环境变量。
use super::*;
use std::collections::{HashMap, HashSet};
type Map = HashMap<String, String>;
type Ids = HashMap<String, i64>;

/// serde 默认布尔值 `true`。
fn yes() -> bool {
    true
}
/// 后端默认心跳间隔（毫秒）。
fn beat() -> u64 {
    15000
}
/// 后端默认重连间隔（毫秒）。
fn delay() -> u64 {
    3000
}

/// 服务顶层配置结构，与 `config.toml` 一一对应。
#[derive(Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Config {
    pub server: Server,
    pub database: Database,
    pub identity: Identity,
    pub verification: Verification,
    pub smtp: Smtp,
    pub message: Message,
    pub media: Media,
    pub webui: Web,
    pub bots: Vec<Bot>,
}

/// 进程日志输出与格式配置。
#[derive(Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Server {
    /// `tracing_subscriber` 日志过滤表达式（如 `info`、`kasane=debug`），支持热重载。
    pub log_level: String,
    /// 是否输出 JSON 格式日志；变更需重启生效。
    pub json: bool,
    /// 可选滚动日志文件目录；变更需重启生效。
    pub log_dir: Option<String>,
}

/// SQLite 数据库路径与锁等待配置（变更需重启生效）。
#[derive(Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Database {
    pub path: String,
    /// SQLite `busy_timeout`，单位为毫秒，范围 1–120000。
    pub busy_timeout_ms: u64,
}

/// 身份映射、绑定模式、用户命令及自定义提示文案配置。
#[derive(Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Identity {
    /// 全局默认绑定模式：`disabled`、`optional` 或 `required`。
    pub mode: String,
    /// 验证方式：`none`、`qq_email` 或 `admin`。
    pub verification: String,
    /// 是否允许群聊内执行全部绑定命令（含生成 `/link` 口令）；缺省为 `true`。
    #[serde(default = "yes")]
    pub allow_group_binding: bool,
    /// 新分配虚拟用户 ID 位数（8–12 位）。
    pub virtual_id_length: u32,
    /// 新分配虚拟群 ID 位数（8–12 位）。
    pub group_id_length: u32,
    /// 禁止自助免认证绑定占用的真实 QQ 号列表。
    pub protected_qq: Vec<i64>,
    /// 分配虚拟用户 ID 时跳过的保留号段。
    pub reserved_ids: Vec<i64>,
    /// 在 `required` 模式下免绑定放行的虚拟 ID 白名单。
    pub whitelist: Vec<i64>,
    pub commands: Commands,
    pub prompt: Prompt,
    #[serde(default)]
    pub messages: IdentityMessages,
}

/// 可热重载的绑定/认证/邮件/命令错误回复模板集合。
///
/// 缺失单字段时回退到 `Default`；启用 `deny_unknown_fields` 以拒绝拼写错误。
#[derive(Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct IdentityMessages {
    pub bound_unverified: String,
    pub smtp_unconfigured: String,
    pub admin_submitted: String,
    pub email_send_failed: String,
    pub code_sent: String,
    pub verify_success: String,
    pub link_token: String,
    pub link_success: String,
    pub binding_disabled: String,
    pub private_only: String,
    pub status_text: String,
    pub unbind_confirm: String,
    pub unbind_success: String,
    pub rebind_confirm: String,
    pub help_text: String,
    pub email_subject: String,
    pub email_body: String,
    pub err_invalid: String,
    pub err_missing: String,
    pub err_conflict: String,
    pub err_denied: String,
    pub err_expired: String,
    pub err_rate: String,
    pub err_internal: String,
}
impl Default for IdentityMessages {
    fn default() -> Self {
        Self {
            bound_unverified: "已绑定（未经验证）".into(),
            smtp_unconfigured: "管理员尚未配置 SMTP，无法邮件认证。".into(),
            admin_submitted: "已提交管理员审核".into(),
            email_send_failed: "SMTP 发送失败，请稍后重试".into(),
            code_sent: "验证码已发送至 {email}，请在 {expires} 秒内使用 {verify_cmd} <验证码> 完成绑定。".into(),
            verify_success: "验证成功！如需在群聊中使用同一身份，请先私聊发送 {link_cmd} 获取一次性口令，再到目标群发送 {link_cmd} <口令>。".into(),
            link_token: "仅在目标群中向本 Bot 发送 {link_cmd} {token}，120 秒有效。请勿转发。".into(),
            link_success: "身份已关联".into(),
            binding_disabled: "绑定功能已关闭".into(),
            private_only: "请私聊 Bot 操作，不要在群内发送账号或验证码。".into(),
            status_text: "虚拟 ID：{vid}，绑定：{qq}，认证：{method}".into(),
            unbind_confirm: "请发送 {unbind_cmd} confirm 确认解绑".into(),
            unbind_success: "已解绑".into(),
            rebind_confirm: "请发送 {rebind_cmd} <新QQ号> confirm".into(),
            help_text: "{bind_cmd} <QQ号> · {verify_cmd} <验证码> · {status_cmd} · {unbind_cmd} · {rebind_cmd} <新QQ号> confirm · {link_cmd}".into(),
            email_subject: "[Kasane] QQ 账号绑定验证码".into(),
            email_body: "验证码：{code}，有效期 {expires} 秒。如非本人操作，请忽略，切勿转发。".into(),
            err_invalid: "参数或数据格式错误".into(),
            err_missing: "未找到对应场景的身份或消息".into(),
            err_conflict: "身份冲突或绑定状态不匹配".into(),
            err_denied: "权限不足".into(),
            err_expired: "上下文已失效或可用次数已耗尽".into(),
            err_rate: "请求过于频繁".into(),
            err_internal: "内部处理失败".into(),
        }
    }
}
impl IdentityMessages {
    /// 以单遍扫描方式替换模板中的 `{key}` 占位符，避免替换结果被二次递归展开。
    pub fn render(template: &str, vars: &[(&str, &str)]) -> String {
        let mut out = String::with_capacity(template.len() + 32);
        let mut rest = template;
        while let Some(start) = rest.find('{') {
            out.push_str(&rest[..start]);
            let after = &rest[start + 1..];
            if let Some(end) = after.find('}') {
                let key = &after[..end];
                if let Some((_, val)) = vars.iter().find(|(k, _)| *k == key) {
                    out.push_str(val);
                    rest = &after[end + 1..];
                    continue;
                }
            }
            out.push('{');
            rest = after;
        }
        out.push_str(rest);
        out
    }
    /// 将 `Fault` 映射为面向聊天用户的自定义错误回复文案；未单独配置的错误回退到默认 `Display`。
    pub fn fault_message(&self, f: Fault) -> String {
        match f {
            Fault::Invalid => self.err_invalid.clone(),
            Fault::Missing => self.err_missing.clone(),
            Fault::Conflict => self.err_conflict.clone(),
            Fault::Denied => self.err_denied.clone(),
            Fault::Expired => self.err_expired.clone(),
            Fault::Rate => self.err_rate.clone(),
            Fault::Internal => self.err_internal.clone(),
            other => other.to_string(),
        }
    }
    pub fn validate(&self) -> Result<()> {
        let check = |s: &str, max_len: usize, allow_newline: bool| {
            !s.trim().is_empty()
                && s.len() <= max_len
                && !s.contains(['\0', '\r'])
                && (allow_newline || !s.contains('\n'))
        };
        ensure!(
            check(&self.email_subject, 200, false),
            "identity.messages.email_subject"
        );
        for s in [
            &self.bound_unverified,
            &self.smtp_unconfigured,
            &self.admin_submitted,
            &self.email_send_failed,
            &self.code_sent,
            &self.verify_success,
            &self.link_token,
            &self.link_success,
            &self.binding_disabled,
            &self.private_only,
            &self.status_text,
            &self.unbind_confirm,
            &self.unbind_success,
            &self.rebind_confirm,
            &self.help_text,
            &self.email_body,
            &self.err_invalid,
            &self.err_missing,
            &self.err_conflict,
            &self.err_denied,
            &self.err_expired,
            &self.err_rate,
            &self.err_internal,
        ] {
            ensure!(check(s, 2048, true), "identity.messages");
        }
        ensure!(
            self.email_body.contains("{code}"),
            "identity.messages.email_body_code"
        );
        ensure!(
            self.link_token.contains("{token}"),
            "identity.messages.link_token"
        );
        Ok(())
    }
}
/// 内部绑定相关用户命令前缀配置（不得为空、含空格或重复）。
#[derive(Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Commands {
    pub bind: String,
    pub verify: String,
    pub unbind: String,
    pub rebind: String,
    pub status: String,
    pub help: String,
    pub link: String,
}
/// `required` 模式下未绑定用户发言时触发的自动提示配置。
#[derive(Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Prompt {
    pub enabled: bool,
    pub cooldown_seconds: i64,
    pub message: String,
}
/// 验证码长度、有效期、尝试次数及发信频率限制配置。
#[derive(Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Verification {
    pub code_length: usize,
    pub expire_seconds: i64,
    pub resend_interval_seconds: i64,
    pub max_attempts: i64,
    pub max_per_user_per_hour: i64,
    pub max_per_email_per_hour: i64,
    pub global_per_hour: i64,
}
/// QQ 邮箱验证码 SMTP 发信配置（凭据优先读 `password`，留空再读 `password_env`）。
#[derive(Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Smtp {
    pub enabled: bool,
    pub host: String,
    pub port: u16,
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub password_env: String,
    pub from: String,
}
/// OneBot 消息格式转换、回复上下文窗口与正文持久化策略配置。
#[derive(Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Message {
    pub format: String,
    pub mention: String,
    pub unsupported: String,
    pub context_ttl_seconds: i64,
    pub max_replies: i64,
    pub message_cache_ttl_seconds: i64,
    pub record_content: bool,
}
/// 默认 PNG 无损压缩触发阈值（2 MB，十进制字节）。
fn default_compress_threshold() -> usize {
    2_000_000
}
/// 默认 `oxipng` 优化预设等级（均衡档 `2`）。
fn default_compress_level() -> u8 {
    2
}
/// 允许配置的最大媒体下载体积上限（20 MB，用于配合 PNG 压缩）。
pub(crate) const MAX_DOWNLOAD_LIMIT: usize = 20_000_000;
/// QQ 官方 `/files` 单次 `file_data` 直接上传体积上限（5 MB）。
pub(crate) const MAX_UPLOAD_BYTES: usize = 5_000_000;

/// 媒体下载限额与 PNG 压缩配置。
#[derive(Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Media {
    pub max_download_bytes: usize,
    pub download_timeout_seconds: u64,
    #[serde(default)]
    pub compress_enabled: bool,
    #[serde(default = "default_compress_threshold")]
    pub compress_threshold_bytes: usize,
    #[serde(default = "default_compress_level")]
    pub compress_level: u8,
}
/// 嵌入式 WebUI 管理台监听与管理员密码配置。
#[derive(Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Web {
    pub enabled: bool,
    pub listen: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub password_env: String,
}
/// 单个 QQ 官方 Bot 实例及其关联后端连接配置。
#[derive(Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Bot {
    pub id: String,
    pub enabled: bool,
    pub app_id: String,
    #[serde(default)]
    pub app_secret: String,
    #[serde(default)]
    pub app_secret_env: String,
    #[serde(default)]
    pub self_id: i64,
    pub transport: String,
    pub mode: Option<String>,
    #[serde(default)]
    pub group_modes: Map,
    #[serde(default)]
    pub groups: Ids,
    pub webhook: Option<Hook>,
    pub backends: Vec<Backend>,
}
impl Bot {
    /// 判断 Bot 本体是否需要重建（接入方式、Webhook 监听、凭据或身份标识变化）。
    pub fn core_changed(&self, other: &Self) -> bool {
        self.id != other.id
            || self.enabled != other.enabled
            || self.app_id != other.app_id
            || self.app_secret != other.app_secret
            || self.app_secret_env != other.app_secret_env
            || self.transport != other.transport
            || self.webhook != other.webhook
            || (other.self_id != 0 && self.self_id != other.self_id)
    }
}
/// QQ 官方 Webhook 回调监听地址与路由路径。
#[derive(Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Hook {
    pub listen: String,
    pub path: String,
}
/// 单个 OneBot v11 下游后端连接（`ws_reverse`/`ws`/`http`/`http_post`）及过滤权限配置。
#[derive(Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Backend {
    pub id: String,
    pub enabled: bool,
    pub r#type: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub listen: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub access_token: String,
    #[serde(default)]
    pub access_token_env: String,
    #[serde(default)]
    pub secret: String,
    #[serde(default)]
    pub secret_env: String,
    #[serde(default)]
    pub headers: Map,
    #[serde(default = "delay")]
    pub reconnect_interval_ms: u64,
    #[serde(default = "beat")]
    pub heartbeat_interval_ms: u64,
    #[serde(default)]
    pub retries: u8,
    #[serde(default = "yes")]
    pub allow_actions: bool,
    #[serde(default = "yes")]
    pub allow_send: bool,
    #[serde(default)]
    pub allow_manage: bool,
    #[serde(default)]
    pub verified_only: bool,
    #[serde(default)]
    pub events: Vec<String>,
    #[serde(default)]
    pub groups: Vec<i64>,
    #[serde(default)]
    pub deny_groups: Vec<i64>,
    #[serde(default)]
    pub users: Vec<i64>,
}
/// 仅从当前进程的 shell 环境变量读取可选值（不再读取 `.env` 文件）。
pub fn optional_env(k: &str) -> Option<String> {
    std::env::var(k).ok()
}

/// 读取必填且非空的 shell 环境变量。
pub fn env(k: &str) -> Result<String> {
    let s = optional_env(k).with_context(|| format!("缺少环境变量 {k}"))?;
    ensure!(!s.is_empty(), "{k} 不能为空");
    Ok(s)
}

/// 解析可选凭据：优先使用直填字段 `direct`，否则按 `env_name` 读取环境变量。
pub fn resolve_optional_secret(direct: &str, env_name: &str) -> Option<String> {
    if !direct.is_empty() {
        return Some(direct.to_string());
    }
    if env_name.is_empty() {
        return None;
    }
    optional_env(env_name).filter(|s| !s.is_empty())
}

/// 解析必填凭据：优先使用直填字段 `direct`，否则按 `env_name` 读取环境变量。
pub fn resolve_secret(direct: &str, env_name: &str) -> Result<String> {
    if !direct.is_empty() {
        return Ok(direct.to_string());
    }
    if !env_name.is_empty() {
        return env(env_name);
    }
    bail!("未配置凭据（请在 config.toml 中直接填写对应字段）")
}

/// 校验 HTTP/WS 路由路径：必须以 `/` 开头且不含通配符、查询串或片段符。
pub fn path_ok(s: &str) -> bool {
    s.starts_with('/') && !s.contains(['{', '}', '*', '?', '#'])
}
impl Config {
    /// 执行启动前与保存前全量配置合法性校验，覆盖范围、命令唯一性、监听端口冲突与凭据完整性。
    pub fn validate(&self) -> Result<()> {
        ensure!(
            !self.database.path.is_empty() && (1..=120000).contains(&self.database.busy_timeout_ms),
            "database.path/busy_timeout_ms"
        );
        ensure!(
            self.identity.prompt.cooldown_seconds >= 0
                && !self.identity.prompt.message.trim().is_empty()
                && self.identity.prompt.message.len() <= 2048
                && !self.identity.prompt.message.contains(['\0', '\r']),
            "identity.prompt"
        );
        self.identity.messages.validate()?;
        let i = &self.identity;
        let v = &self.verification;
        ensure!(
            (8..=12).contains(&i.virtual_id_length) && (8..=12).contains(&i.group_id_length),
            "identity.*_id_length"
        );
        ensure!(
            matches!(i.verification.as_str(), "none" | "qq_email" | "admin"),
            "identity.verification"
        );
        ensure!(
            (6..=10).contains(&v.code_length)
                && (30..=3600).contains(&v.expire_seconds)
                && v.max_attempts > 0
                && v.resend_interval_seconds >= 0
                && v.global_per_hour > 0
                && v.max_per_email_per_hour > 0
                && v.max_per_user_per_hour > 0,
            "verification"
        );
        let c = &i.commands;
        let mut seen = HashSet::new();
        for k in [
            &c.bind, &c.verify, &c.unbind, &c.rebind, &c.status, &c.help, &c.link,
        ] {
            ensure!(
                !k.is_empty() && !k.contains(char::is_whitespace) && seen.insert(k),
                "identity.commands"
            )
        }
        let m = &self.message;
        ensure!(
            matches!(m.format.as_str(), "array" | "string")
                && matches!(m.mention.as_str(), "strip" | "keep" | "at")
                && matches!(
                    m.unsupported.as_str(),
                    "reject" | "ignore" | "fallback_text"
                )
                && (1..=86400).contains(&m.context_ttl_seconds)
                && m.message_cache_ttl_seconds >= m.context_ttl_seconds
                && m.max_replies > 0,
            "message"
        );
        ensure!(
            (1..=MAX_DOWNLOAD_LIMIT).contains(&self.media.max_download_bytes)
                && (1..=120).contains(&self.media.download_timeout_seconds)
                && (1..=MAX_DOWNLOAD_LIMIT).contains(&self.media.compress_threshold_bytes)
                && self.media.compress_level <= 6,
            "media"
        );
        if self.smtp.enabled {
            ensure!(
                self.smtp.port > 0 && !self.smtp.host.is_empty(),
                "smtp.host/port"
            );
            self.smtp.client()?;
            self.smtp.from.parse::<lettre::message::Mailbox>()?;
        }
        let mut ports = HashSet::new();
        let mut listen = |s: &str| -> Result<()> {
            let addr = s.parse::<std::net::SocketAddr>().context("listen")?;
            ensure!(addr.port() != 0 && ports.insert(addr), "重复监听 {s}");
            Ok(())
        };
        if self.webui.enabled {
            listen(&self.webui.listen)?;
            if !self.webui.password.is_empty() {
                ensure!(
                    self.webui.password.len() >= 12,
                    "webui.password 至少 12 字符"
                );
            }
        }
        let mode = |x: &str| -> Result<()> {
            ensure!(
                matches!(x, "optional" | "disabled" | "required"),
                "identity.mode: {x}"
            );
            ensure!(
                x != "required" || i.verification != "qq_email" || self.smtp.enabled,
                "required 需要配置 SMTP"
            );
            Ok(())
        };
        mode(&i.mode)?;
        let mut ids = HashSet::new();
        let mut apps = HashSet::new();
        let mut bots = HashSet::new();
        for b in self.bots.iter().filter(|b| b.enabled) {
            ensure!(
                bots.insert(&b.id)
                    && !b.id.is_empty()
                    && apps.insert(&b.app_id)
                    && number(&b.app_id).is_ok()
                    && (b.self_id == 0 || b.self_id > 0 && ids.insert(b.self_id)),
                "bots.{} id/app_id/self_id 冲突或无效",
                b.id
            );
            resolve_secret(&b.app_secret, &b.app_secret_env)
                .with_context(|| format!("bots.{}.app_secret 未配置", b.id))?;
            for x in b.mode.iter().chain(b.group_modes.values()) {
                mode(x)?
            }
            match b.transport.as_str() {
                "webhook" => {
                    let h = b.webhook.as_ref().context("bots.webhook")?;
                    ensure!(path_ok(&h.path), "webhook.path");
                    listen(&h.listen)?
                }
                "ws" => {}
                _ => bail!("bots.transport"),
            }
            let mut names = HashSet::new();
            for a in b.backends.iter().filter(|a| a.enabled) {
                ensure!(
                    !a.id.is_empty()
                        && names.insert(&a.id)
                        && (500..=3600000).contains(&a.heartbeat_interval_ms)
                        && (100..=60000).contains(&a.reconnect_interval_ms)
                        && a.retries <= 8,
                    "backends.{} id/interval/retries",
                    a.id
                );
                for (k, val) in &a.headers {
                    let name = axum::http::HeaderName::from_bytes(k.as_bytes())
                        .context("backends.headers")?;
                    ensure!(
                        !matches!(
                            name.as_str(),
                            "authorization" | "host" | "x-self-id" | "x-client-role"
                        ) && axum::http::HeaderValue::from_str(val).is_ok(),
                        "backends.headers"
                    );
                }
                match a.r#type.as_str() {
                    "ws" | "http" => {
                        listen(&a.listen)?;
                        ensure!(
                            !a.access_token.is_empty() || !a.access_token_env.is_empty(),
                            "{}.access_token 未配置",
                            a.id
                        );
                        ensure!(a.path.is_empty() || path_ok(&a.path), "backends.path")
                    }
                    "http_post" | "ws_reverse" => {
                        let u = reqwest::Url::parse(&a.url).context("backends.url")?;
                        ensure!(
                            u.host().is_some()
                                && if a.r#type == "http_post" {
                                    matches!(u.scheme(), "http" | "https")
                                } else {
                                    matches!(u.scheme(), "ws" | "wss")
                                },
                            "backends.url"
                        )
                    }
                    _ => bail!("backends.type"),
                }
                if !a.access_token.is_empty() || !a.access_token_env.is_empty() {
                    resolve_secret(&a.access_token, &a.access_token_env)?;
                }
                if !a.secret.is_empty() || !a.secret_env.is_empty() {
                    resolve_secret(&a.secret, &a.secret_env)?;
                }
            }
        }
        Ok(())
    }
}
