//! OneBot v11 下游传输模块。
//!
//! 实现反向 WebSocket (`ws_reverse`)、正向 WebSocket (`ws`)、HTTP API (`http`) 和 HTTP POST (`http_post`) 四种接入方式。
//! 每个订阅者维护独立的 `broadcast` 游标；动作执行结果仅写回发起请求的当前连接。
use super::*;
use axum::{
    Json, Router,
    extract::{Path, Query, WebSocketUpgrade, ws::Message as Frame},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::{get, post},
};
use futures_util::{Sink, SinkExt, Stream, StreamExt};
use hmac::{Hmac, Mac};
use std::collections::HashMap;
use tokio::time::{sleep, timeout};
use tokio_tungstenite::tungstenite::{Message as Ws, client::IntoClientRequest};

/// 解析后端配置的 Access Token；同时未配置直填值与环境变量名时返回空串。
fn token(a: &Backend) -> Result<String> {
    if a.access_token.is_empty() && a.access_token_env.is_empty() {
        Ok(String::new())
    } else {
        resolve_secret(&a.access_token, &a.access_token_env)
    }
}

/// 校验 HTTP/WS 入站请求的 Bearer 头部或 `access_token` 查询参数。
fn auth(h: &HeaderMap, params: &HashMap<String, String>, key: &str) -> bool {
    !key.is_empty()
        && (h
            .get("authorization")
            .and_then(|x| x.to_str().ok())
            .is_some_and(|x| x == format!("Bearer {key}"))
            || params.get("access_token").is_some_and(|s| s == key))
}

/// 构造 OneBot `meta_event`（连接生命周期事件或周期心跳事件）。
fn meta(b: &Bridge, r: &Route, start: bool) -> Value {
    let mut v = json!({"time":now(),"self_id":b.bot.self_id,"post_type":"meta_event"});
    if start {
        v["meta_event_type"] = json!("lifecycle");
        v["sub_type"] = json!("connect")
    } else {
        v["meta_event_type"] = json!("heartbeat");
        v["interval"] = json!(r.c.heartbeat_interval_ms);
        v["status"] = b.status()
    }
    v
}

/// 统一 `tokio_tungstenite` 与 `axum` 两种 WebSocket 消息帧的文本提取接口。
trait Packet: From<String> {
    /// 提取文本载荷；遇到关闭帧返回 `Fault::Network`，其他非文本帧返回 `Ok(None)`。
    fn unpack(&self) -> Result<Option<&str>>;
}
impl Packet for Ws {
    fn unpack(&self) -> Result<Option<&str>> {
        ensure!(!self.is_close(), Fault::Network);
        Ok(if self.is_text() {
            Some(self.to_text()?)
        } else {
            None
        })
    }
}
impl Packet for Frame {
    fn unpack(&self) -> Result<Option<&str>> {
        match self {
            Frame::Close(_) => bail!(Fault::Network),
            Frame::Text(x) => Ok(Some(x.as_str())),
            _ => Ok(None),
        }
    }
}
/// 在连接建立时累加在线客户端计数，离开作用域（含出错和取消）时自动减一。
struct Connection<'a>(&'a Route);
impl Drop for Connection<'_> {
    fn drop(&mut self) {
        self.0.clients.fetch_sub(1, Relaxed);
    }
}

