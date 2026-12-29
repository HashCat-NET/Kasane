//! 端到端与模块集成测试套件。
//!
//! 使用真实本机 TCP 端口、临时 SQLite 数据库以及内存模拟的 QQ API / SMTP 服务验证
//! 传输鉴权、绑定状态机、群聊自动合并、日志脱敏、配置热重载及 WebUI 接口安全性。
use super::*;
use axum::{Json, Router, http::HeaderMap, routing::post};
use ed25519_dalek::Signer;
use futures_util::{SinkExt, StreamExt};
use tokio::sync::Mutex;
use tokio_tungstenite::{connect_async, tungstenite::Message};

/// 记录模拟 QQ API 收到的 `(path, body)` 请求序列。
type Log = Arc<Mutex<Vec<(String, Value)>>>;

/// 隔离的测试夹具；`_dir` 在析构时自动清理临时数据库与配置文件。
struct Test {
    b: Arc<Bridge>,
    log: Log,
    mail: Arc<Mutex<String>>,
    _dir: tempfile::TempDir,
}

/// 解析默认配置模板作为测试基础配置。
fn config() -> Config {
    toml::from_str(cli::EXAMPLE).unwrap()
}

/// 构造单聊入站消息事件。
fn event(mid: &str, msg: &str) -> Value {
    json!({"op":0,"t":"C2C_MESSAGE_CREATE","d":{"id":mid,"author":{"user_openid":"PRIVATE"},"content":msg}})
}

/// 构造群 `@` Bot 入站消息事件。
fn group(mid: &str, msg: &str) -> Value {
    json!({"op":0,"t":"GROUP_AT_MESSAGE_CREATE","d":{"id":mid,"author":{"member_openid":"MEMBER"},"group_openid":"ROOM","content":msg}})
}

