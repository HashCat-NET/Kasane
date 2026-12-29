//! 嵌入式 WebUI HTTP 服务与管理 API 模块。
//!
//! 直接内嵌 `webui/index.html` 单文件前端，提供登录认证（Argon2 + HttpOnly Cookie + CSRF）、
//! 实时指标查询、日志 SSE 推送、Bot 头像代理缓存及热重载配置编辑接口。
//! THREADING: Argon2 哈希计算与验证均放入 `spawn_blocking`；会话与登录限流窗口仅驻留内存。
use super::*;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{
        Html, IntoResponse,
        sse::{Event as SseEvent, KeepAlive, Sse},
    },
    routing::{get, post},
};
use std::{
    collections::{HashMap, VecDeque},
    convert::Infallible,
    path::Path,
};
use tokio::sync::Mutex;

/// 计算明文密码的 Argon2 摘要并写入 `meta.password`（至少 12 字符）。
///
/// NOTE: 旧会话记录的 `rev` 字段绑定原摘要，写入新摘要后全部既有会话自动失效。
pub async fn set_password_value(s: &Store, plain: &str) -> Result<()> {
    ensure!(plain.len() >= 12, "管理密码至少 12 字符");
    let value = plain.to_string();
    let hash = tokio::task::spawn_blocking(move || {
        let salt =
            SaltString::encode_b64(&rand::random::<[u8; 16]>()).map_err(|_| anyhow!("salt"))?;
        Argon2::default()
            .hash_password(value.as_bytes(), &salt)
            .map(|v| v.to_string())
            .map_err(|_| anyhow!("密码摘要错误"))
    })
    .await??;
    q("insert or replace into meta values('password',?)")
        .bind(hash)
        .execute(&s.db)
        .await?;
    Ok(())
}

/// 初始化或重置 WebUI 管理员密码。
///
/// 若配置中指定了 `webui.password` 或 `webui.password_env` 则使用配置值；
/// 否则生成随机凭据并以 `0600` 权限写入数据库同目录的临时 `.admin` 文件供首次读取。
pub async fn password(s: &Store, reset: bool) -> Result<()> {
    let cfg = s.cfg();
    let from_cfg = resolve_optional_secret(&cfg.webui.password, &cfg.webui.password_env);
    if !reset
        && from_cfg.is_none()
        && scalar::<_, i64>("select count(*) from meta where k='password'")
            .fetch_one(&s.db)
            .await?
            > 0
    {
        return Ok(());
    }
    let value = from_cfg.clone().unwrap_or_else(random);
    ensure!(value.len() >= 12, "管理密码至少 12 字符");
    if from_cfg.is_none() {
        use tokio::io::AsyncWriteExt;
        let name = format!("{}.{}.admin", cfg.database.path, &random()[..8]);
        let mut opts = tokio::fs::OpenOptions::new();
        opts.create_new(true).write(true);
        #[cfg(unix)]
        opts.mode(0o600);
        let mut f = opts.open(&name).await?;
        f.write_all(value.as_bytes()).await?;
        f.flush().await?;
        eprintln!("管理员初始化凭据：{name}（读取后请安全移除）")
    }
    set_password_value(s, &value).await
}

/// WebUI 服务共享状态。
struct Admin {
    editor: settings::Editor,
    s: Store,
    runtime: Arc<runtime::Runtime>,
    logs: Arc<logbuf::LogBuffer>,
    config_file: String,
    /// 服务进程启动单调时钟起点，用于计算运行时长。
    start: Instant,
    /// 最近 60 秒内的登录尝试时间戳队列（限流 6 次/分钟）。
    attempts: Mutex<VecDeque<i64>>,
    /// 内存会话表：`cookie -> (csrf_token, expires_unix, password_hash_rev)`。
    sessions: Mutex<HashMap<String, (String, i64, String)>>,
}

/// 测试辅助：使用静态 Bot 列表和独立空日志缓冲构建 WebUI 路由。
#[cfg(test)]
pub fn router(s: Store, bots: Vec<Arc<Bridge>>, file: String) -> Router {
    router_with_logs(s, bots, file, logbuf::LogBuffer::new())
}

/// 测试辅助：使用静态 Bot 列表与指定日志缓冲构建 WebUI 路由。
#[cfg(test)]
pub fn router_with_logs(
    s: Store,
    bots: Vec<Arc<Bridge>>,
    file: String,
    logs: Arc<logbuf::LogBuffer>,
) -> Router {
    let rt = runtime::Runtime::with_static_bots(s.clone(), bots);
    router_with_runtime(s, rt, file, logs)
}

