//! OneBot v11 动作执行与出站回复额度预留模块。
//!
//! 负责将后端发起的 OneBot 动作转换为 QQ 官方 API 调用或数据库查询。
//! INVARIANT: 涉及网络发信的动作先在数据库原子预留 `msg_seq` 回复序号；请求结果未知时不回滚序号，也不自动重发。
use super::*;
use bridge::{path, safe};
use reqwest::Method;

/// 将 OneBot 布尔参数兼容解析为 `bool`（支持 `true`/`"true"`/`1`/`"1"`）。
fn flag(v: &Value) -> bool {
    v == true || v == "true" || v == 1 || v == "1"
}
impl Bridge {
    /// 执行单条 OneBot 动作并返回标准响应体（含 `status`、`retcode`、`data`、`echo`）。
    ///
    /// 失败时记录包含 `action`、`stage`、`reason` 和 `retcode` 的告警日志，不输出消息正文与凭据。
    pub async fn action(&self, r: &Route, v: &Value) -> Value {
        let echo = &v["echo"];
        let mut stage = "init";
        let mut reason = "";
        match self.dispatch(r, v, &mut stage, &mut reason).await {
            Ok(data) => json!({"status":"ok","retcode":0,"data":data,"echo":echo}),
            Err(e) => {
                r.errors.fetch_add(1, Relaxed);
                let f = fault(&e);
                let action_name = v["action"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .unwrap_or("<missing>");
                tracing::warn!(
                    bot = %self.bot.id,
                    backend = %r.c.id,
                    action = action_name,
                    stage,
                    reason,
                    retcode = f.code(),
                    error = %f,
                    "动作失败"
                );
                json!({"status":"failed","retcode":f.code(),"data":null,"message":f.to_string(),"wording":f.to_string(),"echo":echo})
            }
        }
    }
    /// 根据内部虚拟群 ID 查询对应的官方 `group_openid`。
    async fn group_ext(&self, g: i64) -> Result<String> {
        scalar("select ext from rooms where app=? and gid=?")
            .bind(&self.bot.app_id)
            .bind(g)
            .fetch_optional(&self.s.db)
            .await?
            .ok_or_else(|| Fault::Missing.into())
    }
    /// 按动作名分派执行具体逻辑，并持续更新 `stage` 与 `reason` 供失败日志定位。
    async fn dispatch(
        &self,
        r: &Route,
        v: &Value,
        stage: &mut &'static str,
        reason: &mut &'static str,
    ) -> Result<Value> {
        let a = &r.c;
        *stage = "permission";
        ensure!(a.allow_actions, Fault::Denied);
        *stage = "missing_action";
        let action = string(&v["action"])?;
        let p = &v["params"];
        let app = &self.bot.app_id;
        let user = || int(&p["user_id"]);
        let group = || int(&p["group_id"]);
        match action {
            "get_login_info" => Ok(json!({"user_id":self.bot.self_id,"nickname":self.bot.id})),
            "get_version_info" => Ok(
                json!({"app_name":"Kasane","app_version":env!("CARGO_PKG_VERSION"),"protocol_version":"v11"}),
            ),
            "get_status" => Ok(self.status()),
            "can_send_image" | "can_send_record" => Ok(json!({"yes":a.allow_send})),
            "send_msg" | "send_private_msg" | "send_group_msg" => {
                *stage = "permission";
                ensure!(a.allow_send, Fault::Denied);
                let g = if action == "send_group_msg"
                    || action == "send_msg"
                        && (p["message_type"] == "group"
                            || p["message_type"].is_null() && !p["group_id"].is_null())
                {
                    *stage = "group_id";
                    group()?
                } else {
                    0
                };
                self.send(r, g, p, stage, reason).await
            }
            "get_msg" | "delete_msg" => {
                *stage = "message_id";
                let id = int(&p["message_id"])?;
                *stage = "lookup_msg";
                let row=q("select m.* from messages m join deliveries d on m.id=d.mid where m.app=? and m.id=? and d.backend=? and deleted=0").bind(app).bind(id).bind(&a.id).fetch_optional(&self.s.db).await?.ok_or(Fault::Missing)?;
                let g = row.get("gid");
                let room: &str = row.get("room");
                let out = row.get::<String, _>("dir") == "out";
                if action == "delete_msg" {
                    *stage = "permission";
                    ensure!(a.allow_manage && out, Fault::Denied);
                    *stage = "qq_api";
                    self.api
                        .call(
                            Method::DELETE,
                            &format!("{}/messages/{}", path(g, room)?, safe(row.get("mid"))?),
                            Value::Null,
                        )
                        .await?;
                    q("update messages set deleted=1 where id=?")
                        .bind(id)
                        .execute(&self.s.db)
                        .await?;
                    return Ok(Value::Null);
                }
                let n = if out {
                    self.bot.self_id
                } else {
                    self.visible(&self.s.user(row.get("uid")).await?, g, r)
                };
                *stage = "message_body";
                let body = row
                    .get::<Option<String>, _>("body")
                    .ok_or(Fault::NoContent)?;
                let (msg, raw) = self.render(serde_json::from_str(&body)?, g, r).await?;
                Ok(
                    json!({"message_id":id,"real_id":id,"time":row.get::<i64,_>("t"),"message_type":if g==0{"private"}else{"group"},"group_id":g,"sender":{"user_id":n},"user_id":n,"message":msg,"raw_message":raw}),
                )
            }
            "get_group_list" | "get_group_info" => {
                *stage = "group_id";
                let want = if action == "get_group_info" {
                    Some(group()?)
                } else {
                    None
                };
                *stage = "lookup_group";
                let mut list = vec![];
                for row in q("select gid,ext from rooms where app=?")
                    .bind(app)
                    .fetch_all(&self.s.db)
                    .await?
                {
                    let g = row.get("gid");
                    if !r.group_allowed(g) || want.is_some_and(|n| n != g) {
                        continue;
                    }
                    if want.is_some() && flag(&p["no_cache"]) {
                        *stage = "qq_api";
                        let info = self
                            .api
                            .call(
                                Method::GET,
                                &format!("{}/info", path(g, row.get("ext"))?),
                                Value::Null,
                            )
                            .await?;
                        return Ok(
                            json!({"group_id":g,"group_name":info["group_name"],"member_count":info["group_member_num"]}),
                        );
                    }
                    list.push(json!({"group_id":g,"group_name":""}))
                }
                if want.is_some() {
                    Ok(list.pop().ok_or(Fault::Missing)?)
                } else {
                    Ok(json!(list))
                }
            }
            "get_friend_list"
            | "get_stranger_info"
            | "get_group_member_info"
            | "get_group_member_list" => {
                *stage = "group_id";
                let g = if action.contains("group") {
                    group()?
                } else {
                    0
                };
                *stage = "lookup_group";
                let space = if g == 0 {
                    String::new()
                } else {
                    self.group_ext(g).await?
                };
                *stage = "user_id";
                let want = if action.ends_with("info") {
                    Some(user()?)
                } else {
                    None
                };
                *stage = "lookup_user";
                let mut list = vec![];
                for row in q("select p.*,f.name,f.role,e.seen from people p join external e on p.id=e.uid left join profiles f on e.room=f.room and f.uid=e.uid where p.app=? and e.room=?").bind(app).bind(&space).fetch_all(&self.s.db).await?{
let u=<storage::User as sqlx::FromRow<_>>::from_row(&row)?;let n=self.visible(&u,g,r);
if !r.allowed(g,n)||want.is_some_and(|x|x!=n){continue}
let mut item=json!({"user_id":n,"nickname":row.get::<Option<String>,_>("name").unwrap_or_default(),"remark":"","sex":"unknown","age":0});
if g!=0{item["group_id"]=json!(g);item["card"]=json!("");item["role"]=json!(row.get::<Option<String>,_>("role").as_deref().unwrap_or("member"));item["last_sent_time"]=json!(row.get::<i64,_>("seen"))}
list.push(item)}
                if want.is_some() {
                    Ok(list.pop().ok_or(Fault::Missing)?)
                } else {
                    Ok(json!(list))
                }
            }
            "set_group_kick" | "set_group_ban" => {
                *stage = "group_id";
                let g = group()?;
                *stage = "user_id";
                let n = user()?;
                *stage = "permission";
                ensure!(a.allow_manage && r.allowed(g, n), Fault::Denied);
                *stage = "lookup_group";
                let room = self.group_ext(g).await?;
                *stage = "lookup_user";
                let (ext, _) = self
                    .s
                    .reverse(app, &room, n, &self.mode(g), self.strict(r))
                    .await?;
                let base = path(g, &room)?;
                if action == "set_group_kick" {
                    *stage = "unsupported_option";
                    ensure!(!flag(&p["reject_add_request"]), Fault::Unsupported);
                    *stage = "qq_api";
                    let result = self
                        .api
                        .call(
                            Method::POST,
                            &format!("{base}/batch_remove_members"),
                            json!({"member_openids":[ext]}),
                        )
                        .await?;
                    ensure!(
                        result["remove_members_result"] == "success",
                        Fault::Upstream(0)
                    )
                } else {
                    *stage = "duration";
                    let secs = if p["duration"].is_null() {
                        1800
                    } else if p["duration"] == 0 || p["duration"] == "0" {
                        0
                    } else {
                        int(&p["duration"])?
                    };
                    ensure!(secs <= 2592000, Fault::Invalid);
                    let expires =
                        (chrono::Utc::now() + chrono::Duration::seconds(secs)).to_rfc3339();
                    *stage = "qq_api";
                    self.api.call(Method::POST,&format!("{base}/restrict_chat_setting"),json!({"members":[{"member_openid":ext,"op":if secs==0{"del"}else{"add"},"mute_expire_at":if secs==0{""}else{&expires}}]})).await?;
                }
                Ok(Value::Null)
            }
            _ => {
                *stage = "unsupported_action";
                bail!(Fault::Unsupported)
            }
        }
    }
    /// 解析 OneBot 消息段、按需上传媒体、原子预留被动回复序号并调用 QQ 发送接口。
    async fn send(
        &self,
        r: &Route,
        g: i64,
        p: &Value,
        stage: &mut &'static str,
        reason: &mut &'static str,
    ) -> Result<Value> {
        let a = &r.c;
        let app = &self.bot.app_id;
        *stage = "permission";
        ensure!(r.group_allowed(g), Fault::Denied);
        *stage = "rate_limit";
        let _permit = self.sends.try_acquire().map_err(|_| Fault::Rate)?;
        let mode = self.mode(g);
        let cfg = self.s.cfg();
        let m = &cfg.message;
        let room = if g == 0 {
            *stage = "user_id";
            let n = int(&p["user_id"])?;
            *stage = "permission";
            ensure!(r.allowed(0, n), Fault::Denied);
            *stage = "lookup_user";
            self.s.reverse(app, "", n, &mode, self.strict(r)).await?.0
        } else {
            *stage = "lookup_group";
            self.group_ext(g).await?
        };
        let base = path(g, &room)?;
        *stage = "message";
        let mut parts = cq::parse(&p["message"], flag(&p["auto_escape"])).inspect_err(|_| {
            *reason = "bad_cq";
        })?;
        let mut reply = None;
        let mut content = String::new();
        let mut media = None;
        let mut rich = false;
        let mut body = json!({"msg_type":0});
        for seg in &mut parts {
            let d = &seg["data"];
            *stage = "message_segment";
            let typ = string(&seg["type"])?;
            match typ {
                "text" => {
                    *stage = "message_text";
                    content.push_str(d["text"].as_str().ok_or_else(|| {
                        *reason = "bad_text_field";
                        Fault::Invalid
                    })?)
                }
                "at" if g != 0 => {
                    *stage = "message_at";
                    let n = int(&d["qq"])?;
                    let (ext, u) = self.s.reverse(app, &room, n, &mode, self.strict(r)).await?;
                    content += &format!("<qqbot-at-user id=\"{}\" />", safe(&ext)?);
                    rich = true;
                    seg["data"] = json!({"uid":u.id})
                }
                "reply" => {
                    *stage = "message_reply";
                    if reply.is_some() {
                        *reason = "duplicate_reply";
                        bail!(Fault::Invalid);
                    }
                    reply = Some(int(&d["id"])?)
                }
                "image" | "video" | "record" | "file" => {
                    *stage = "media";
                    if media.is_some() {
                        *reason = "multiple_media";
                        bail!(Fault::Unsupported);
                    }
                    let file = d["url"].as_str().or(d["file"].as_str()).ok_or_else(|| {
                        *reason = "missing_media_source";
                        Fault::Invalid
                    })?;
                    media = Some((
                        file.to_owned(),
                        match typ {
                            "image" => 1,
                            "video" => 2,
                            "record" => 3,
                            _ => 4,
                        },
                    ))
                }
                "qq.markdown" => {
                    *stage = "message_markdown";
                    if !d.is_object() {
                        *reason = "bad_markdown";
                        bail!(Fault::Invalid);
                    }
                    body["markdown"] = d.clone();
                    rich = true
                }
                "qq.keyboard" => body["keyboard"] = d.clone(),
                _ => match m.unsupported.as_str() {
                    "ignore" => {}
                    "fallback_text" => content += &format!("[{typ}]"),
                    _ => {
                        *stage = "unsupported_segment";
                        bail!(Fault::Unsupported)
                    }
                },
            }
        }
        if rich {
            *stage = "media";
            if media.is_some() {
                *reason = "rich_with_media";
                bail!(Fault::Unsupported);
            }
            body["msg_type"] = json!(2);
            if body["markdown"].is_null() {
                body["markdown"] = json!({"content":content})
            } else {
                *stage = "message_markdown";
                if !content.is_empty() {
                    *reason = "markdown_with_text";
                    bail!(Fault::Invalid);
                }
            }
        } else if let Some((file, kind)) = media {
            *stage = "media";
            body["msg_type"] = json!(7);
            body["media"] = json!({"file_info":self.upload(&base,&file,kind,reason).await?});
            if !content.is_empty() {
                body["content"] = json!(content)
            }
        } else {
            *stage = "message_empty";
            if content.trim().is_empty() {
                *reason = "empty_message";
                bail!(Fault::Invalid);
            }
            body["content"] = json!(content)
        }
        // 仅选择当前后端可见的最后一条消息，额度耗尽时不跳到更早的用户。
        *stage = "reply_context";
        let row=q("update messages set seq=seq+1 where id=(select m.id from messages m join deliveries d on d.mid=m.id where m.app=? and m.gid=? and m.room=? and m.dir='in' and d.backend=? and (? is null or m.id=?) order by m.id desc limit 1) and deleted=0 and t>unixepoch()-? and seq<? returning mid,seq").bind(app).bind(g).bind(&room).bind(&a.id).bind(reply).bind(reply).bind(m.context_ttl_seconds.min(3600)).bind(m.max_replies.min(if g==0{4}else{5})).fetch_optional(&self.s.db).await?.ok_or(Fault::Expired)?;
        body["msg_id"] = json!(row.get::<String, _>("mid"));
        body["msg_seq"] = json!(row.get::<i64, _>("seq"));
        *stage = "qq_api";
        let sent = self
            .api
            .call(Method::POST, &format!("{base}/messages"), body)
            .await?;
        let mid = string(&sent["id"]).map_err(|_| Fault::Upstream(0))?;
        *stage = "db_write";
        let mut tx = self.s.tx().await?;
        let id = q("insert into messages(app,room,gid,mid,dir,body) values(?,?,?,?,'out',?)")
            .bind(app)
            .bind(room)
            .bind(g)
            .bind(mid)
            .bind(m.record_content.then(|| json!(parts).to_string()))
            .execute(&mut *tx)
            .await?
            .last_insert_rowid();
        q("insert into deliveries values(?,?)")
            .bind(id)
            .bind(&a.id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(json!({"message_id":id}))
    }
}
