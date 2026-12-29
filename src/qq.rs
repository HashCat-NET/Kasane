//! QQ 官方开放平台 v2 接入模块。
//!
//! 封装 `api.bot.qq.com` 访问令牌单飞刷新、限流与 API 调用、Webhook Ed25519 签名校验，
//! 以及官方 WebSocket 网关重连与分片入队。
use super::*;
use axum::{
    Json, Router,
    body::Bytes,
    http::{HeaderMap, StatusCode},
    routing::post,
};
use ed25519_dalek::{Signature, Signer, SigningKey};
use futures_util::{SinkExt, StreamExt};
use tokio::sync::{Mutex, OnceCell, mpsc};
/// 单飞令牌缓存槽；同一时刻只发起一次令牌申请请求。
type Token = Arc<OnceCell<(String, i64)>>;

/// QQ 官方 API v2 客户端。
///
/// 持有 Bot 凭据、单飞访问令牌缓存、并发信号量（上限 8）、429 冷却时间戳及调用统计计数。
/// THREADING: 允许通过 `Arc<Api>` 在多个任务间并发调用；网络请求期间不持有 `token` 互斥锁。
pub struct Api {
    pub app: String,
    secret: String,
    pub base: String,
    client: reqwest::Client,
    token: Mutex<Token>,
    /// 当前令牌过期的 Unix 秒级时间戳；失效时置 0。
    pub expires: AtomicI64,
    pub calls: AtomicI64,
    pub failures: AtomicI64,
    /// 累计上游请求耗时，单位为毫秒。
    pub millis: AtomicI64,
    /// 收到 HTTP 429 后暂停新请求的截至 Unix 秒级时间戳。
    blocked: AtomicI64,
    slots: tokio::sync::Semaphore,
}
impl Api {
    /// 创建指向官方 API 网关的客户端，禁用重定向并设置 20 秒请求超时。
    pub fn new(app: String, secret: String) -> Result<Self> {
        Ok(Self {
            app,
            secret,
            base: "https://api.bot.qq.com".into(),
            client: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(20))
                .build()?,
            token: Mutex::default(),
            expires: 0.into(),
            calls: 0.into(),
            failures: 0.into(),
            millis: 0.into(),
            blocked: 0.into(),
            slots: tokio::sync::Semaphore::new(8),
        })
    }
    /// 获取有效的 `AppAccessToken`，在过期前 55 秒内自动合并并发刷新。
    pub async fn access(&self) -> Result<String> {
        let cell = {
            let mut g = self.token.lock().await;
            if g.get().is_some_and(|(_, t)| *t <= now() + 55) {
                *g = Arc::default()
            }
            g.clone()
        };
        let pair = cell
            .get_or_try_init(|| async {
                let v = read(
                    self.client
                        .post(format!("{}/app/getAppAccessToken", self.base))
                        .json(&json!({"appId":self.app,"clientSecret":self.secret}))
                        .send()
                        .await,
                )
                .await?;
                let token = string(&v["access_token"])?;
                let end = now() + int(&v["expires_in"])?.min(86400);
                self.expires.store(end, Relaxed);
                Ok::<_, anyhow::Error>((token.into(), end))
            })
            .await?;
        Ok(pair.0.clone())
    }
    /// 主动丢弃当前缓存的访问令牌并清零过期时间。
    pub async fn invalidate(&self) {
        *self.token.lock().await = Arc::default();
        self.expires.store(0, Relaxed);
    }

    /// 携带 `QQBot` 认证头调用 QQ 官方 REST 接口并更新延迟/失败统计。
    ///
    /// 并发槽位耗尽或仍处于 429 `blocked` 冷却窗口时立即返回 `Fault::Rate`；
    /// 收到 401 时使令牌缓存失效，收到 429 时按 `Retry-After`（钳制至 1–600 秒）设置冷却时间。
    pub async fn call(&self, method: reqwest::Method, path: &str, body: Value) -> Result<Value> {
        let _permit = self.slots.try_acquire().map_err(|_| Fault::Rate)?;
        ensure!(self.blocked.load(Relaxed) <= now(), Fault::Rate);
        let t = Instant::now();
        self.calls.fetch_add(1, Relaxed);
        let res = async {
            let token = self.access().await?;
            let mut r = self
                .client
                .request(method, format!("{}{path}", self.base))
                .header("Authorization", format!("QQBot {token}"));
            if !body.is_null() {
                r = r.json(&body)
            }
            let resp = r.send().await;
            if let Ok(x) = &resp {
                match x.status().as_u16() {
                    401 => self.invalidate().await,
                    429 => {
                        self.blocked.store(
                            now()
                                + x.headers()
                                    .get("retry-after")
                                    .and_then(|h| h.to_str().ok()?.parse::<i64>().ok())
                                    .unwrap_or(5)
                                    .clamp(1, 600),
                            Relaxed,
                        );
                    }
                    _ => {}
                }
            }
            read(resp).await
        }
        .await;
        self.millis
            .fetch_add(t.elapsed().as_millis() as i64, Relaxed);
        if res.is_err() {
            self.failures.fetch_add(1, Relaxed);
        }
        res
    }
    /// 由 `app_secret` 循环填充 32 字节种子构造 Ed25519 签名密钥，用于 QQ Webhook 验签与回调挑战。
    fn signing(&self) -> SigningKey {
        let mut seed = [0; 32];
        for (b, x) in seed.iter_mut().zip(self.secret.bytes().cycle()) {
            *b = x
        }
        SigningKey::from_bytes(&seed)
    }
}
/// 读取并校验 QQ HTTP 响应 JSON（单次响应体上限 2 MB），将 HTTP/业务错误码映射为 `Fault`。
async fn read(resp: reqwest::Result<reqwest::Response>) -> Result<Value> {
    let mut r = resp.map_err(|_| Fault::Network)?;
    let status = r.status();
    let mut buf = vec![];
    while let Some(chunk) = r.chunk().await.map_err(|_| Fault::Network)? {
        ensure!(buf.len() + chunk.len() <= 2_000_000, Fault::Upstream(0));
        buf.extend_from_slice(&chunk)
    }
    if status == StatusCode::NO_CONTENT {
        return Ok(Value::Null);
    }
    let v: Value = serde_json::from_slice(&buf).unwrap_or(Value::Null);
    let code = v["code"].as_i64().unwrap_or(0);
    match status.as_u16() {
        429 => bail!(Fault::Rate),
        401 | 403 => bail!(Fault::Denied),
        _ => {}
    }
    ensure!(
        status.is_success() && code == 0 && v.is_object(),
        Fault::Upstream(if code == 0 {
            status.as_u16().into()
        } else {
            code
        })
    );
    Ok(v)
}
/// 固定分片的入站事件投递队列集合。
///
/// 按 `group_openid` 或 `user_openid` 的 `blake3` 首字节取模路由，保证同一会话内的事件保持先后顺序。
#[derive(Clone)]
pub struct Inbox(pub Vec<mpsc::Sender<Value>>);
impl Inbox {
    /// 非阻塞投递事件到对应分片；分片队列已满时返回 `false`。
    fn push(&self, v: Value) -> bool {
        let d = &v["d"];
        let k = d["group_openid"]
            .as_str()
            .or(d["author"]["user_openid"].as_str())
            .unwrap_or("");
        let i = blake3::hash(k.as_bytes()).as_bytes()[0] as usize % self.0.len();
        self.0[i].try_send(v).is_ok()
    }
}
/// 校验回调时间戳与本机时钟偏差是否在 300 秒以内，防止旧签名重放。
fn fresh(s: &str) -> bool {
    s.parse::<i64>().is_ok_and(|t| t.abs_diff(now()) <= 300)
}