/// 构建绑定动态 `Runtime` 的 WebUI `axum::Router`，统一附带 `no-store` 与严格的同源 CSP 响应头。
pub fn router_with_runtime(
    s: Store,
    runtime: Arc<runtime::Runtime>,
    file: String,
    logs: Arc<logbuf::LogBuffer>,
) -> Router {
    Router::new()
        .route("/", get(|| async { Html(include_str!("../webui/index.html")) }))
        .route("/login", post(login))
        .route("/api", post(api))
        .route("/api/logs/stream", post(logs_stream))
        .route("/api/bot-avatar/{bot}", get(bot_avatar))
        .layer(axum::extract::DefaultBodyLimit::max(65536))
        .layer(axum::middleware::map_response(
            |mut response: axum::response::Response| async move {
                response.headers_mut().insert(
                    "cache-control",
                    axum::http::HeaderValue::from_static("no-store"),
                );
                response.headers_mut().insert(
                    "content-security-policy",
                    axum::http::HeaderValue::from_static(
                        "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
                    ),
                );
                response
            },
        ))
        .with_state(Arc::new(Admin {
            editor: settings::Editor::new(file.clone()),
            s,
            runtime,
            logs,
            config_file: file,
            start: Instant::now(),
            attempts: Mutex::default(),
            sessions: Mutex::default(),
        }))
}

/// 校验管理员密码（每分钟最多 6 次）并签发 HttpOnly 会话 Cookie 与 CSRF 令牌。
async fn login(State(a): State<Arc<Admin>>, Json(v): Json<Value>) -> impl IntoResponse {
    {
        let mut times = a.attempts.lock().await;
        times.retain(|x| *x > now() - 60);
        if times.len() >= 6 {
            return StatusCode::TOO_MANY_REQUESTS.into_response();
        }
        times.push_back(now());
    }
    let Ok(hash) = scalar::<_, String>("select v from meta where k='password'")
        .fetch_one(&a.s.db)
        .await
    else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let rev = a.s.digest(&hash);
    let ok = tokio::task::spawn_blocking(move || {
        PasswordHash::new(&hash).is_ok_and(|h| {
            Argon2::default()
                .verify_password(v["password"].as_str().unwrap_or("").as_bytes(), &h)
                .is_ok()
        })
    })
    .await
    .unwrap_or(false);
    if !ok {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let key = random();
    let csrf = random();
    let mut sessions = a.sessions.lock().await;
    sessions.retain(|_, (_, t, _)| *t > now());
    if sessions.len() >= 64 {
        sessions.clear()
    }
    sessions.insert(key.clone(), (csrf.clone(), now() + 3600, rev));
    (
        [(
            "set-cookie",
            format!("kasane={key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600"),
        )],
        Json(json!({"csrf": csrf})),
    )
        .into_response()
}

/// 校验请求 Cookie 是否指向有效且匹配当前密码摘要的会话，并按需校验 `X-CSRF-Token`。
async fn authorized(a: &Admin, h: &HeaderMap, require_csrf: bool) -> Option<String> {
    let cookie = h
        .get("cookie")
        .and_then(|x| x.to_str().ok())
        .and_then(|s| s.split(';').find_map(|k| k.trim().strip_prefix("kasane=")))
        .unwrap_or("");
    let hash = scalar::<_, String>("select v from meta where k='password'")
        .fetch_one(&a.s.db)
        .await
        .unwrap_or_default();
    let ok = a
        .sessions
        .lock()
        .await
        .get(cookie)
        .is_some_and(|(csrf, t, rev)| {
            *t > now()
                && *rev == a.s.digest(&hash)
                && (!require_csrf || h.get("x-csrf-token").is_some_and(|x| x == csrf.as_str()))
        });
    ok.then(|| cookie.to_string())
}

/// 代理输出已缓存的 Bot 头像二进制，仅要求登录 Cookie 鉴权并禁止浏览器 MIME 嗅探。
async fn bot_avatar(
    State(a): State<Arc<Admin>>,
    axum::extract::Path(bot_id): axum::extract::Path<String>,
    h: HeaderMap,
) -> impl IntoResponse {
    if authorized(&a, &h, false).await.is_none() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Some(bot) = a.runtime.bots().into_iter().find(|b| b.bot.id == bot_id) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let guard = bot.profile.read().await;
    let Some(profile) = guard.as_ref().filter(|p| !p.avatar_bytes.is_empty()) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let ct = axum::http::HeaderValue::from_str(&profile.avatar_mime)
        .unwrap_or_else(|_| axum::http::HeaderValue::from_static("application/octet-stream"));
    (
        [
            (axum::http::header::CONTENT_TYPE, ct),
            (
                axum::http::header::CACHE_CONTROL,
                axum::http::HeaderValue::from_static("private, max-age=300"),
            ),
            (
                axum::http::header::X_CONTENT_TYPE_OPTIONS,
                axum::http::HeaderValue::from_static("nosniff"),
            ),
        ],
        profile.avatar_bytes.clone(),
    )
        .into_response()
}

/// 通过 Server-Sent Events 推送脱敏后的实时日志流（需同时校验 Cookie 与 CSRF 令牌）。
async fn logs_stream(State(a): State<Arc<Admin>>, h: HeaderMap) -> impl IntoResponse {
    if authorized(&a, &h, true).await.is_none() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let rx = a.logs.subscribe();
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        match rx.recv().await {
            Ok(entry) => {
                let data = serde_json::to_string(&entry).unwrap_or_else(|_| "{}".into());
                Some((Ok::<_, Infallible>(SseEvent::default().data(data)), rx))
            }
            Err(tokio::sync::broadcast::error::RecvError::Lagged(n)) => {
                let data = json!({"lagged": n}).to_string();
                Some((Ok(SseEvent::default().event("lagged").data(data)), rx))
            }
            Err(tokio::sync::broadcast::error::RecvError::Closed) => None,
        }
    });
    Sse::new(stream)
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
        .into_response()
}