/// 在随机本地端口启动临时 `axum` 服务并返回访问根地址。
async fn http(app: Router) -> String {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    format!("http://{addr}")
}
async fn test(mode: &str) -> Test {
    let dir = tempfile::tempdir().unwrap();
    let mut c = config();
    c.database.path = dir.path().join("test.db").display().to_string();
    c.identity.mode = mode.into();
    c.smtp.enabled = true;
    c.smtp.host = "127.0.0.1".into();
    c.smtp.from = "kasane@example.invalid".into();
    let (port, mail) = smtp_mock().await;
    c.smtp.port = port;
    c.message.record_content = true;
    let mut bot = c.bots[0].clone();
    bot.app_id = "1001".into();
    bot.backends.truncate(2);
    for a in &mut bot.backends {
        a.enabled = true;
        a.access_token_env.clear()
    }
    let s = Store::open(c).await.unwrap();
    s.setup(&bot).await.unwrap();
    let log: Log = Default::default();
    let capture = log.clone();
    let app = Router::new().fallback(
        move |uri: axum::http::Uri, h: HeaderMap, Json(v): Json<Value>| {
            let log = capture.clone();
            async move {
                let mut l = log.lock().await;
                l.push((uri.path().into(), v.clone()));
                if uri.path() == "/app/getAppAccessToken" {
                    assert_eq!(v["appId"], "1001");
                    return Json(json!({"access_token":"abc","expires_in":"7200"}));
                }
                assert_eq!(h["authorization"], "QQBot abc");
                if uri.path().ends_with("/files") {
                    return Json(json!({"file_info":"stored","ttl":300}));
                }
                Json(json!({"id":format!("out{}",l.len())}))
            }
        },
    );
    let mut api = qq::Api::new(bot.app_id.clone(), "secret".into()).unwrap();
    api.base = http(app).await;
    let b = Arc::new(Bridge::new(s, bot, api));
    Test {
        b,
        log,
        mail,
        _dir: dir,
    }
}
#[test]
fn example_valid() {
    config().validate().unwrap()
}
#[test]
fn invalid_config() {
    let mut c = config();
    c.identity.mode = "required".into();
    assert!(c.validate().is_err());
    c.identity.mode = "optional".into();
    c.identity.virtual_id_length = 7;
    assert!(c.validate().is_err())
}
#[tokio::test]
async fn identity() {
    let t = test("optional").await;
    let s = &t.b.s;
    let rows = futures_util::future::join_all((0..24).map(|_| s.resolve("1001", "", "X"))).await;
    let id = rows[0].as_ref().unwrap().vid;
    assert_eq!(id.to_string().len(), 12);
    assert!(rows.iter().all(|x| x.as_ref().unwrap().vid == id));
    assert_ne!(id, s.resolve("1001", "G", "X").await.unwrap().vid);
    assert_ne!(id, s.resolve("1002", "", "X").await.unwrap().vid);
    assert!(s.reverse("1001", "G", id, "optional", false).await.is_err())
}
#[tokio::test]
async fn lengths() {
    let t = test("optional").await;
    for len in 8..=12 {
        let s = t.b.s.clone();
        s.update_cfg(|c| c.identity.virtual_id_length = len);
        let u = s.resolve("1001", "", &len.to_string()).await.unwrap();
        assert_eq!(u.vid.to_string().len(), len as usize)
    }
}
#[tokio::test]
async fn competing_claims() {
    let t = test("optional").await;
    let s = &t.b.s;
    let a = s.resolve("1001", "", "a").await.unwrap();
    let b = s.resolve("1001", "", "b").await.unwrap();
    let (x, y) = tokio::join!(
        s.bind(a.id, Some(12345678), "admin"),
        s.bind(b.id, Some(12345678), "admin")
    );
    assert_ne!(x.is_ok(), y.is_ok());
    let id = if x.is_ok() { a.id } else { b.id };
    assert!(s.bind(id, Some(100000001), "none").await.is_err());
    assert_eq!(s.user(id).await.unwrap().qq, Some(12345678));
    s.bind(id, None, "none").await.unwrap();
    assert_eq!(s.user(a.id).await.unwrap().vid, a.vid)
}
#[tokio::test]
async fn binding_cycle() {
    let t = test("optional").await;
    let b = &t.b;
    let mut rx = b.route_list()[0].bus.subscribe();
    b.ingest(event("1", "/b50")).await.unwrap();
    let original = rx.try_recv().unwrap()["user_id"].clone();
    b.ingest(event("2", "/bind 123456789")).await.unwrap();
    let code = t.mail.lock().await.clone();
    b.ingest(event("3", &format!("/bindcode {code}")))
        .await
        .unwrap();
    assert!(rx.try_recv().is_err());
    b.ingest(event("4", "/b50")).await.unwrap();
    let ev = rx.try_recv().unwrap();
    assert_eq!(ev["user_id"], 123456789);
    assert_eq!(ev["sender"]["user_id"], 123456789);
    b.ingest(event("5", "/unbind")).await.unwrap();
    b.ingest(event("6", "/unbind confirm")).await.unwrap();
    b.ingest(event("7", "/b50")).await.unwrap();
    assert_eq!(rx.try_recv().unwrap()["user_id"], original)
}
#[tokio::test]
async fn otp_once() {
    let t = test("optional").await;
    let s = &t.b.s;
    let u = s.resolve("1001", "", "PRIVATE").await.unwrap();
    t.b.ingest(event("1", "/bind 234567890")).await.unwrap();
    let code = t.mail.lock().await.clone();
    assert!(s.verify("1001", u.id, "wrong").await.is_err());
    let (x, y) = tokio::join!(s.verify("1001", u.id, &code), s.verify("1001", u.id, &code));
    assert_ne!(x.is_ok(), y.is_ok());
    assert!(s.verify("1001", u.id, &code).await.is_err())
}
#[tokio::test]
async fn otp_limits() {
    let t = test("optional").await;
    let s = &t.b.s;
    let u = s.resolve("1001", "", "PRIVATE").await.unwrap();
    t.b.ingest(event("1", "/bind 234567891")).await.unwrap();
    assert!(
        s.command("1001", &u, "/bind 234567891", false, "optional")
            .await
            .is_err()
    );
    for _ in 0..5 {
        assert!(s.verify("1001", u.id, "bad").await.is_err())
    }
    let code = t.mail.lock().await.clone();
    assert!(s.verify("1001", u.id, &code).await.is_err())
}
#[tokio::test]
async fn required() {
    let t = test("required").await;
    let mut rx = t.b.route_list()[0].bus.subscribe();
    for i in 0..3 {
        t.b.ingest(event(&i.to_string(), "/b50")).await.unwrap()
    }
    assert!(rx.try_recv().is_err());
    assert_eq!(t.log.lock().await.len(), 2)
}
#[tokio::test]
async fn linked_mention() {
    let t = test("optional").await;
    let b = &t.b;
    let s = &b.s;
    let private = s.resolve("1001", "", "X").await.unwrap();
    s.bind(private.id, Some(12345678), "admin").await.unwrap();
    let u = s.user(private.id).await.unwrap();
    let msg = s
        .command("1001", &u, "/link", false, "optional")
        .await
        .unwrap()
        .unwrap();
    let code = msg
        .split_whitespace()
        .find(|s| s.len() >= 64)
        .unwrap()
        .split('，')
        .next()
        .unwrap();
    let member = s.resolve("1001", "ROOM", "OTHER").await.unwrap();
    s.command("1001", &member, &format!("/link {code}"), true, "optional")
        .await
        .unwrap();
    let mut ev = group("g1", "<@OTHER> hi");
    ev["d"]["mentions"] = json!([{"member_openid":"OTHER"}]);
    let mut rx = b.route_list()[0].bus.subscribe();
    b.ingest(ev).await.unwrap();
    let got = rx.try_recv().unwrap();
    assert_eq!(got["message"][0]["data"]["qq"], "12345678");
    let result=b.action(&b.route_list()[0],&json!({"action":"send_group_msg","params":{"group_id":got["group_id"],"message":got["message"]}})).await;
    assert_eq!(result["status"], "ok");
    assert!(
        t.log.lock().await.last().unwrap().1["markdown"]["content"]
            .as_str()
            .unwrap()
            .contains("OTHER")
    )
}
#[tokio::test]
async fn concurrent_sequences() {
    let t = test("optional").await;
    let b = &t.b;
    let routes = b.route_list();
    let mut rx = routes[0].bus.subscribe();
    b.ingest(group("g1", "abc")).await.unwrap();
    let ev = rx.try_recv().unwrap();
    let req = json!({"action":"send_group_msg","params":{"group_id":ev["group_id"],"message":"hello"},"echo":[true,1,null]});
    let (x, y) = tokio::join!(b.action(&routes[0], &req), b.action(&routes[1], &req));
    assert_eq!(x["echo"], req["echo"]);
    assert_eq!(y["status"], "ok");
    assert_eq!(x["status"], "ok");
    let log = t.log.lock().await;
    assert_eq!(log.len(), 3);
    assert_ne!(log[1].1["msg_seq"], log[2].1["msg_seq"]);
    drop(log);
    let get = json!({"action":"get_msg","params":{"message_id":x["data"]["message_id"]}});
    assert_eq!(b.action(&routes[1], &get).await["status"], "failed");
    assert_eq!(b.action(&routes[0], &get).await["status"], "ok");
    q("update messages set t=0").execute(&b.s.db).await.unwrap();
    assert_eq!(b.action(&routes[0], &req).await["retcode"], 1410)
}
#[tokio::test]
async fn restart() {
    let t = test("optional").await;
    let b = &t.b;
    let s = &b.s;
    b.ingest(group("abc", "abc")).await.unwrap();
    let u = s.resolve("1001", "ROOM", "MEMBER").await.unwrap();
    s.bind(u.id, Some(12345678), "admin").await.unwrap();
    let g = s.group("1001", "ROOM").await.unwrap();
    s.db.close().await;
    let db = Store::open((*s.cfg()).clone()).await.unwrap();
    let same = db.resolve("1001", "ROOM", "MEMBER").await.unwrap();
    assert_eq!((u.vid, Some(12345678)), (same.vid, same.qq));
    assert_eq!(db.group("1001", "ROOM").await.unwrap(), g);
    assert_eq!(
        scalar::<_, String>("select mid from messages")
            .fetch_one(&db.db)
            .await
            .unwrap(),
        "abc"
    )
}
#[tokio::test]
async fn unsupported() {
    let t = test("optional").await;
    for echo in [json!(1), json!(false), json!({"a":"b"}), Value::Null] {
        let resp =
            t.b.action(
                &t.b.route_list()[0],
                &json!({"action":"unknown","echo":echo}),
            )
            .await;
        assert_eq!(resp["retcode"], 1501);
        assert_eq!(resp["echo"], echo)
    }
}
#[tokio::test]
async fn signed_to_ws_image() {
    let t = test("optional").await;
    let b = &t.b;
    let mut a = b.route_list()[0].c.clone();
    a.r#type = "ws".into();
    a.access_token_env = "PATH".into();
    let r = Arc::new(Route::new(a));
    let mut bot = b.bot.clone();
    bot.backends = vec![r.c.clone()];
    let mut api = qq::Api::new("1001".into(), "secret".into()).unwrap();
    api.base = b.api.base.clone();
    let b = Arc::new(Bridge::new(b.s.clone(), bot, api));
    let r = b.route_list()[0].clone();
    let addr = http(transport::server(b.clone(), r, CancellationToken::new()).unwrap())
        .await
        .replace("http:", "ws:");
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    let mut request = format!("{addr}/ws").into_client_request().unwrap();
    request.headers_mut().insert(
        "authorization",
        format!("Bearer {}", env("PATH").unwrap()).parse().unwrap(),
    );
    let (mut ws, _) = connect_async(request).await.unwrap();
    ws.next().await.unwrap().unwrap();
    let (tx, mut rx) = tokio::sync::mpsc::channel(3);
    let url = http(qq::hook(b.api.clone(), qq::Inbox(vec![tx]), "/hook")).await;
    let body = event("123", "/b50").to_string();
    let ts = now().to_string();
    let key = ed25519_dalek::SigningKey::from_bytes(b"secretsecretsecretsecretsecretse");
    let sig = hex::encode(key.sign(format!("{ts}{body}").as_bytes()).to_bytes());
    let client = reqwest::Client::new();
    let addr = format!("{url}/hook");
    assert_eq!(
        client
            .post(&addr)
            .body(body.clone())
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    for _ in 0..2 {
        let res = client
            .post(&addr)
            .header("X-Signature-Timestamp", &ts)
            .header("X-Signature-Ed25519", &sig)
            .body(body.clone())
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), 200);
        b.ingest(rx.recv().await.unwrap()).await.unwrap()
    }
    let ev: Value =
        serde_json::from_str(ws.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
    assert_eq!(ev["user_id"].to_string().len(), 12);
    let msg = json!({"action":"send_private_msg","params":{"user_id":ev["user_id"],"message":[{"type":"image","data":{"file":"base64://iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="}}]},"echo":{"key":1}});
    for _ in 0..2 {
        ws.send(Message::Text(msg.to_string().into()))
            .await
            .unwrap();
        let res: Value =
            serde_json::from_str(ws.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
        assert_eq!(res["status"], "ok", "{res}");
        assert_eq!(res["echo"], msg["echo"])
    }
    let log = t.log.lock().await;
    assert_eq!(log.len(), 4);
    assert_eq!(log[2].0, "/v2/users/PRIVATE/messages");
    assert_eq!(log[2].1["msg_id"], "123");
    assert_eq!(log[2].1["media"]["file_info"], "stored")
}

#[tokio::test]
async fn reverse_socket() {
    let t = test("optional").await;
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut a = t.b.route_list()[0].c.clone();
    a.url = format!("ws://{}/onebot/v11/ws", l.local_addr().unwrap());
    let r = Arc::new(Route::new(a));
    let stop = CancellationToken::new();
    let tasks = TaskTracker::new();
    transport::start(t.b.clone(), r.clone(), stop.clone(), &tasks)
        .await
        .unwrap();
    let (stream, _) = tokio::time::timeout(Duration::from_secs(4), l.accept())
        .await
        .unwrap()
        .unwrap();
    let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
    let meta = ws.next().await.unwrap().unwrap();
    assert!(meta.to_text().unwrap().contains("lifecycle"));
    ws.send(Message::Text(
        json!({"action":"get_login_info","echo":false})
            .to_string()
            .into(),
    ))
    .await
    .unwrap();
    let res: Value =
        serde_json::from_str(ws.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
    assert_eq!(res["data"]["user_id"], 100000001);
    assert_eq!(res["echo"], false);
    stop.cancel();
    tasks.close();
    tasks.wait().await
}
#[tokio::test]
async fn http_auth() {
    let t = test("optional").await;
    let mut a = t.b.route_list()[0].c.clone();
    a.r#type = "http".into();
    a.access_token_env = "PATH".into();
    let url = http(
        transport::server(
            t.b.clone(),
            Arc::new(Route::new(a)),
            CancellationToken::new(),
        )
        .unwrap(),
    )
    .await;
    let client = reqwest::Client::new();
    let req = || {
        client
            .post(format!("{url}/get_version_info"))
            .json(&json!({}))
    };
    assert_eq!(req().send().await.unwrap().status(), 401);
    let result: Value = req()
        .bearer_auth(env("PATH").unwrap())
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(result["data"]["app_name"], "Kasane")
}
#[tokio::test]
async fn http_quick() {
    let t = test("optional").await;
    let mut a = t.b.route_list()[0].c.clone();
    a.r#type = "http_post".into();
    a.events = vec!["message".into()];
    a.secret_env = "PATH".into();
    a.url = http(Router::new().route(
        "/",
        post(|h: HeaderMap, Json(v): Json<Value>| async move {
            assert!(h["x-signature"].to_str().unwrap().starts_with("sha1="));
            assert_eq!(v["raw_message"], "ping");
            Json(json!({"reply":"pong"}))
        }),
    ))
    .await;
    let r = Arc::new(Route::new(a));
    let stop = CancellationToken::new();
    let tasks = TaskTracker::new();
    transport::start(t.b.clone(), r.clone(), stop.clone(), &tasks)
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(3), async {
        while r.bus.receiver_count() == 0 {
            tokio::task::yield_now().await
        }
    })
    .await
    .unwrap();
    let mut rx = t.b.route_list()[0].bus.subscribe();
    t.b.ingest(event("ping", "ping")).await.unwrap();
    r.bus.send(rx.recv().await.unwrap()).unwrap();
    tokio::time::timeout(Duration::from_secs(3), async {
        while t.log.lock().await.len() < 2 {
            tokio::time::sleep(Duration::from_millis(10)).await
        }
    })
    .await
    .unwrap();
    assert_eq!(t.log.lock().await[1].1["content"], "pong");
    stop.cancel();
    tasks.close();
    tasks.wait().await
}
#[tokio::test]
async fn csrf_session() {
    let t = test("optional").await;
    let s = &t.b.s;
    web::password(s, false).await.unwrap();
    let mut files = tokio::fs::read_dir(t._dir.path()).await.unwrap();
    let mut pwd = String::new();
    while let Some(x) = files.next_entry().await.unwrap() {
        if x.path().extension().is_some_and(|v| v == "admin") {
            pwd = tokio::fs::read_to_string(x.path()).await.unwrap()
        }
    }
    let url = http(web::router(
        s.clone(),
        vec![t.b.clone()],
        "config.toml".into(),
    ))
    .await;
    let client = reqwest::Client::new();
    let login = client
        .post(format!("{url}/login"))
        .json(&json!({"password":pwd}))
        .send()
        .await
        .unwrap();
    let cookie = login.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned();
    let csrf = login.json::<Value>().await.unwrap();
    let req = || {
        client
            .post(format!("{url}/api"))
            .header("cookie", &cookie)
            .json(&json!({"op":"read"}))
    };
    assert_eq!(req().send().await.unwrap().status(), 401);
    let res = req()
        .header("X-CSRF-Token", csrf["csrf"].as_str().unwrap())
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(res["Bots"][0]["self_id"], 100000001);
    assert!(!res.to_string().contains("secret"))
}
#[tokio::test]
async fn rate_and_error() {
    let mut api = qq::Api::new("1001".into(), "secret".into()).unwrap();
    api.base = http(
        Router::new()
            .route(
                "/app/getAppAccessToken",
                post(|| async { Json(json!({"access_token":"token","expires_in":7200})) }),
            )
            .route("/bad", post(|| async { Json(json!({"code":6789})) }))
            .route(
                "/limit",
                post(|| async { axum::http::StatusCode::TOO_MANY_REQUESTS }),
            ),
    )
    .await;
    for (path, code) in [("/bad", 1502), ("/limit", 1429), ("/bad", 1429)] {
        let err = api
            .call(reqwest::Method::POST, path, json!({}))
            .await
            .unwrap_err();
        assert_eq!(fault(&err).code(), code)
    }
}
#[tokio::test]
async fn protected_qq() {
    let t = test("optional").await;
    let s = t.b.s.clone();
    s.update_cfg(|c| c.identity.protected_qq.push(123456));
    let u = s.resolve("1001", "", "X").await.unwrap();
    assert!(s.bind(u.id, Some(123456), "none").await.is_err());
    assert!(s.bind(u.id, Some(123456), "admin").await.is_ok())
}
#[tokio::test]
async fn context_limit() {
    let t = test("optional").await;
    let b = &t.b;
    let routes = b.route_list();
    let r = &routes[0];
    let mut rx = r.bus.subscribe();
    b.ingest(event("1", "ping")).await.unwrap();
    let e = rx.recv().await.unwrap();
    let req =
        json!({"action":"send_private_msg","params":{"user_id":e["user_id"],"message":"pong"}});
    for _ in 0..4 {
        assert_eq!(b.action(r, &req).await["status"], "ok")
    }
    assert_eq!(b.action(r, &req).await["retcode"], 1410)
}
#[tokio::test]
async fn webhook_challenge() {
    let t = test("optional").await;
    let (tx, _) = tokio::sync::mpsc::channel(1);
    let url = http(qq::hook(t.b.api.clone(), qq::Inbox(vec![tx]), "/")).await;
    let ts = now().to_string();
    let res = reqwest::Client::new()
        .post(url)
        .json(&json!({"op":13,"d":{"plain_token":"challenge","event_ts":ts}}))
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    let key = ed25519_dalek::SigningKey::from_bytes(b"secretsecretsecretsecretsecretse");
    assert_eq!(
        res["signature"],
        hex::encode(key.sign(format!("{ts}challenge").as_bytes()).to_bytes())
    )
}
async fn smtp_mock() -> (u16, Arc<Mutex<String>>) {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    let mail = Arc::new(Mutex::new(String::new()));
    let output = mail.clone();
    tokio::spawn(async move {
        while let Ok((stream, _)) = l.accept().await {
            let (read, mut write) = stream.into_split();
            let mut lines = BufReader::new(read).lines();
            write.write_all(b"220 mock.test\r\n").await.unwrap();
            while let Ok(Some(line)) = lines.next_line().await {
                if line == "QUIT" {
                    let _ = write.write_all(b"221 bye\r\n").await;
                    break;
                }
                if line == "DATA" {
                    write.write_all(b"354 send\r\n").await.unwrap();
                    let mut body = String::new();
                    while let Some(part) = lines.next_line().await.unwrap() {
                        if part == "." {
                            break;
                        }
                        body.push_str(&part);
                        body.push('\n')
                    }
                    assert!(
                        body.contains("@qq.com")
                            && body.contains("text/plain")
                            && body.contains("text/html")
                    );
                    let mut code = None;
                    for line in body.lines() {
                        if let Ok(bytes) = STANDARD.decode(line) {
                            let text = String::from_utf8_lossy(&bytes);
                            code = text
                                .split(|c: char| !c.is_ascii_digit())
                                .find(|s| s.len() == 6)
                                .map(String::from);
                            if code.is_some() {
                                break;
                            }
                        }
                    }
                    *output.lock().await = code.expect("未收到有效邮件验证码")
                }
                if write.write_all(b"250 OK\r\n").await.is_err() {
                    break;
                }
            }
        }
    });
    (port, mail)
}
#[tokio::test]
async fn collision_and_migration() {
    let t = test("optional").await;
    let s = t.b.s.clone();
    s.update_cfg(|c| c.identity.virtual_id_length = 9);
    let mut tx = s.tx().await.unwrap();
    let one = s.resolve_for_test(&mut tx, "1001", "collision").await;
    tx.rollback().await.unwrap();
    let uid = s.resolve("1001", "", "first").await.unwrap().id;
    s.bind(uid, Some(one), "admin").await.unwrap();
    let second = s.resolve("1001", "", "collision").await.unwrap();
    assert_ne!(second.vid, one);
    assert!(s.bind(uid, Some(second.vid), "admin").await.is_err());
    assert_ne!(s.migrate(second.id).await.unwrap(), second.vid);
    assert!(
        s.reverse("1001", "", second.vid, "optional", false)
            .await
            .is_err()
    )
}
#[tokio::test]
async fn otp_expired() {
    let t = test("optional").await;
    t.b.ingest(event("e", "/bind 1234567")).await.unwrap();
    let code = t.mail.lock().await.clone();
    let s = &t.b.s;
    q("update pending set expires=0")
        .execute(&s.db)
        .await
        .unwrap();
    let u = s.resolve("1001", "", "PRIVATE").await.unwrap();
    assert!(s.verify("1001", u.id, &code).await.is_err());
    assert_eq!(s.user(u.id).await.unwrap().qq, None)
}
#[tokio::test]
async fn mail_down() {
    let t = test("optional").await;
    let s = t.b.s.clone();
    s.update_cfg(|c| c.smtp.port = 0);
    let u = s.resolve("1001", "", "P").await.unwrap();
    let msg = s
        .command("1001", &u, "/bind 2345678", false, "optional")
        .await
        .unwrap()
        .unwrap();
    assert!(msg.contains("失败"));
    assert_eq!(s.user(u.id).await.unwrap().qq, None);
    assert_eq!(
        scalar::<_, i64>("select ready from pending")
            .fetch_one(&s.db)
            .await
            .unwrap(),
        0
    )
}
#[tokio::test]
async fn token_refresh() {
    let t = test("optional").await;
    t.b.api.access().await.unwrap();
    t.b.api.invalidate().await;
    let (x, y) = tokio::join!(t.b.api.access(), t.b.api.access());
    assert_eq!(x.unwrap(), y.unwrap());
    assert_eq!(t.log.lock().await.len(), 2)
}
#[tokio::test]
async fn benchmark() {
    use std::hint::black_box;
    let t = test("optional").await;
    let s = &t.b.s;
    let start = Instant::now();
    for i in 0..100 {
        s.resolve("a", "", &i.to_string()).await.unwrap();
    }
    let alloc = start.elapsed();
    let start = Instant::now();
    for _ in 0..100 {
        black_box(s.user(1).await.unwrap());
    }
    let lookup = start.elapsed();
    let start = Instant::now();
    for x in futures_util::future::join_all((0..100).map(|i| s.user(i + 1))).await {
        x.unwrap();
    }
    let concurrent = start.elapsed();
    let raw = json!("你好[CQ:at,qq=123] &amp; hi");
    let start = Instant::now();
    for _ in 0..10000 {
        black_box(cq::parse(&raw, false).unwrap());
    }
    let parse = start.elapsed();
    let parts = cq::parse(&raw, false).unwrap();
    let start = Instant::now();
    for _ in 0..10000 {
        black_box(cq::encode(&parts).unwrap());
    }
    let encode = start.elapsed();
    let ev = Arc::new(
        json!({"post_type":"message","message":parts,"user_id":12345678,"message_type":"private","message_id":234,"raw_message":raw,"sender":{"user_id":12345678}}),
    );
    let start = Instant::now();
    for _ in 0..10000 {
        black_box(ev.to_string());
    }
    let serialize = start.elapsed();
    let routes = t.b.route_list();
    let mut receivers: Vec<_> = routes.iter().map(|r| r.bus.subscribe()).collect();
    let start = Instant::now();
    for _ in 0..10000 {
        for (r, rx) in routes.iter().zip(&mut receivers) {
            r.bus.send(ev.clone()).unwrap();
            black_box(rx.try_recv().unwrap());
        }
    }
    println!(
        "100: allocation={alloc:?} lookup={lookup:?} concurrent={concurrent:?}; 10000: parse={parse:?} encode={encode:?} serialize={serialize:?} broadcast2={:?}",
        start.elapsed()
    )
}
#[tokio::test]
async fn config_editor_conflicts_and_live_prompt() {
    let t = test("optional").await;
    let file = t._dir.path().join("custom.toml");
    tokio::fs::write(&file, cli::EXAMPLE).await.unwrap();
    let editor = settings::Editor::new(file.display().to_string());
    let bots = std::slice::from_ref(&t.b);
    let s = &t.b.s;
    let read = editor
        .request(s, bots, &json!({"op":"config_read"}))
        .await
        .unwrap();
    let mut request = json!({"op":"config_save","revision":read["revision"],"changes":{"identity.prompt":{"cooldown_seconds":97}}});
    assert!(editor.request(s, bots, &request).await.is_err());
    request["confirm"] = json!(true);
    let saved = editor.request(s, bots, &request).await.unwrap();
    assert_eq!(saved["restart"], false);
    assert_eq!(t.b.prompt.borrow().cooldown_seconds, 97);
    assert_ne!(read["revision"], saved["revision"]);
    assert!(editor.request(s, bots, &request).await.unwrap()["error"].is_string());
    assert_eq!(
        tokio::fs::read_to_string(file).await.unwrap(),
        cli::EXAMPLE.replace("cooldown_seconds = 60", "cooldown_seconds = 97")
    );
}
#[tokio::test]
async fn config_editor_redaction_and_validation() {
    let t = test("optional").await;
    let s = &t.b.s;
    let raw = cli::EXAMPLE
        .replace(
            "127.0.0.1:8080/onebot/v11/ws",
            "127.0.0.1:8080/onebot/v11/ws?access_token=hidden_value",
        )
        .replace("username = \"\"", "username = \"private@example.invalid\"");
    let path = t._dir.path().join("web.toml");
    tokio::fs::write(&path, &raw).await.unwrap();
    let editor = settings::Editor::new(path.display().to_string());
    let read = editor
        .request(s, &[], &json!({"op":"config_read"}))
        .await
        .unwrap();
    for secret in [
        "private@example.invalid",
        "KASANE_QQ_SECRET",
        "KASANE_NONEBOT_TOKEN",
    ] {
        assert!(!read.to_string().contains(secret))
    }
    // URL 不再脱敏，原样回显
    assert!(read.to_string().contains("hidden_value"));
    for changes in [
        json!({"bots.0":{"app_secret_env":"PATH"}}),
        json!({"identity":{"virtual_id_length":1}}),
        json!({"bots.0.backends.1":{"url":"not-a-valid-url"}}),
        json!({"identity":{"mode":"required"}}),
    ] {
        let res=editor.request(s,&[],&json!({"op":"config_save","confirm":true,"revision":read["revision"],"changes":changes})).await.unwrap();
        assert!(res["error"].is_string());
        assert_eq!(tokio::fs::read_to_string(&path).await.unwrap(), raw)
    }
}

#[tokio::test]
async fn config_editor_bot_backend_and_group_modes() {
    let t = test("optional").await;
    let s = &t.b.s;
    let path = t._dir.path().join("manage.toml");
    tokio::fs::write(&path, cli::EXAMPLE).await.unwrap();
    let editor = settings::Editor::new(path.display().to_string());
    let read = editor
        .request(s, &[], &json!({"op":"config_read"}))
        .await
        .unwrap();
    let mut rev = read["revision"].as_str().unwrap().to_string();

    // 脱敏检查：meta 中同样不得包含密钥或环境变量名
    for secret in [
        "KASANE_QQ_SECRET",
        "KASANE_NONEBOT_TOKEN",
        "KASANE_SMTP_PASSWORD",
        "KASANE_WEBUI_PASSWORD",
    ] {
        assert!(!read["meta"].to_string().contains(secret));
    }

    // 新增机器人（禁用草稿）
    let created = editor
        .request(
            s,
            &[],
            &json!({
                "op": "bot_create",
                "confirm": true,
                "revision": rev,
                "bot": {
                    "id": "second",
                    "enabled": false,
                    "app_id": "2002",
                    "self_id": 200000002,
                    "transport": "webhook",
                    "mode": "optional",
                    "webhook_listen": "127.0.0.1:7911",
                    "webhook_path": "/qq/webhook/second"
                }
            }),
        )
        .await
        .unwrap();
    assert!(created["error"].is_null(), "{created}");
    rev = created["revision"].as_str().unwrap().to_string();
    assert_eq!(created["meta"]["bots"].as_array().unwrap().len(), 2);

    // 给新机器人添加反向 WS 后端
    let added = editor
        .request(
            s,
            &[],
            &json!({
                "op": "backend_create",
                "confirm": true,
                "revision": rev,
                "bot_index": 1,
                "backend": {
                    "id": "main_ws",
                    "enabled": false,
                    "type": "ws_reverse",
                    "url": "ws://127.0.0.1:9001/ws",
                    "heartbeat_interval_ms": 20000,
                    "reconnect_interval_ms": 4000,
                    "allow_actions": true,
                    "allow_send": true,
                    "allow_manage": false,
                    "verified_only": true,
                    "events": ["message", "notice"],
                    "groups": [12345678]
                }
            }),
        )
        .await
        .unwrap();
    assert!(added["error"].is_null(), "{added}");
    rev = added["revision"].as_str().unwrap().to_string();
    assert_eq!(added["meta"]["bots"][1]["backends"][0]["id"], "main_ws");

    // 给 nonebot 设置凭据后，禁止直接更换 host/scheme
    let with_token = editor
        .request(
            s,
            &[],
            &json!({
                "op": "backend_update",
                "confirm": true,
                "revision": rev,
                "bot_index": 0,
                "backend_index": 0,
                "backend_id": "nonebot",
                "backend": { "access_token": "secret_tok_12345" }
            }),
        )
        .await
        .unwrap();
    assert!(with_token["error"].is_null(), "{with_token}");
    rev = with_token["revision"].as_str().unwrap().to_string();

    // 允许在管理台直接修改后端主机或协议（即使已配置凭据）
    let updated_url = editor
        .request(
            s,
            &[],
            &json!({
                "op": "backend_update",
                "confirm": true,
                "revision": rev,
                "bot_index": 0,
                "backend_index": 0,
                "backend_id": "nonebot",
                "backend": { "url": "ws://127.0.0.1:8090/onebot/v11/ws" }
            }),
        )
        .await
        .unwrap();
    assert!(updated_url["error"].is_null(), "{updated_url}");
    rev = updated_url["revision"].as_str().unwrap().to_string();
    assert_eq!(
        updated_url["meta"]["bots"][0]["backends"][0]["url"],
        "ws://127.0.0.1:8090/onebot/v11/ws"
    );

    // 群级策略写入与恢复继承
    let gm = editor
        .request(
            s,
            &[],
            &json!({
                "op": "group_mode_set",
                "confirm": true,
                "revision": rev,
                "app": "2002",
                "group_id": 12345678,
                "mode": "disabled"
            }),
        )
        .await
        .unwrap();
    assert!(gm["error"].is_null(), "{gm}");
    rev = gm["revision"].as_str().unwrap().to_string();
    assert_eq!(gm["meta"]["bots"][1]["group_modes"]["12345678"], "disabled");

    // 删除新建的后端和机器人
    let del_be = editor
        .request(
            s,
            &[],
            &json!({
                "op": "backend_delete",
                "confirm": true,
                "revision": rev,
                "bot_index": 1,
                "backend_index": 0,
                "backend_id": "main_ws"
            }),
        )
        .await
        .unwrap();
    assert!(del_be["error"].is_null(), "{del_be}");
    rev = del_be["revision"].as_str().unwrap().to_string();

    let del_bot = editor
        .request(
            s,
            &[],
            &json!({
                "op": "bot_delete",
                "confirm": true,
                "revision": rev,
                "bot_index": 1,
                "bot_id": "second"
            }),
        )
        .await
        .unwrap();
    assert!(del_bot["error"].is_null(), "{del_bot}");
    assert_eq!(del_bot["meta"]["bots"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn inline_secrets_write_only_and_redacted() {
    let t = test("optional").await;
    let s = &t.b.s;
    let path = t._dir.path().join("inline.toml");
    tokio::fs::write(&path, cli::EXAMPLE).await.unwrap();
    let editor = settings::Editor::new(path.display().to_string());
    let read = editor
        .request(s, &[], &json!({"op":"config_read"}))
        .await
        .unwrap();
    let mut rev = read["revision"].as_str().unwrap().to_string();

    let saved = editor
        .request(
            s,
            &[],
            &json!({
                "op": "bot_update",
                "confirm": true,
                "revision": rev,
                "bot_index": 0,
                "bot_id": "hashcat",
                "bot": { "app_secret": "inline_bot_secret_value_123456" }
            }),
        )
        .await
        .unwrap();
    assert!(saved["error"].is_null(), "{saved}");
    assert!(!saved.to_string().contains("inline_bot_secret_value_123456"));
    rev = saved["revision"].as_str().unwrap().to_string();

    let be_saved = editor
        .request(
            s,
            &[],
            &json!({
                "op": "backend_update",
                "confirm": true,
                "revision": rev,
                "bot_index": 0,
                "backend_index": 0,
                "backend_id": "nonebot",
                "backend": { "access_token": "inline_onebot_token_value" }
            }),
        )
        .await
        .unwrap();
    assert!(be_saved["error"].is_null(), "{be_saved}");
    assert!(!be_saved.to_string().contains("inline_onebot_token_value"));
    rev = be_saved["revision"].as_str().unwrap().to_string();

    // 留空不覆盖已有密钥
    let keep = editor
        .request(
            s,
            &[],
            &json!({
                "op": "bot_update",
                "confirm": true,
                "revision": rev,
                "bot_index": 0,
                "bot_id": "hashcat",
                "bot": { "app_secret": "" }
            }),
        )
        .await
        .unwrap();
    assert!(keep["error"].is_null(), "{keep}");
    rev = keep["revision"].as_str().unwrap().to_string();

    // smtp.password 和 webui.password 只写并持久化到 config.toml
    let mail = editor
        .request(
            s,
            &[],
            &json!({
                "op": "config_save",
                "confirm": true,
                "revision": rev,
                "changes": {
                    "smtp": { "password": "inline_smtp_pass_value" },
                    "webui": { "password": "inline_admin_password_123" }
                }
            }),
        )
        .await
        .unwrap();
    assert!(mail["error"].is_null(), "{mail}");
    assert!(!mail.to_string().contains("inline_smtp_pass_value"));
    assert!(!mail.to_string().contains("inline_admin_password_123"));

    let disk = tokio::fs::read_to_string(&path).await.unwrap();
    assert!(disk.contains("inline_bot_secret_value_123456"));
    assert!(disk.contains("inline_onebot_token_value"));
    assert!(disk.contains("inline_smtp_pass_value"));
    assert!(disk.contains("inline_admin_password_123"));
    assert!(toml::from_str::<Config>(&disk).is_ok());

    // 再次读取也绝不回显明文
    let again = editor
        .request(s, &[], &json!({"op":"config_read"}))
        .await
        .unwrap();
    for secret in [
        "inline_bot_secret_value_123456",
        "inline_onebot_token_value",
        "inline_smtp_pass_value",
        "inline_admin_password_123",
    ] {
        assert!(!again.to_string().contains(secret));
    }

    // 已有直连 token 的后端允许修改 host/scheme 及内嵌凭据 URL
    let changed = editor
        .request(
            s,
            &[],
            &json!({
                "op": "backend_update",
                "confirm": true,
                "revision": again["revision"],
                "bot_index": 0,
                "backend_index": 0,
                "backend_id": "nonebot",
                "backend": { "url": "wss://user:pass@127.0.0.1:9443/onebot/v11/ws?k=v" }
            }),
        )
        .await
        .unwrap();
    assert!(changed["error"].is_null(), "{changed}");
    let blocked = editor
        .request(
            s,
            &[],
            &json!({
                "op": "backend_update",
                "confirm": true,
                "revision": changed["revision"],
                "bot_index": 0,
                "backend_index": 0,
                "backend_id": "nonebot",
                "backend": { "url": "http://127.0.0.1:8080/bad-scheme" }
            }),
        )
        .await
        .unwrap();
    assert!(blocked["error"].is_string());
}

#[tokio::test]
async fn live_reload_updates_policy_filter_password_and_restart_flag() {
    let t = test("optional").await;
    let s = &t.b.s;
    let path = t._dir.path().join("live.toml");
    tokio::fs::write(&path, cli::EXAMPLE).await.unwrap();
    let editor = settings::Editor::new(path.display().to_string());

    let seen_filter = Arc::new(Mutex::new(String::new()));
    let cap = seen_filter.clone();
    let reloader: runtime::FilterReloader = Arc::new(move |spec: &str| {
        *cap.try_lock().unwrap() = spec.to_string();
        Ok(())
    });
    let rt = runtime::Runtime::new(s.clone(), CancellationToken::new(), Some(reloader));
    web::password(s, false).await.unwrap();
    let old_hash: String = scalar("select v from meta where k='password'")
        .fetch_one(&s.db)
        .await
        .unwrap();

    let read = editor
        .request_live(&rt, &json!({"op":"config_read"}))
        .await
        .unwrap();
    let rev = read["revision"].as_str().unwrap().to_string();

    // 热重载：日志级别、绑定模式、消息格式、媒体大小、管理台密码
    let live = editor
        .request_live(
            &rt,
            &json!({
                "op": "config_save",
                "confirm": true,
                "revision": rev,
                "changes": {
                    "server": { "log_level": "debug" },
                    "identity": { "mode": "disabled" },
                    "message": { "format": "string" },
                    "media": { "max_download_bytes": 123456 },
                    "webui": { "password": "brand_new_password_999" }
                }
            }),
        )
        .await
        .unwrap();
    assert!(live["error"].is_null(), "{live}");
    assert_eq!(live["restart"], false, "{live}");
    assert_eq!(live["password_updated"], true, "{live}");
    assert!(
        live["reload_errors"].as_array().unwrap().is_empty(),
        "{live}"
    );
    assert_eq!(*seen_filter.lock().await, "debug");
    assert_eq!(s.cfg().identity.mode, "disabled");
    assert_eq!(s.cfg().message.format, "string");
    assert_eq!(s.cfg().media.max_download_bytes, 123456);
    let new_hash: String = scalar("select v from meta where k='password'")
        .fetch_one(&s.db)
        .await
        .unwrap();
    assert_ne!(old_hash, new_hash);

    // 真正需要重启的字段：database.busy_timeout_ms / server.json 必须标 restart=true
    let rev2 = live["revision"].as_str().unwrap().to_string();
    let rst = editor
        .request_live(
            &rt,
            &json!({
                "op": "config_save",
                "confirm": true,
                "revision": rev2,
                "changes": {
                    "database": { "busy_timeout_ms": 8000 },
                    "server": { "json": true }
                }
            }),
        )
        .await
        .unwrap();
    assert!(rst["error"].is_null(), "{rst}");
    assert_eq!(rst["restart"], true, "{rst}");
    assert_eq!(rst["restart_pending"], true, "{rst}");
    rt.shutdown().await;
}

#[tokio::test]
async fn bot_avatar_endpoint_auth_and_metadata() {
    let t = test("optional").await;
    let s = &t.b.s;
    let path = t._dir.path().join("av.toml");
    tokio::fs::write(&path, cli::EXAMPLE).await.unwrap();
    web::password(s, false).await.unwrap();
    let mut files = tokio::fs::read_dir(t._dir.path()).await.unwrap();
    let mut pwd = String::new();
    while let Some(x) = files.next_entry().await.unwrap() {
        if x.path().extension().is_some_and(|v| v == "admin") {
            pwd = tokio::fs::read_to_string(x.path()).await.unwrap()
        }
    }
    let png = vec![
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6,
        0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 252, 207, 192, 80,
        15, 0, 4, 133, 1, 128, 132, 169, 140, 33, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
    ];
    *t.b.profile.write().await = Some(bridge::BotProfile {
        id: "5777414462219517083".into(),
        username: "HashCat".into(),
        avatar_url: "https://thirdqq.qlogo.cn/test".into(),
        avatar_mime: "image/png".into(),
        avatar_bytes: png.clone(),
        avatar_rev: "abc123def456".into(),
        fetched_at: now(),
    });

    let url = http(web::router(
        s.clone(),
        vec![t.b.clone()],
        path.display().to_string(),
    ))
    .await;
    let client = reqwest::Client::new();

    // 未登录必须 401
    assert_eq!(
        client
            .get(format!("{url}/api/bot-avatar/{}", t.b.bot.id))
            .send()
            .await
            .unwrap()
            .status(),
        401
    );

    let login = client
        .post(format!("{url}/login"))
        .json(&json!({"password": pwd}))
        .send()
        .await
        .unwrap();
    let cookie = login.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned();
    let csrf = login.json::<Value>().await.unwrap()["csrf"]
        .as_str()
        .unwrap()
        .to_string();

    // read 返回脱敏资料和头像版本
    let read: Value = client
        .post(format!("{url}/api"))
        .header("cookie", &cookie)
        .header("X-CSRF-Token", &csrf)
        .json(&json!({"op":"read"}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(read["Bots"][0]["username"], "HashCat");
    assert_eq!(read["Bots"][0]["has_avatar"], true);
    assert_eq!(read["Bots"][0]["avatar_rev"], "abc123def456");

    // 带 Cookie 正常取回 PNG 与 nosniff
    let img = client
        .get(format!("{url}/api/bot-avatar/{}", t.b.bot.id))
        .header("cookie", &cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(img.status(), 200);
    assert_eq!(img.headers()["content-type"], "image/png");
    assert_eq!(img.headers()["x-content-type-options"], "nosniff");
    assert_eq!(img.bytes().await.unwrap().to_vec(), png);

    // 不存在的 Bot 返回 404
    assert_eq!(
        client
            .get(format!("{url}/api/bot-avatar/missing"))
            .header("cookie", &cookie)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
}

#[tokio::test]
async fn log_buffer_redacts_and_queries() {
    let buf = logbuf::LogBuffer::new();
    let mut fields = serde_json::Map::new();
    fields.insert("token".into(), json!("[redacted]"));
    buf.push(
        "info".into(),
        "kasane::qq".into(),
        "Authorization: Bearer supersecretvalue".into(),
        fields,
    );
    buf.push(
        "warn".into(),
        "kasane::transport".into(),
        "reconnect scheduled".into(),
        serde_json::Map::new(),
    );

    let all = buf.query(0, None, None, None, 50);
    assert_eq!(all["entries"].as_array().unwrap().len(), 2);
    assert!(!all.to_string().contains("supersecretvalue"));
    assert!(
        all["entries"][0]["message"]
            .as_str()
            .unwrap()
            .contains("[redacted]")
    );

    let warns = buf.query(0, Some("warn"), None, None, 50);
    assert_eq!(warns["entries"].as_array().unwrap().len(), 1);
    assert_eq!(warns["entries"][0]["target"], "kasane::transport");

    let inc = buf.query(1, None, None, None, 50);
    assert_eq!(inc["entries"].as_array().unwrap().len(), 1);
    assert_eq!(inc["entries"][0]["seq"], 2);
}

#[tokio::test]
async fn web_extended_endpoints_auth_and_logout() {
    let t = test("optional").await;
    let s = &t.b.s;
    let path = t._dir.path().join("srv.toml");
    tokio::fs::write(&path, cli::EXAMPLE).await.unwrap();
    web::password(s, false).await.unwrap();
    let mut files = tokio::fs::read_dir(t._dir.path()).await.unwrap();
    let mut pwd = String::new();
    while let Some(x) = files.next_entry().await.unwrap() {
        if x.path().extension().is_some_and(|v| v == "admin") {
            pwd = tokio::fs::read_to_string(x.path()).await.unwrap()
        }
    }
    let logs = logbuf::LogBuffer::new();
    logs.push(
        "info".into(),
        "kasane::cli".into(),
        "started".into(),
        serde_json::Map::new(),
    );
    let url = http(web::router_with_logs(
        s.clone(),
        vec![t.b.clone()],
        path.display().to_string(),
        logs,
    ))
    .await;
    let client = reqwest::Client::new();
    let login = client
        .post(format!("{url}/login"))
        .json(&json!({"password": pwd}))
        .send()
        .await
        .unwrap();
    let cookie = login.headers()["set-cookie"]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned();
    let csrf = login.json::<Value>().await.unwrap()["csrf"]
        .as_str()
        .unwrap()
        .to_string();

    // 流式日志未带 CSRF 必须 401
    assert_eq!(
        client
            .post(format!("{url}/api/logs/stream"))
            .header("cookie", &cookie)
            .send()
            .await
            .unwrap()
            .status(),
        401
    );

    // 真实 API 查询
    for payload in [
        json!({"op":"logs"}),
        json!({"op":"identities","limit":10}),
        json!({"op":"messages","limit":10}),
        json!({"op":"groups"}),
    ] {
        let res = client
            .post(format!("{url}/api"))
            .header("cookie", &cookie)
            .header("X-CSRF-Token", &csrf)
            .json(&payload)
            .send()
            .await
            .unwrap();
        assert_eq!(res.status(), 200);
        let body: Value = res.json().await.unwrap();
        assert!(body.get("error").is_none(), "{body}");
    }

    // 退出后旧会话立刻失效
    let logout = client
        .post(format!("{url}/api"))
        .header("cookie", &cookie)
        .header("X-CSRF-Token", &csrf)
        .json(&json!({"op":"logout"}))
        .send()
        .await
        .unwrap();
    assert_eq!(logout.status(), 200);
    assert!(
        logout.headers()["set-cookie"]
            .to_str()
            .unwrap()
            .contains("Max-Age=0")
    );
    assert_eq!(
        client
            .post(format!("{url}/api"))
            .header("cookie", &cookie)
            .header("X-CSRF-Token", &csrf)
            .json(&json!({"op":"read"}))
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
}

#[tokio::test]
async fn config_editor_identity_messages_and_templates() {
    let t = test("optional").await;
    let file = t._dir.path().join("messages.toml");
    let legacy = cli::EXAMPLE
        .split_once("[identity.messages]")
        .map(|(head, tail)| {
            let rest = tail.split_once("[verification]").map(|(_, r)| r).unwrap();
            format!("{head}[verification]{rest}")
        })
        .unwrap();
    tokio::fs::write(&file, legacy).await.unwrap();
    let editor = settings::Editor::new(file.display().to_string());
    let bots = std::slice::from_ref(&t.b);
    let s = &t.b.s;

    // 单遍替换不递归展开
    assert_eq!(
        IdentityMessages::render("{a} {b} {unknown} {dangling", &[("a", "{b}"), ("b", "ok")]),
        "{b} ok {unknown} {dangling"
    );

    // 缺少 [identity.messages] 的旧配置也能读取全部默认值
    let read = editor
        .request(s, bots, &json!({"op":"config_read"}))
        .await
        .unwrap();
    let rev = read["revision"].as_str().unwrap().to_string();
    assert_eq!(
        read["meta"]["identity"]["messages"]["link_success"],
        "身份已关联"
    );
    assert_eq!(
        read["groups"]["identity.messages"]["values"]["err_invalid"],
        "参数或数据格式错误"
    );

    // 校验拒绝空串、含换行主题、缺 {code} 或缺 {token}
    for bad in [
        json!({"identity.messages":{"code_sent":"   "}}),
        json!({"identity.messages":{"email_subject":"line1\nline2"}}),
        json!({"identity.messages":{"email_body":"没有占位符"}}),
        json!({"identity.messages":{"link_token":"没有口令占位符"}}),
    ] {
        let res = editor
            .request(
                s,
                bots,
                &json!({"op":"config_save","confirm":true,"revision":rev,"changes":bad}),
            )
            .await
            .unwrap();
        assert!(res["error"].is_string(), "should reject {bad}: {res}");
    }

    // 保存自定义文案，自动创建 [identity.messages] 并保留注释与热重载
    let saved = editor
        .request(
            s,
            bots,
            &json!({
                "op": "config_save",
                "confirm": true,
                "revision": rev,
                "changes": {
                    "identity.messages": {
                        "code_sent": "已发到 {email}，{expires}s 内用 {verify_cmd}",
                        "verify_success": "OK {link_cmd} -> {vid}",
                        "link_token": "群里发 {link_cmd} {token}",
                        "email_subject": "自定义主题",
                        "email_body": "Code={code} TTL={expires}",
                        "err_invalid": "格式不对，检查一下",
                        "private_only": "别在群里发"
                    }
                }
            }),
        )
        .await
        .unwrap();
    assert!(saved["error"].is_null(), "{saved}");
    assert_eq!(saved["restart"], false);
    let written = tokio::fs::read_to_string(&file).await.unwrap();
    assert!(written.contains("[identity.messages]"));
    assert!(written.contains("# 初次运行仅开启本机管理台"));

    // 校验 allow_group_binding = false 时返回自定义 private_only
    s.update_cfg(|c| c.identity.allow_group_binding = false);
    let u = s.resolve("1001", "", "MSG_USER").await.unwrap();
    let priv_reply = s
        .command("1001", &u, "/bind 1234567", true, "optional")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(priv_reply, "别在群里发");

    // 经由 Bridge 入口发送非法命令参数，返回自定义 err_invalid
    t.b.ingest(event("bad_bind", "/bind abc")).await.unwrap();
    let logged = t.log.lock().await;
    assert!(
        logged
            .iter()
            .any(|(_, body)| body["content"] == "格式不对，检查一下"),
        "expected custom err_invalid reply, got: {logged:?}"
    );
}

#[tokio::test]
async fn group_binding_and_qq_email_auto_merge() {
    let t = test("optional").await;
    let s = &t.b.s;
    assert!(s.cfg().identity.allow_group_binding);

    // 私聊绑定并邮箱验证 QQ
    t.b.ingest(event("p1", "/bind 55667788")).await.unwrap();
    let code1 = t.mail.lock().await.clone();
    t.b.ingest(event("p2", &format!("/bindcode {code1}")))
        .await
        .unwrap();
    let private_u = s.resolve("1001", "", "PRIVATE").await.unwrap();
    assert_eq!(private_u.qq, Some(55667788));
    assert!(private_u.verified);

    // 群内允许生成 /link 口令
    let link_msg = s
        .command("1001", &private_u, "/link", true, "optional")
        .await
        .unwrap()
        .unwrap();
    assert!(link_msg.contains("/link ") && link_msg.contains("120 秒"));

    // 绕过发信冷却，测试群内未绑定 uid 验证同一 QQ 后自动合并
    q("delete from sends").execute(&s.db).await.unwrap();
    t.b.ingest(group("g1", "/bind 55667788")).await.unwrap();
    let code2 = t.mail.lock().await.clone();
    let member_before = s.resolve("1001", "ROOM", "MEMBER").await.unwrap();
    assert_ne!(member_before.id, private_u.id);
    assert_eq!(member_before.qq, None);

    let reply = s
        .command(
            "1001",
            &member_before,
            &format!("/bindcode {code2}"),
            true,
            "optional",
        )
        .await
        .unwrap()
        .unwrap();
    assert!(reply.contains("验证成功"), "{reply}");
    let member_after = s.resolve("1001", "ROOM", "MEMBER").await.unwrap();
    assert_eq!(member_after.id, private_u.id);
    assert_eq!(member_after.qq, Some(55667788));

    // 同群已有另一 external 归属 owner 时，自动合并应拒绝为 Conflict 而不是 UNIQUE 报错
    q("delete from sends").execute(&s.db).await.unwrap();
    let intruder = s.resolve("1001", "ROOM", "OTHER_MEMBER").await.unwrap();
    s.command("1001", &intruder, "/bind 55667788", true, "optional")
        .await
        .unwrap();
    let code3 = t.mail.lock().await.clone();
    let err = s.verify("1001", intruder.id, &code3).await.unwrap_err();
    assert_eq!(fault(&err).code(), 1409);

    // 目标 QQ 若只是未验证占用（none 模式），不得自动合并
    let squatter = s.resolve("1001", "", "SQUATTER").await.unwrap();
    s.bind(squatter.id, Some(66778899), "none").await.unwrap();
    q("delete from sends").execute(&s.db).await.unwrap();
    let newcomer = s.resolve("1001", "ROOM2", "NEW").await.unwrap();
    s.command("1001", &newcomer, "/bind 66778899", true, "optional")
        .await
        .unwrap();
    let code4 = t.mail.lock().await.clone();
    let err2 = s.verify("1001", newcomer.id, &code4).await.unwrap_err();
    assert_eq!(fault(&err2).code(), 1409);

    // none 模式自身永不自动合并
    s.update_cfg(|c| c.identity.verification = "none".into());
    let third = s.resolve("1001", "ROOM3", "THIRD").await.unwrap();
    let err3 = s
        .command("1001", &third, "/bind 55667788", true, "optional")
        .await
        .unwrap_err();
    assert_eq!(fault(&err3).code(), 1409);

    // 关闭 allow_group_binding 后，群聊恢复返回 private_only
    s.update_cfg(|c| c.identity.allow_group_binding = false);
    let blocked = s
        .command("1001", &third, "/bind 77889900", true, "optional")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(blocked, s.cfg().identity.messages.private_only);
}
