//! Bot 事件桥接与会话隔离模块。
//!
//! 负责维护单个 Bot 的运行时状态、后端路由快照、官方资料与头像缓存，
//! 将 QQ 入站消息/通知事件按场景与策略转换为 OneBot v11 事件并广播至各后端。
//! 绑定提示、命令回复等内部消息不写入可回复消息上下文。
use super::*;
use storage::User;
use tokio::sync::broadcast;

/// 单个启用的 OneBot 后端路由及其运行时计数与事件广播总线。
pub struct Route {
    pub c: Backend,
    /// 广播容量 128；每个后端连接独立维护订阅游标。
    pub bus: broadcast::Sender<Arc<Value>>,
    /// 当前活跃的 WebSocket 客户端连接数。
    pub clients: AtomicI64,
    pub errors: AtomicI64,
    /// 触发该后端主动断开重连的通知信号。
    pub reconnect: tokio::sync::Notify,
}
impl Route {
    /// 为后端配置创建带独立广播通道的路由实例。
    pub fn new(c: Backend) -> Self {
        Self {
            c,
            bus: broadcast::channel(128).0,
            clients: 0.into(),
            errors: 0.into(),
            reconnect: Default::default(),
        }
    }

    /// 判断群与用户标识是否同时通过当前后端的群/用户过滤规则。
    pub fn allowed(&self, g: i64, u: i64) -> bool {
        let a = &self.c;
        self.group_allowed(g) && (a.users.is_empty() || a.users.contains(&u))
    }

    /// 判断虚拟群 ID 是否允许通过；`g == 0` 表示私聊，始终放行。
    pub fn group_allowed(&self, g: i64) -> bool {
        let a = &self.c;
        g == 0 || ((a.groups.is_empty() || a.groups.contains(&g)) && !a.deny_groups.contains(&g))
    }

    /// 判断当前后端是否订阅了指定的 OneBot `post_type` 事件类别。
    pub fn accepts(&self, t: &str) -> bool {
        self.c.events.is_empty() || self.c.events.iter().any(|x| x == t)
    }
}

/// 从 QQ `/users/@me` 拉取并缓存在内存中的 Bot 资料与头像数据。
#[derive(Clone, Default)]
pub struct BotProfile {
    pub id: String,
    pub username: String,
    pub avatar_url: String,
    pub avatar_mime: String,
    pub avatar_bytes: Vec<u8>,
    /// 头像内容的 `blake3` 前 12 位十六进制摘要，用于前端缓存失效版本参数。
    pub avatar_rev: String,
    /// 最近一次拉取资料的 Unix 秒级时间戳。
    pub fetched_at: i64,
}

/// 单个 QQ Bot 实例的协议转换桥接器。
///
/// 通过 `Arc<Bridge>` 在入站队列、后端传输、WebUI 管理接口与动作执行器间共享。
pub struct Bridge {
    pub s: Store,
    pub bot: Bot,
    pub api: Arc<qq::Api>,
    /// 限制同一 Bot 并发出站发送消息动作数量（上限 8）。
    pub sends: tokio::sync::Semaphore,
    routes: std::sync::RwLock<Vec<Arc<Route>>>,
    pub online: AtomicBool,
    pub events: AtomicI64,
    /// 触发 QQ WebSocket 网关重连的通知信号。
    pub reconnect: tokio::sync::Notify,
    /// 可热更新的绑定提示配置通道。
    pub prompt: tokio::sync::watch::Sender<Prompt>,
    /// 可热更新的 `(Bot 默认模式, 群级覆写模式)` 策略通道。
    pub policy:
        tokio::sync::watch::Sender<(Option<String>, std::collections::HashMap<String, String>)>,
    pub profile: tokio::sync::RwLock<Option<BotProfile>>,
}