/// 统一管理 API 入口（`POST /api`），鉴权后处理注销或转交 `Admin::process`。
async fn api(State(a): State<Arc<Admin>>, h: HeaderMap, Json(v): Json<Value>) -> impl IntoResponse {
    let Some(cookie) = authorized(&a, &h, true).await else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if v["op"] == "logout" {
        a.sessions.lock().await.remove(&cookie);
        return (
            [(
                "set-cookie",
                "kasane=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0",
            )],
            Json(json!({})),
        )
            .into_response();
    }
    match a.process(v).await {
        Ok(x) => Json(x).into_response(),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": fault(&e).to_string()})),
        )
            .into_response(),
    }
}

impl Admin {
    /// 根据 `op` 分发配置编辑、分页查询、运行指标读取或需显式 `confirm: true` 的写操作。
    async fn process(&self, v: Value) -> Result<Value> {
        let s = &self.s;
        let op = string(&v["op"])?;
        if matches!(
            op,
            "config_read"
                | "config_save"
                | "bot_create"
                | "bot_update"
                | "bot_delete"
                | "backend_create"
                | "backend_update"
                | "backend_delete"
                | "group_mode_set"
        ) {
            return self.editor.request_live(&self.runtime, &v).await;
        }
        match op {
            "logs" => {
                let after = v["after"].as_u64().unwrap_or(0);
                let level = v["level"].as_str();
                let target = v["target"].as_str();
                let qtext = v["q"].as_str();
                let limit = v["limit"].as_u64().unwrap_or(300) as usize;
                return Ok(self.logs.query(after, level, target, qtext, limit));
            }
            "identities" => return self.query_identities(&v).await,
            "identity_detail" => {
                return self
                    .query_identity_detail(v["id"].as_i64().unwrap_or(0))
                    .await;
            }
            "messages" => return self.query_messages(&v).await,
            "groups" => return self.query_groups().await,
            "read" => {}
            _ => {
                ensure!(v["confirm"] == true, Fault::Denied);
                let id = v["id"].as_i64().unwrap_or_default();
                match op {
                    "approve" => s.approve(id).await?,
                    "unbind" => s.bind(id, None, "none").await?,
                    "migrate" => {
                        s.migrate(id).await?;
                    }
                    "backup" => backup_now(s).await?,
                    "smtp" => {
                        ensure!((10000..100000000000).contains(&id), Fault::Invalid);
                        s.cfg()
                            .smtp
                            .send(id, "[Kasane] SMTP 连接测试", "Kasane SMTP 测试")
                            .await?;
                    }
                    "reconnect" => {
                        let live_bots = self.runtime.bots();
                        let b = live_bots
                            .iter()
                            .find(|b| v["bot"] == b.bot.id)
                            .ok_or(Fault::Missing)?;
                        if let Some(name) = v["backend"].as_str() {
                            let routes = b.route_list();
                            let r = routes
                                .iter()
                                .find(|r| r.c.id == name)
                                .ok_or(Fault::Missing)?;
                            r.reconnect.notify_waiters()
                        } else {
                            b.api.invalidate().await;
                            b.reconnect.notify_waiters();
                            let bp = b.clone();
                            tokio::spawn(async move {
                                let _ = bp.refresh_profile().await;
                            });
                        }
                    }
                    _ => bail!(Fault::Invalid),
                }
                storage::audit(
                    &mut *s.db.acquire().await?,
                    &format!("web:{op}"),
                    if op == "smtp" { 0 } else { id },
                )
                .await?;
                return Ok(json!({}));
            }
        }
        self.read_overview().await
    }