/// 运行单条 WebSocket 会话的事件下发与动作处理循环。
///
/// `role` 为 `"api"` 时只处理入站动作，`role` 为 `"event"` 时只推送事件，空串为双向通用连接。
/// 收到 `stop` 取消或 `r.reconnect` 通知时优雅退出循环。
async fn socket<S, P, E>(
    mut ws: S,
    b: &Bridge,
    r: &Route,
    role: &str,
    stop: CancellationToken,
) -> Result<()>
where
    S: Stream<Item = std::result::Result<P, E>> + Sink<P, Error = E> + Unpin,
    P: Packet,
    E: std::error::Error + Send + Sync + 'static,
{
    r.clients.fetch_add(1, Relaxed);
    let _guard = Connection(r);
    let mut sub = r.bus.subscribe();
    let events = role != "api";
    let mut timer = tokio::time::interval(Duration::from_millis(r.c.heartbeat_interval_ms));
    timer.tick().await;
    let mut first = true;
    loop {
        let msg = if first && events && r.accepts("meta_event") {
            meta(b, r, true).to_string()
        } else {
            tokio::select! {
            _=stop.cancelled()=>break,
            _=r.reconnect.notified()=>break,
            _=timer.tick(),if events&&r.accepts("meta_event")=>meta(b,r,false).to_string(),
            ev=sub.recv(),if events=>match ev{Ok(x)=>x.to_string(),Err(_)=>bail!(Fault::Rate)},
            input=ws.next()=>{let packet=input.ok_or(Fault::Network)??;let Some(s)=packet.unpack()?else{continue};
            if role=="event"{continue}
            let v=serde_json::from_str(s).unwrap_or(Value::Null);
            b.action(r,&v).await.to_string()}
            }
        };
        first = false;
        timeout(Duration::from_secs(10), ws.send(msg.into())).await??;
    }
    Ok(())
}
/// 主动发起一次反向 WebSocket 连接并运行消息循环。
///
/// NOTE: 自定义头部之后会写入 `Authorization`、`X-Self-ID` 和 `X-Client-Role`，防止关键协议头被覆盖。
async fn reverse(b: &Bridge, r: &Route, stop: CancellationToken) -> Result<()> {
    let a = &r.c;
    let mut req = a.url.as_str().into_client_request()?;
    for (k, v) in &a.headers {
        req.headers_mut().insert(
            axum::http::HeaderName::from_bytes(k.as_bytes())?,
            v.parse()?,
        );
    }
    let key = token(a)?;
    if !key.is_empty() {
        req.headers_mut()
            .insert("authorization", format!("Bearer {key}").parse()?);
    }
    req.headers_mut()
        .insert("x-self-id", b.bot.self_id.to_string().parse()?);
    req.headers_mut()
        .insert("x-client-role", "Universal".parse()?);
    let (ws, _) = timeout(
        Duration::from_secs(12),
        tokio_tungstenite::connect_async(req),
    )
    .await??;
    tracing::info!(bot=%b.bot.id,backend=%a.id,"反向 WS 已连接");
    socket(ws, b, r, "", stop).await
}
/// 构建正向 WebSocket 或 HTTP API 后端的 `axum::Router`。
///
/// `http` 路由挂载 `POST /{action}`；`ws` 路由挂载通用、`api` 与 `event` 三个子路径，
/// 单个后端最多允许 64 个并发 WebSocket 连接，请求体/消息帧上限均为 8 MB。
pub fn server(b: Arc<Bridge>, r: Arc<Route>, stop: CancellationToken) -> Result<Router> {
    let key = token(&r.c)?;
    if r.c.r#type == "http" {
        return Ok(Router::new()
            .route(
                "/{action}",
                post(
                    move |Path(action): Path<String>,
                          h: HeaderMap,
                          Query(params): Query<HashMap<String, String>>,
                          Json(p): Json<Value>| {
                        let valid = auth(&h, &params, &key);
                        let b = b.clone();
                        let r = r.clone();
                        async move {
                            if !valid {
                                return Err(StatusCode::UNAUTHORIZED);
                            }
                            Ok(Json(
                                b.action(&r, &json!({"action":action,"params":p,"echo":p["echo"]}))
                                    .await,
                            ))
                        }
                    },
                ),
            )
            .layer(axum::extract::DefaultBodyLimit::max(8_000_000)));
    }
    let prefix = if r.c.path.is_empty() {
        "/ws"
    } else {
        r.c.path.trim_end_matches('/')
    };
    let mut router = Router::new();
    for role in ["", "api", "event"] {
        let path = if role.is_empty() {
            if prefix.is_empty() {
                "/".into()
            } else {
                prefix.to_owned()
            }
        } else {
            format!("{prefix}/{role}")
        };
        let b = b.clone();
        let r = r.clone();
        let key = key.clone();
        let stop = stop.clone();
        router = router.route(
            &path,
            get(
                move |h: HeaderMap,
                      Query(params): Query<HashMap<String, String>>,
                      ws: WebSocketUpgrade| {
                    let valid = auth(&h, &params, &key);
                    let b = b.clone();
                    let r = r.clone();
                    let stop = stop.clone();
                    async move {
                        if !valid {
                            return StatusCode::UNAUTHORIZED.into_response();
                        }
                        if r.clients.load(Relaxed) >= 64 {
                            return StatusCode::SERVICE_UNAVAILABLE.into_response();
                        }
                        ws.max_message_size(8_000_000)
                            .on_upgrade(move |ws| async move {
                                if socket(ws, &b, &r, role, stop).await.is_err() {
                                    r.errors.fetch_add(1, Relaxed);
                                }
                            })
                    }
                },
            ),
        )
    }
    Ok(router)
}
/// 向 `http_post` 后端持续推送事件及周期心跳。
///
/// 可选附带 Bearer Token 与 HMAC-SHA1 `X-Signature`；对消息事件若响应体包含 `reply` 字段，则按快速回复语义回发。
async fn push(b: &Bridge, r: &Route) -> Result<()> {
    let a = &r.c;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12))
        .build()?;
    let mut rx = r.bus.subscribe();
    let mut timer = tokio::time::interval(Duration::from_millis(a.heartbeat_interval_ms));
    let mut first = true;
    loop {
        let ev = tokio::select! {_=timer.tick(),if r.accepts("meta_event")=>{let x=meta(b,r,first);first=false;Arc::new(x)},x=rx.recv()=>x?};
        let body = ev.to_string();
        for i in 0..=a.retries {
            let mut req = client
                .post(&a.url)
                .header("Content-Type", "application/json")
                .header("X-Self-ID", b.bot.self_id)
                .body(body.clone());
            if !a.access_token.is_empty() || !a.access_token_env.is_empty() {
                req = req.bearer_auth(token(a)?)
            }
            if !a.secret.is_empty() || !a.secret_env.is_empty() {
                let mut mac = Hmac::<sha1::Sha1>::new_from_slice(
                    resolve_secret(&a.secret, &a.secret_env)?.as_bytes(),
                )?;
                mac.update(body.as_bytes());
                req = req.header(
                    "X-Signature",
                    format!("sha1={}", hex::encode(mac.finalize().into_bytes())),
                )
            }
            if let Ok(mut resp) = req.send().await
                && resp.status().is_success()
            {
                let mut buf = vec![];
                while let Some(chunk) = resp.chunk().await? {
                    ensure!(buf.len() + chunk.len() < 8_000_000, Fault::Invalid);
                    buf.extend_from_slice(&chunk)
                }
                if ev["post_type"] == "message"
                    && let Ok(op) = serde_json::from_slice::<Value>(&buf)
                    && !op["reply"].is_null()
                {
                    let mut msg = vec![json!({"type":"reply","data":{"id":ev["message_id"]}})];
                    msg.extend(cq::parse(&op["reply"], op["auto_escape"] == true)?);
                    b.action(r,&json!({"action":"send_msg","params":{"message":msg,"group_id":ev["group_id"],"user_id":ev["user_id"]}})).await;
                }
                break;
            }
            r.errors.fetch_add(1, Relaxed);
            if i < a.retries {
                sleep(qq::backoff(500, i.into())).await
            }
        }
    }
}
/// 启动单个后端路由的监听服务或主动连接重连循环。
///
/// 主动模式（`http_post` 与 `ws_reverse`）连续稳定运行超过 30 秒后重置指数退避计数。
pub async fn start(
    b: Arc<Bridge>,
    r: Arc<Route>,
    stop: CancellationToken,
    tracker: &TaskTracker,
) -> Result<()> {
    if matches!(r.c.r#type.as_str(), "ws" | "http") {
        let addr = r.c.listen.clone();
        return cli::listen(&addr, server(b, r, stop.clone())?, stop, tracker).await;
    }
    tracker.spawn(async move{let mut attempt=0;
loop{
let start=Instant::now();
let run=async{if r.c.r#type=="http_post"{push(&b,&r).await}else{reverse(&b,&r,stop.clone()).await}};
tokio::select!{_=stop.cancelled()=>return,res=run=>if res.is_err(){r.errors.fetch_add(1,Relaxed);tracing::warn!(backend=%r.c.id,"后端连接中断");}}
if start.elapsed().as_secs()>30{attempt=0}
tokio::select!{_=stop.cancelled()=>return,_=r.reconnect.notified()=>{},_=sleep(qq::backoff(r.c.reconnect_interval_ms,attempt))=>{}}
attempt+=1;
}});
    Ok(())
}