/// 校验 QQ Webhook 回调请求并分发 `op`：13 为挑战应答，1 为心跳响应，0 为业务事件入队。
///
/// SECURITY: 除 op=13 挑战外均使用 Ed25519 严格验证 `timestamp || body` 签名及 5 分钟时效窗口。
fn callback(api: &Api, inbox: &Inbox, h: &HeaderMap, body: &[u8]) -> Result<Value> {
    if let Some(app) = h.get("x-bot-appid") {
        ensure!(app == api.app.as_str(), Fault::Denied)
    }
    let key = api.signing();
    let v: Value = serde_json::from_slice(body)?;
    if v["op"] == 13 {
        let ts = string(&v["d"]["event_ts"])?;
        let p = string(&v["d"]["plain_token"])?;
        ensure!(
            fresh(ts) && p.len() <= 512 && !p.contains(['{', '[', '"']),
            Fault::Denied
        );
        return Ok(
            json!({"plain_token":p,"signature":hex::encode(key.sign(format!("{ts}{p}").as_bytes()).to_bytes())}),
        );
    }
    let header = |name: &str| {
        h.get(name)
            .and_then(|s| s.to_str().ok())
            .ok_or(Fault::Denied)
    };
    let ts = header("x-signature-timestamp")?;
    ensure!(fresh(ts), Fault::Denied);
    let sig = Signature::from_slice(&hex::decode(header("x-signature-ed25519")?)?)?;
    key.verifying_key()
        .verify_strict(&[ts.as_bytes(), body].concat(), &sig)?;
    if v["op"] == 1 {
        return Ok(json!({"op":11,"d":v["d"]}));
    }
    ensure!(v["op"] == 0, Fault::Invalid);
    Ok(json!({"op":12,"d":if inbox.push(v){0}else{1}}))
}
/// 构建 QQ Webhook 回调 `axum::Router`，限制请求体最大为 1 MiB；校验失败统一返回 401。
pub fn hook(api: Arc<Api>, inbox: Inbox, path: &str) -> Router {
    Router::new()
        .route(
            path,
            post(move |h: HeaderMap, b: Bytes| {
                let result = callback(&api, &inbox, &h, &b);
                async move { result.map(Json).map_err(|_| StatusCode::UNAUTHORIZED) }
            }),
        )
        .layer(axum::extract::DefaultBodyLimit::max(1024 * 1024))
}
/// 计算带随机抖动（0–799 ms）的指数退避时长，最大封顶 60 秒。
pub fn backoff(base: u64, n: u32) -> Duration {
    Duration::from_millis((base * (1 << n.min(6))).min(60000) + rand::random::<u16>() as u64 % 800)
}
/// 官方 WebSocket 网关会话状态；重连时保留最后入队序号，收到无效会话（op=9）时清空游标并重新鉴权。
#[derive(Default)]
pub struct Session {
    /// 网关 `READY` 下发的会话 ID，用于 `Resume`（op=6）。
    sid: String,
    /// 最近一次已收到的事件序号 `s`。
    seq: Option<i64>,
}
impl Session {
    /// 建立一次官方 WebSocket 网关连接并驱动鉴权、心跳与事件接收循环，直至断线或服务端要求重连。
    ///
    /// NOTE: 仅订阅 Intent `1 << 25`（群聊与单聊消息事件），具体可收事件仍取决于开放平台后台授权。
    pub async fn run(&mut self, b: &Bridge, inbox: &Inbox) -> Result<()> {
        use tokio_tungstenite::tungstenite::Message as Ws;
        let info = b
            .api
            .call(reqwest::Method::GET, "/gateway/bot", Value::Null)
            .await?;
        let url = string(&info["url"])?;
        ensure!(url.starts_with("wss://"), Fault::Denied);
        let (mut ws, _) = tokio::time::timeout(
            Duration::from_secs(15),
            tokio_tungstenite::connect_async(url),
        )
        .await??;
        let token = format!("QQBot {}", b.api.access().await?);
        let mut timer = tokio::time::interval(Duration::from_secs(15));
        timer.tick().await;
        let mut ack = false;
        loop {
            let out = tokio::select! {
            _=timer.tick()=>{ensure!(ack,Fault::Network);ack=false;json!({"op":1,"d":self.seq})},
            frame=ws.next()=>{
            let msg=frame.ok_or(Fault::Network)??;
            if msg.is_close(){bail!(Fault::Network)}
            if !msg.is_text(){continue}
            let v:Value=serde_json::from_str(msg.to_text()?)?;
            let d=&v["d"];
            match v["op"].as_i64(){
            Some(10)=>{let ms=int(&d["heartbeat_interval"])?;ensure!((500..=300000).contains(&ms),Fault::Invalid);
            timer=tokio::time::interval(Duration::from_millis(ms as u64));timer.tick().await;ack=true;
            if self.sid.is_empty(){json!({"op":2,"d":{"token":token,"intents":1<<25,"shard":[0,1],"properties":{}}})}
            else{json!({"op":6,"d":{"token":token,"session_id":self.sid,"seq":self.seq}})}},
            Some(0)=>{let seq=v["s"].as_i64();match v["t"].as_str(){
            Some("READY")=>{self.sid=string(&d["session_id"])?.into();b.online.store(true,Relaxed)},
            Some("RESUMED")=>b.online.store(true,Relaxed),
            _=>ensure!(inbox.push(v),Fault::Rate)}
            self.seq=seq.or(self.seq);continue},
            Some(11)=>{ack=true;continue},Some(1)=>json!({"op":1,"d":self.seq}),
            Some(9)=>{*self=Self::default();b.api.invalidate().await;bail!(Fault::Expired)},
            Some(7)=>bail!(Fault::Network),_=>continue}}};
            tokio::time::timeout(
                Duration::from_secs(8),
                ws.send(Ws::Text(out.to_string().into())),
            )
            .await??;
        }
    }
}