    /// 按状态与关键字筛选并分页返回未合并的用户身份列表（真实 QQ 均脱敏）。
    async fn query_identities(&self, v: &Value) -> Result<Value> {
        let s = &self.s;
        let query = v["q"].as_str().unwrap_or("").trim().to_lowercase();
        let status = v["status"].as_str().unwrap_or("all");
        let limit = v["limit"].as_u64().unwrap_or(50).clamp(1, 200) as i64;
        let offset = v["offset"].as_u64().unwrap_or(0) as i64;

        let rows = q(
            "select p.id, p.app, p.vid, p.qq, p.method, p.verified, p.created, p.updated,
                    v.qq, v.expires, v.op,
                    (select count(*) from external e where e.uid = p.id),
                    (select pr.name from profiles pr where pr.uid = p.id and pr.name != '' limit 1)
             from people p
             left join pending v on p.id = v.uid
             where p.merged is null
             order by p.id desc
             limit 2000",
        )
        .fetch_all(&s.db)
        .await?;

        let mut filtered = Vec::new();
        for x in rows {
            let id = x.get::<i64, _>(0);
            let app = x.get::<String, _>(1);
            let vid = x.get::<i64, _>(2);
            let qq_opt = x.get::<Option<i64>, _>(3);
            let qq_masked = qq_opt.map(binding::mask);
            let method = x.get::<String, _>(4);
            let verified = x.get::<bool, _>(5);
            let created = x.get::<i64, _>(6);
            let updated = x.get::<i64, _>(7);
            let pending_qq = x.get::<Option<i64>, _>(8).map(binding::mask);
            let pending_exp = x.get::<Option<i64>, _>(9);
            let pending_op = x.get::<Option<String>, _>(10);
            let ext_count = x.get::<i64, _>(11);
            let nickname = x.get::<Option<String>, _>(12).unwrap_or_default();

            let match_status = match status {
                "bound" => qq_opt.is_some(),
                "virtual" => qq_opt.is_none(),
                "verified" => verified,
                "pending" => pending_qq.is_some() && pending_exp.unwrap_or(0) > now(),
                _ => true,
            };
            if !match_status {
                continue;
            }
            if !query.is_empty() {
                let hay = format!(
                    "{id} {app} {vid} {} {method} {} {nickname}",
                    qq_masked.as_deref().unwrap_or(""),
                    pending_qq.as_deref().unwrap_or("")
                )
                .to_lowercase();
                if !hay.contains(&query) {
                    continue;
                }
            }
            filtered.push(json!({
                "id": id,
                "app": app,
                "virtual": vid,
                "qq": qq_masked,
                "method": method,
                "verified": verified,
                "created": created,
                "updated": updated,
                "pending": pending_qq,
                "expires": pending_exp,
                "pending_op": pending_op,
                "ext_count": ext_count,
                "nickname": nickname,
            }));
        }
        let total = filtered.len();
        let page: Vec<Value> = filtered
            .into_iter()
            .skip(offset as usize)
            .take(limit as usize)
            .collect();
        Ok(json!({
            "rows": page,
            "total": total,
            "offset": offset,
            "limit": limit,
            "verification": s.cfg().identity.verification,
        }))
    }