/// 校验 QQ 开放平台标识（`openid`、`group_openid`、`msg_id` 等），防止路径穿越或注入字符。
pub fn safe(s: &str) -> Result<&str> {
    ensure!(
        !s.is_empty()
            && s.len() < 512
            && s.bytes()
                .all(|x| x.is_ascii_alphanumeric() || b"_-=".contains(&x)),
        Fault::Invalid
    );
    Ok(s)
}

/// 构造 QQ 官方 API 的消息/文件资源路径前缀（`/v2/users/{id}` 或 `/v2/groups/{id}`）。
pub fn path(g: i64, room: &str) -> Result<String> {
    Ok(format!(
        "/v2/{}/{}",
        if g == 0 { "users" } else { "groups" },
        safe(room)?
    ))
}
impl Bridge {
    /// 创建 Bot 桥接器并初始化启用状态的路由列表、提示与策略热更新通道。
    pub fn new(s: Store, bot: Bot, api: qq::Api) -> Self {
        let routes = bot
            .backends
            .iter()
            .filter(|a| a.enabled)
            .cloned()
            .map(|a| Arc::new(Route::new(a)))
            .collect();
        let cfg = s.cfg();
        let prompt = tokio::sync::watch::channel(cfg.identity.prompt.clone()).0;
        let policy = tokio::sync::watch::channel((bot.mode.clone(), bot.group_modes.clone())).0;
        Self {
            s,
            bot,
            api: Arc::new(api),
            routes: std::sync::RwLock::new(routes),
            online: false.into(),
            events: 0.into(),
            reconnect: Default::default(),
            prompt,
            policy,
            profile: tokio::sync::RwLock::new(None),
            sends: tokio::sync::Semaphore::new(8),
        }
    }
    /// 拉取 QQ 官方 `/users/@me` 资料，并在头像 URL 变化或尚未缓存时重新下载头像二进制。
    pub async fn refresh_profile(&self) -> Result<()> {
        let v = self
            .api
            .call(reqwest::Method::GET, "/users/@me", Value::Null)
            .await?;
        let id = v["id"].as_str().unwrap_or("").to_string();
        let username = v["username"].as_str().unwrap_or("").to_string();
        let avatar_url = v["avatar"].as_str().unwrap_or("").trim().to_string();

        let prev = self.profile.read().await.clone();
        let mut next = prev.unwrap_or_default();
        next.id = id;
        next.username = username;
        next.fetched_at = now();

        if !avatar_url.is_empty() && (next.avatar_bytes.is_empty() || next.avatar_url != avatar_url)
        {
            match media::fetch_avatar(&avatar_url).await {
                Ok((mime, bytes)) => {
                    next.avatar_rev = blake3::hash(&bytes).to_hex()[..12].to_string();
                    next.avatar_url = avatar_url;
                    next.avatar_mime = mime;
                    next.avatar_bytes = bytes;
                }
                Err(e) => {
                    let parsed = reqwest::Url::parse(&avatar_url).ok();
                    let scheme = parsed.as_ref().map(|u| u.scheme()).unwrap_or("invalid");
                    let host = parsed.as_ref().and_then(|u| u.host_str()).unwrap_or("—");
                    tracing::warn!(bot = %self.bot.id, scheme, host, error = %fault(&e), "Bot 头像拉取失败");
                }
            }
        }
        *self.profile.write().await = Some(next);
        Ok(())
    }
    /// 返回当前启用后端路由的快照列表。
    pub fn route_list(&self) -> Vec<Arc<Route>> {
        self.routes
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// 原子替换当前 Bot 持有的后端路由列表。
    pub fn set_routes(&self, routes: Vec<Arc<Route>>) {
        *self.routes.write().unwrap_or_else(|e| e.into_inner()) = routes;
    }

    /// 按“群级覆写 > Bot 级覆写 > 全局默认”优先级计算指定群的身份绑定模式。
    pub fn mode(&self, g: i64) -> String {
        let policy = self.policy.borrow();
        policy
            .1
            .get(&g.to_string())
            .or(policy.0.as_ref())
            .cloned()
            .unwrap_or_else(|| self.s.cfg().identity.mode.clone())
    }

    /// 计算用户对指定后端路由和群场景可见的 OneBot `user_id`（真实 QQ 或虚拟 ID）。
    pub fn visible(&self, u: &User, g: i64, r: &Route) -> i64 {
        u.visible(&self.mode(g), self.strict(r))
    }

    /// 判断是否必须已完成验证才可暴露真实 QQ 号。
    pub fn strict(&self, r: &Route) -> bool {
        r.c.verified_only || self.s.cfg().identity.verification != "none"
    }

    /// 返回 OneBot `get_status` 及心跳事件使用的在线状态对象。
    pub fn status(&self) -> Value {
        let good = self.online.load(Relaxed) && self.api.expires.load(Relaxed) > now();
        json!({"online":good,"good":good})
    }

    /// 以被动回复方式发送 Kasane 内部提示消息，不写入可回复消息表。
    async fn internal(&self, g: i64, room: &str, mid: &str, text: &str) -> Result<()> {
        self.api
            .call(
                reqwest::Method::POST,
                &format!("{}/messages", path(g, room)?),
                json!({"msg_id":mid,"msg_seq":1,"msg_type":0,"content":text}),
            )
            .await?;
        Ok(())
    }
    /// 处理单条 QQ 官方网关/回调事件：去重、身份解析、拦截内部绑定命令并向后端扇出 OneBot 事件。
    pub async fn ingest(&self, v: Value) -> Result<()> {
        let app = &self.bot.app_id;
        let d = &v["d"];
        let t = string(&v["t"])?;
        if matches!(
            t,
            "GROUP_ADD_ROBOT"
                | "GROUP_DEL_ROBOT"
                | "GROUP_MEMBER_ADD"
                | "GROUP_MEMBER_REMOVE"
                | "GROUP_MEMBER_ROLE_CHANGE"
        ) {
            return self.notice(&v, t).await;
        }
        let group = match t {
            "GROUP_AT_MESSAGE_CREATE" | "GROUP_MESSAGE_CREATE" => true,
            "C2C_MESSAGE_CREATE" | "FRIEND_ADD" => false,
            _ => return Ok(()),
        };
        let space = if group {
            safe(string(&d["group_openid"])?)?
        } else {
            ""
        };
        let ext = safe(if t == "FRIEND_ADD" {
            string(&d["openid"])?
        } else {
            string(
                &d["author"][if group {
                    "member_openid"
                } else {
                    "user_openid"
                }],
            )?
        })?;
        let room = if group { space } else { ext };
        let mid = if t == "FRIEND_ADD" {
            string(&v["id"])?
        } else {
            string(&d["id"])?
        };
        if q("insert or ignore into dedup(app,k) values(?,?)")
            .bind(app)
            .bind(json!([group, room, mid]).to_string())
            .execute(&self.s.db)
            .await?
            .rows_affected()
            == 0
        {
            return Ok(());
        }
        self.events.fetch_add(1, Relaxed);
        let g = if group {
            self.s.group(app, space).await?
        } else {
            0
        };
        let u = self.s.resolve(app, space, ext).await?;
        let mode = self.mode(g);
        let cfg = self.s.cfg();
        let required = mode == "required"
            && !cfg.identity.whitelist.contains(&u.vid)
            && (u.qq.is_none() || (!u.verified && cfg.identity.verification != "none"));
        if t == "FRIEND_ADD" {
            for r in self.route_list() {
                let n = self.visible(&u, g, &r);
                if !required && r.accepts("notice") && r.allowed(g, n) {
                    let _=r.bus.send(Arc::new(json!({"time":now(),"self_id":self.bot.self_id,"post_type":"notice","notice_type":"friend_add","user_id":n})));
                }
            }
            return Ok(());
        }
        let raw = d["content"].as_str().unwrap_or("");
        let mentions = d["mentions"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let me = mentions
            .iter()
            .find(|m| m["is_you"] == true)
            .and_then(|m| m["member_openid"].as_str());
        let cmd = me
            .and_then(|id| raw.trim_start().strip_prefix(&format!("<@{id}>")))
            .unwrap_or(raw)
            .trim();
        let reply = match self.s.command(app, &u, cmd, group, &mode).await {
            Ok(x) => x,
            Err(e) => Some(cfg.identity.messages.fault_message(fault(&e))),
        };
        if let Some(text) = reply {
            return self.internal(g, room, mid, &text).await;
        }
        if required {
            let p = self.prompt.borrow().clone();
            if p.enabled
                && q("update people set prompt=unixepoch() where id=? and prompt<=unixepoch()-?")
                    .bind(u.id)
                    .bind(p.cooldown_seconds)
                    .execute(&self.s.db)
                    .await?
                    .rows_affected()
                    == 1
            {
                self.internal(g, room, mid, &p.message).await?
            }
            return Ok(());
        }
        let name = d["author"]["username"].as_str().unwrap_or("");
        let role = match d["author"]["member_role"].as_str() {
            Some("owner") => "owner",
            Some("admin") => "admin",
            _ => "member",
        };
        q("insert or replace into profiles values(?,?,?,?)")
            .bind(u.id)
            .bind(space)
            .bind(name)
            .bind(role)
            .execute(&self.s.db)
            .await?;
        let m = &cfg.message;
        let mut parts = vec![];
        if t == "GROUP_AT_MESSAGE_CREATE" && m.mention != "strip" {
            parts.push(json!({"type":"at","data":{"qq":self.bot.self_id.to_string()}}))
        }
        let mut rest = if m.mention == "strip" && me.is_some() {
            cmd
        } else {
            raw
        };
        while group && rest.contains("<@") && parts.len() < 256 {
            let Some((before, end)) = rest.split_once("<@") else {
                break;
            };
            let Some((target, after)) = end.split_once('>') else {
                break;
            };
            if !before.is_empty() {
                parts.push(cq::text(before))
            }
            if Some(target) == me {
                parts.push(json!({"type":"at","data":{"qq":self.bot.self_id.to_string()}}))
            } else if mentions.iter().any(|x| x["member_openid"] == target) {
                let user = self.s.resolve(app, space, safe(target)?).await?;
                parts.push(json!({"type":"at","data":{"uid":user.id}}))
            } else {
                parts.push(cq::text("[提及]"))
            }
            rest = after
        }
        if !rest.is_empty() {
            parts.push(cq::text(rest))
        }
        if let Some(files) = d["attachments"].as_array() {
            for f in files {
                let Some(url) = f["url"].as_str() else {
                    continue;
                };
                let url = if url.starts_with("//") {
                    format!("https:{url}")
                } else {
                    url.to_string()
                };
                let kind = match f["content_type"].as_str().unwrap_or("").split('/').next() {
                    Some("image") => "image",
                    Some("audio") => "record",
                    Some("video") => "video",
                    _ => "file",
                };
                parts.push(json!({"type":kind,"data":{"file":url,"url":url}}))
            }
        }
        if parts.is_empty() {
            return Ok(());
        }
        let time = d["timestamp"]
            .as_str()
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
            .map(|t| t.timestamp())
            .unwrap_or_else(now)
            .min(now());
        let id=q("insert into messages(app,room,gid,mid,event,uid,dir,body,t) values(?,?,?,?,?,?,'in',?,?)").bind(app).bind(room).bind(g).bind(mid).bind(v["id"].as_str()).bind(u.id).bind(m.record_content.then(||json!(parts).to_string())).bind(time).execute(&self.s.db).await?.last_insert_rowid();
        for r in self.route_list() {
            let n = self.visible(&u, g, &r);
            if !r.allowed(g, n) || !r.accepts("message") {
                continue;
            }
            let (msg, raw) = self.render(parts.clone(), g, &r).await?;
            let mut event = json!({"post_type":"message","time":time,"self_id":self.bot.self_id,"message_type":if group{"group"}else{"private"},"sub_type":if group{"normal"}else{"friend"},"message_id":id,"user_id":n,"message":msg,"raw_message":raw,"font":0,"sender":{"user_id":n,"nickname":name}});
            if group {
                event["group_id"] = json!(g);
                event["sender"]["role"] = json!(role);
                event["sender"]["card"] = json!("")
            }
            q("insert into deliveries values(?,?)")
                .bind(id)
                .bind(&r.c.id)
                .execute(&self.s.db)
                .await?;
            let _ = r.bus.send(Arc::new(event));
        }
        Ok(())
    }
    /// 将内部消息段中的 `uid` 占位符按目标后端可见性替换为真实 QQ 或虚拟 ID，并按配置编码为数组或 CQ 字符串。
    pub async fn render(
        &self,
        mut parts: Vec<Value>,
        g: i64,
        r: &Route,
    ) -> Result<(Value, String)> {
        for x in &mut parts {
            if x["type"] == "at"
                && let Some(id) = x["data"]["uid"].as_i64()
            {
                let user = self.s.user(id).await?;
                x["data"] = json!({"qq":self.visible(&user,g,r).to_string()})
            }
        }
        let raw = cq::encode(&parts)?;
        Ok((
            if self.s.cfg().message.format == "string" {
                json!(raw)
            } else {
                json!(parts)
            },
            raw,
        ))
    }
}
impl Bridge {
    /// 官方没有提供操作者或加入方式时，省略未知字段，不推断踢人、审批等原因。
    async fn notice(&self, v: &Value, t: &str) -> Result<()> {
        let d = &v["d"];
        let app = &self.bot.app_id;
        let space = safe(string(&d["group_openid"])?)?;
        let key = v["id"]
            .as_str()
            .map(str::to_string)
            .unwrap_or_else(|| self.s.digest(&v.to_string()));
        if q("insert or ignore into dedup(app,k) values(?,?)")
            .bind(app)
            .bind(key)
            .execute(&self.s.db)
            .await?
            .rows_affected()
            == 0
        {
            return Ok(());
        }
        let g = self.s.group(app, space).await?;
        let user = if t.ends_with("_ROBOT") {
            None
        } else {
            Some(
                self.s
                    .resolve(app, space, safe(string(&d["member_openid"])?)?)
                    .await?,
            )
        };
        let op = if let Some(ext) = d["op_member_openid"].as_str() {
            Some(self.s.resolve(app, space, safe(ext)?).await?)
        } else {
            None
        };
        let kind = match t {
            "GROUP_ADD_ROBOT" | "GROUP_MEMBER_ADD" => "group_increase",
            "GROUP_MEMBER_ROLE_CHANGE" => "group_admin",
            _ => "group_decrease",
        };
        let sub = match t {
            "GROUP_DEL_ROBOT" => Some("kick_me"),
            "GROUP_MEMBER_ROLE_CHANGE" => match (
                d["previous_member_role"].as_str(),
                d["member_role"].as_str(),
            ) {
                (Some("member"), Some("admin")) => Some("set"),
                (Some("admin"), Some("member")) => Some("unset"),
                _ => return Ok(()),
            },
            _ => None,
        };
        for r in self.route_list() {
            let n = user
                .as_ref()
                .map(|u| self.visible(u, g, &r))
                .unwrap_or(self.bot.self_id);
            if !r.accepts("notice")
                || !r.allowed(g, n)
                || self.mode(g) == "required" && user.as_ref().is_some_and(|u| u.qq.is_none())
            {
                continue;
            }
            let mut event = json!({"time":d["timestamp"].as_i64().unwrap_or_else(now),"self_id":self.bot.self_id,"post_type":"notice","notice_type":kind,"group_id":g,"user_id":n});
            if let Some(u) = &op {
                event["operator_id"] = json!(self.visible(u, g, &r))
            }
            if let Some(sub) = sub {
                event["sub_type"] = json!(sub)
            }
            let _ = r.bus.send(Arc::new(event));
        }
        Ok(())
    }
}