    /// 查询单个内部用户的完整详情（含关联场景数、消息数、群昵称资料及待审状态）。
    async fn query_identity_detail(&self, id: i64) -> Result<Value> {
        ensure!(id > 0, Fault::Invalid);
        let s = &self.s;
        let row = q(
            "select p.id, p.app, p.vid, p.qq, p.method, p.verified, p.created, p.updated,
                    v.qq, v.expires, v.tries, v.ready, v.op
             from people p
             left join pending v on p.id = v.uid
             where p.id = ? and p.merged is null",
        )
        .bind(id)
        .fetch_optional(&s.db)
        .await?
        .ok_or(Fault::Missing)?;
        let ext_count: i64 = scalar("select count(*) from external where uid = ?")
            .bind(id)
            .fetch_one(&s.db)
            .await?;
        let msg_count: i64 = scalar("select count(*) from messages where uid = ?")
            .bind(id)
            .fetch_one(&s.db)
            .await?;
        let mut profiles = Vec::new();
        for pr in q("select pr.name, pr.role, r.gid
             from profiles pr
             left join rooms r on r.ext = pr.room
             where pr.uid = ?
             limit 50")
        .bind(id)
        .fetch_all(&s.db)
        .await?
        {
            profiles.push(json!({
                "name": pr.get::<String, _>(0),
                "role": pr.get::<String, _>(1),
                "group_id": pr.get::<Option<i64>, _>(2),
            }));
        }
        Ok(json!({
            "id": row.get::<i64, _>(0),
            "app": row.get::<String, _>(1),
            "virtual": row.get::<i64, _>(2),
            "qq": row.get::<Option<i64>, _>(3).map(binding::mask),
            "method": row.get::<String, _>(4),
            "verified": row.get::<bool, _>(5),
            "created": row.get::<i64, _>(6),
            "updated": row.get::<i64, _>(7),
            "pending": row.get::<Option<i64>, _>(8).map(binding::mask),
            "expires": row.get::<Option<i64>, _>(9),
            "tries": row.get::<Option<i64>, _>(10),
            "ready": row.get::<Option<i64>, _>(11),
            "pending_op": row.get::<Option<String>, _>(12),
            "ext_count": ext_count,
            "msg_count": msg_count,
            "profiles": profiles,
            "verification": s.cfg().identity.verification,
        }))
    }

    /// 按方向、状态、群与关键字筛选消息元数据；仅在开启 `record_content` 时返回正文预览。
    async fn query_messages(&self, v: &Value) -> Result<Value> {
        let s = &self.s;
        let query = v["q"].as_str().unwrap_or("").trim().to_lowercase();
        let direction = v["direction"].as_str().unwrap_or("all");
        let status = v["status"].as_str().unwrap_or("all");
        let group_id = v["group_id"].as_i64().unwrap_or(0);
        let limit = v["limit"].as_u64().unwrap_or(50).clamp(1, 200) as i64;
        let offset = v["offset"].as_u64().unwrap_or(0) as i64;

        let rows = q(
            "select m.id, m.app, m.gid, m.dir, m.seq, m.deleted, m.t, m.mid, m.body,
                    (select count(*) from deliveries d where d.mid = m.id)
             from messages m
             order by m.id desc
             limit 1000",
        )
        .fetch_all(&s.db)
        .await?;

        let mut filtered = Vec::new();
        for x in rows {
            let id = x.get::<i64, _>(0);
            let app = x.get::<String, _>(1);
            let gid = x.get::<i64, _>(2);
            let dir = x.get::<String, _>(3);
            let seq = x.get::<i64, _>(4);
            let deleted = x.get::<i64, _>(5) != 0;
            let t = x.get::<i64, _>(6);
            let mid = x.get::<String, _>(7);
            let official = format!(
                "…{}",
                mid.chars()
                    .rev()
                    .take(4)
                    .collect::<String>()
                    .chars()
                    .rev()
                    .collect::<String>()
            );
            let record = s.cfg().message.record_content;
            let body = if record {
                x.get::<Option<String>, _>(8)
            } else {
                None
            };
            let deliveries = x.get::<i64, _>(9);

            if direction != "all" && dir != direction {
                continue;
            }
            if status == "deleted" && !deleted {
                continue;
            }
            if status == "active" && deleted {
                continue;
            }
            if group_id > 0 && gid != group_id {
                continue;
            }
            if !query.is_empty() {
                let hay = format!("{id} {app} {gid} {dir} {official}").to_lowercase();
                if !hay.contains(&query) {
                    continue;
                }
            }
            filtered.push(json!({
                "id": id,
                "app": app,
                "group_id": gid,
                "direction": dir,
                "seq": seq,
                "deleted": deleted,
                "time": t,
                "official": official,
                "deliveries": deliveries,
                "has_body": body.is_some(),
                "body_preview": body.as_deref().map(preview_body),
            }));
        }
        let total = filtered.len();
        let page: Vec<Value> = filtered
            .into_iter()
            .skip(offset as usize)
            .take(limit as usize)
            .collect();
        Ok(json!({
            "rows": page,
            "total": total,
            "offset": offset,
            "limit": limit,
            "record_content": s.cfg().message.record_content,
        }))
    }

    /// 返回全部已发现群组的统计信息、当前覆写策略及最终生效模式。
    async fn query_groups(&self) -> Result<Value> {
        let s = &self.s;
        let current_cfg = s.cfg();
        let disk_cfg = self.editor.read_config().await.ok();
        let cfg_ref = disk_cfg.as_ref().unwrap_or(&current_cfg);
        let rows = q("select r.app, r.gid, r.seen,
                    (select count(*) from messages m where m.app = r.app and m.gid = r.gid),
                    (select count(*) from external e where e.app = r.app and e.room = r.ext)
             from rooms r
             order by r.seen desc
             limit 500")
        .fetch_all(&s.db)
        .await?;
        let mut out = Vec::new();
        for x in rows {
            let app = x.get::<String, _>(0);
            let gid = x.get::<i64, _>(1);
            let seen = x.get::<i64, _>(2);
            let msg_count = x.get::<i64, _>(3);
            let member_count = x.get::<i64, _>(4);
            let bot = cfg_ref.bots.iter().find(|b| b.app_id == app);
            let override_mode = bot
                .and_then(|b| b.group_modes.get(&gid.to_string()))
                .cloned();
            let bot_mode = bot.and_then(|b| b.mode.clone());
            let effective_mode = override_mode
                .as_deref()
                .or(bot_mode.as_deref())
                .unwrap_or(&cfg_ref.identity.mode)
                .to_string();
            out.push(json!({
                "app": app,
                "bot_id": bot.map(|b| b.id.as_str()),
                "group_id": gid,
                "seen": seen,
                "msg_count": msg_count,
                "member_count": member_count,
                "override_mode": override_mode.unwrap_or_else(|| "inherit".into()),
                "effective_mode": effective_mode,
            }));
        }
        Ok(json!({ "rows": out }))
    }

    /// 汇总概览页及旧版兼容接口所需的 Bot、后端、活动曲线、指标、消息与审计快照。
    async fn read_overview(&self) -> Result<Value> {
        let s = &self.s;
        let cfg = s.cfg();
        let live_bots = self.runtime.bots();
        let mut bots = vec![];
        let mut backends = vec![];
        let mut total_requests = 0i64;
        let mut total_errors = 0i64;
        let mut total_millis = 0i64;
        let mut bots_online = 0i64;
        let mut backends_connected = 0i64;
        for b in &live_bots {
            let count = b.api.calls.load(Relaxed);
            let failed = b.api.failures.load(Relaxed);
            let millis = b.api.millis.load(Relaxed);
            let online = b.status()["online"].as_bool().unwrap_or(false);
            if online {
                bots_online += 1;
            }
            total_requests += count;
            total_errors += failed;
            total_millis += millis;
            let ttl = (b.api.expires.load(Relaxed) - now()).max(0);
            let routes = b.route_list();
            let policy_mode = b.policy.borrow().0.clone();
            let profile = b.profile.read().await.clone();
            let (username, qq_bot_id, has_avatar, avatar_rev) = match profile {
                Some(p) => (
                    (!p.username.is_empty()).then_some(p.username),
                    (!p.id.is_empty()).then_some(p.id),
                    !p.avatar_bytes.is_empty(),
                    p.avatar_rev,
                ),
                None => (None, None, false, String::new()),
            };
            bots.push(json!({
                "bot": b.bot.id,
                "app_id": b.bot.app_id,
                "enabled": true,
                "running": true,
                "transport": b.bot.transport,
                "self_id": b.bot.self_id,
                "online": online,
                "token_ttl": ttl,
                "mode": policy_mode.as_deref().unwrap_or("inherit"),
                "webhook_listen": b.bot.webhook.as_ref().map(|h| h.listen.clone()),
                "webhook_path": b.bot.webhook.as_ref().map(|h| h.path.clone()),
                "events": b.events.load(Relaxed),
                "requests": count,
                "errors": failed,
                "avg_ms": millis / count.max(1),
                "backend_count": routes.len(),
                "username": username,
                "qq_bot_id": qq_bot_id,
                "has_avatar": has_avatar,
                "avatar_rev": avatar_rev,
            }));
            for r in &routes {
                let conns = r.clients.load(Relaxed);
                if conns > 0 {
                    backends_connected += 1;
                }
                let (_, preview, redacted) = settings::url_preview(&r.c.url);
                backends.push(json!({
                    "bot": b.bot.id,
                    "backend": r.c.id,
                    "enabled": true,
                    "type": r.c.r#type,
                    "url_preview": preview,
                    "url_redacted": redacted,
                    "listen": r.c.listen,
                    "path": r.c.path,
                    "connections": conns,
                    "queue": r.bus.len(),
                    "errors": r.errors.load(Relaxed),
                    "verified_only": r.c.verified_only,
                    "allow_actions": r.c.allow_actions,
                    "allow_send": r.c.allow_send,
                    "allow_manage": r.c.allow_manage,
                    "heartbeat_interval_ms": r.c.heartbeat_interval_ms,
                    "reconnect_interval_ms": r.c.reconnect_interval_ms,
                    "retries": r.c.retries,
                    "events": r.c.events,
                    "groups": r.c.groups,
                    "deny_groups": r.c.deny_groups,
                    "users": r.c.users,
                    "token_configured": !r.c.access_token.is_empty() || !r.c.access_token_env.is_empty(),
                    "hmac_configured": !r.c.secret.is_empty() || !r.c.secret_env.is_empty(),
                }));
            }
        }
        let mut users = vec![];
        for x in q("select p.id,p.app,p.vid,p.qq,p.method,p.verified,v.qq,v.expires from people p left join pending v on p.id=v.uid where merged is null order by id desc limit 500").fetch_all(&s.db).await?{
            users.push(json!({
                "id": x.get::<i64, _>(0),
                "app": x.get::<String, _>(1),
                "virtual": x.get::<i64, _>(2),
                "qq": x.get::<Option<i64>, _>(3).map(binding::mask),
                "method": x.get::<String, _>(4),
                "verified": x.get::<bool, _>(5),
                "pending": x.get::<Option<i64>, _>(6).map(binding::mask),
                "expires": x.get::<Option<i64>, _>(7),
            }));
        }
        let mut pending_rows = vec![];
        for x in q("select v.uid, p.app, p.vid, v.qq, v.op, v.expires, v.tries, v.ready from pending v join people p on p.id=v.uid where p.merged is null and v.expires>unixepoch() order by v.expires asc limit 100").fetch_all(&s.db).await? {
            pending_rows.push(json!({
                "id": x.get::<i64, _>(0),
                "app": x.get::<String, _>(1),
                "virtual": x.get::<i64, _>(2),
                "qq": x.get::<Option<i64>, _>(3).map(binding::mask),
                "op": x.get::<String, _>(4),
                "expires": x.get::<i64, _>(5),
                "tries": x.get::<i64, _>(6),
                "ready": x.get::<i64, _>(7) != 0,
            }));
        }
        let mut activity = vec![];
        for x in q("select (t / 60) as m, sum(case when dir='in' then 1 else 0 end), sum(case when dir='out' then 1 else 0 end) from messages where t >= unixepoch() - 3600 group by m order by m asc").fetch_all(&s.db).await? {
            activity.push(json!({
                "minute": x.get::<i64, _>(0),
                "in": x.get::<i64, _>(1),
                "out": x.get::<i64, _>(2),
            }));
        }
        let disk_cfg = self.editor.read_config().await.ok();
        let bots_configured = disk_cfg
            .as_ref()
            .map(|c| c.bots.len())
            .unwrap_or(live_bots.len());
        let db_size_bytes = tokio::fs::metadata(&cfg.database.path)
            .await
            .ok()
            .map(|m| m.len());
        let config_file_name = Path::new(&self.config_file)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("config.toml")
            .to_string();
        let restart_pending = self.editor.is_restart_pending();
        let mut data = json!({
            "Bots": bots,
            "Backends": backends,
            "Identities": users,
            "Pending": pending_rows,
            "Activity": activity,
            "Settings": [{
                "version": env!("CARGO_PKG_VERSION"),
                "mode": cfg.identity.mode,
                "verification": cfg.identity.verification,
                "record_content": cfg.message.record_content,
                "ttl": cfg.message.message_cache_ttl_seconds,
            }],
            "Service": {
                "version": env!("CARGO_PKG_VERSION"),
                "os": std::env::consts::OS,
                "arch": std::env::consts::ARCH,
                "identity_mode": cfg.identity.mode,
                "verification": cfg.identity.verification,
                "record_content": cfg.message.record_content,
                "message_cache_ttl_seconds": cfg.message.message_cache_ttl_seconds,
                "smtp_enabled": cfg.smtp.enabled,
                "webui_listen": cfg.webui.listen,
                "log_level": cfg.server.log_level,
                "log_json": cfg.server.json,
                "restart_pending": restart_pending,
                "config_file_name": config_file_name,
                "db_size_bytes": db_size_bytes,
            },
            "risk": cfg.identity.verification == "none",
        });
        for (name, sql) in [
            (
                "Overview",
                "select json_object('bound',count(qq),'virtual',count(*)-count(qq),'total',count(*),'messages_min',(select count(*) from messages where t>unixepoch()-60),'messages_in_total',(select count(*) from messages where dir='in'),'messages_out_total',(select count(*) from messages where dir='out'),'messages_deleted_total',(select count(*) from messages where deleted!=0),'groups_total',(select count(*) from rooms),'pending_count',(select count(*) from pending where expires>unixepoch())) from people where merged is null",
            ),
            (
                "Messages",
                "select json_object('id',id,'app',app,'group_id',gid,'direction',dir,'seq',seq,'deleted',deleted,'time',t,'official','…'||substr(mid,-4)) from messages order by id desc limit 200",
            ),
            (
                "Verification",
                "select json_object('pending',count(*),'hourly_sends',(select count(*) from sends where t>unixepoch()-3600)) from pending where expires>unixepoch()",
            ),
            (
                "Groups",
                "select json_object('app',app,'group_id',gid,'seen',seen) from rooms order by seen desc limit 500",
            ),
            (
                "Logs",
                "select json_object('time',ts,'action',action,'id',uid) from audit order by id desc limit 300",
            ),
        ] {
            let rows = scalar::<_, String>(sql).fetch_all(&s.db).await?;
            data[name] = Value::Array(
                rows.into_iter()
                    .map(|x| serde_json::from_str(&x))
                    .collect::<serde_json::Result<_>>()?,
            )
        }
        data["Overview"][0]["uptime_s"] = json!(self.start.elapsed().as_secs());
        data["Overview"][0]["db_size_bytes"] = json!(db_size_bytes);
        data["Overview"][0]["total_requests"] = json!(total_requests);
        data["Overview"][0]["total_errors"] = json!(total_errors);
        data["Overview"][0]["avg_latency_ms"] = json!(total_millis / total_requests.max(1));
        data["Overview"][0]["bots_online"] = json!(bots_online);
        data["Overview"][0]["bots_enabled"] = json!(live_bots.len());
        data["Overview"][0]["bots_configured"] = json!(bots_configured);
        data["Overview"][0]["backends_connected"] = json!(backends_connected);
        data["Overview"][0]["backends_enabled"] = json!(backends.len());
        data["Overview"][0]["restart_pending"] = json!(restart_pending);

        data["Verification"][0]["smtp"] = json!(cfg.smtp.enabled);
        data["Verification"][0]["smtp_host"] = json!(cfg.smtp.host);
        data["Verification"][0]["smtp_port"] = json!(cfg.smtp.port);
        data["Verification"][0]["smtp_username_configured"] = json!(!cfg.smtp.username.is_empty());
        data["Verification"][0]["smtp_from_configured"] = json!(!cfg.smtp.from.is_empty());
        data["Verification"][0]["smtp_password_configured"] =
            json!(!cfg.smtp.password.is_empty() || !cfg.smtp.password_env.is_empty());
        data["Verification"][0]["global_limit"] = json!(cfg.verification.global_per_hour);
        data["Verification"][0]["verification_mode"] = json!(cfg.identity.verification);
        data["Verification"][0]["identity_mode"] = json!(cfg.identity.mode);
        data["Verification"][0]["code_length"] = json!(cfg.verification.code_length);
        data["Verification"][0]["expire_seconds"] = json!(cfg.verification.expire_seconds);
        data["Verification"][0]["resend_interval_seconds"] =
            json!(cfg.verification.resend_interval_seconds);
        data["Verification"][0]["max_attempts"] = json!(cfg.verification.max_attempts);
        data["Verification"][0]["max_per_user_per_hour"] =
            json!(cfg.verification.max_per_user_per_hour);
        data["Verification"][0]["max_per_email_per_hour"] =
            json!(cfg.verification.max_per_email_per_hour);
        Ok(data)
    }
}

/// 按 UTF-8 字符边界将消息正文预览截断至 240 字节。
fn preview_body(raw: &str) -> String {
    const MAX: usize = 240;
    if raw.len() <= MAX {
        return raw.to_string();
    }
    let mut end = MAX;
    while !raw.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &raw[..end])
}

/// 在数据库同目录生成带 Unix 秒级时间戳的私有快照备份。
async fn backup_now(s: &Store) -> Result<()> {
    cli::backup(
        &s.db,
        &format!("{}.{}.backup", s.cfg().database.path, now()),
    )
    .await
}
