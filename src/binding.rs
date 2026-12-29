//! 真实 QQ 绑定状态机与 SMTP 邮件发送模块。
//!
//! 负责 `/bind`、`/bindcode`、`/unbind`、`/rebind`、`/mybind`、`/bindhelp` 及 `/link` 命令处理。
//! INVARIANT: 外部网络发信与数据库写事务分离；验证码校验、号段排他占用、消费和自动合并均在同一写事务内完成。
use super::*;
use crate::storage::{User, audit};
use lettre::{
    AsyncSmtpTransport, AsyncTransport, Tokio1Executor, message::MultiPart,
    transport::smtp::authentication::Credentials,
};
use rand::Rng;
impl Smtp {
    /// 按当前 SMTP 配置构建异步发信客户端。
    ///
    /// 测试构建中针对 `127.0.0.1` 放行明文直连以便连接本地模拟 SMTP 服务。
    pub fn client(&self) -> Result<AsyncSmtpTransport<Tokio1Executor>> {
        #[cfg(test)]
        if self.host == "127.0.0.1" && self.enabled {
            return Ok(
                AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&self.host)
                    .port(self.port)
                    .timeout(Some(Duration::from_secs(3)))
                    .build(),
            );
        }
        ensure!(self.enabled && !self.username.is_empty(), "SMTP 未配置");
        Ok(AsyncSmtpTransport::<Tokio1Executor>::relay(&self.host)?
            .port(self.port)
            .timeout(Some(Duration::from_secs(12)))
            .credentials(Credentials::new(
                self.username.clone(),
                resolve_secret(&self.password, &self.password_env)?,
            ))
            .build())
    }
    /// 向 `{n}@qq.com` 发送同时包含纯文本与转义 HTML 替代正文的邮件。
    pub async fn send(&self, n: i64, subject: &str, body: &str) -> Result<()> {
        let html = format!(
            "<p>{}</p>",
            body.replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;")
                .replace('"', "&quot;")
                .replace('\n', "<br>")
        );
        let msg = lettre::Message::builder()
            .from(self.from.parse()?)
            .to(format!("{n}@qq.com").parse()?)
            .subject(subject)
            .multipart(MultiPart::alternative_plain_html(body.to_owned(), html))?;
        self.client()?
            .send(msg)
            .await
            .map_err(|_| anyhow!("SMTP 发送失败"))?;
        Ok(())
    }
}
/// 对真实 QQ 号进行中间脱敏（少于 6 位统一返回 `****`）。
pub fn mask(n: i64) -> String {
    let s = n.to_string();
    if s.len() < 6 {
        return "****".into();
    }
    format!("{}****{}", &s[..3], &s[s.len() - 2..])
}
/// 校验并解析 5–11 位数字格式的 QQ 号。
fn qq(s: &str) -> Result<i64> {
    ensure!((5..=11).contains(&s.len()), Fault::Invalid);
    number(s)
}
impl Store {
    /// 在现有写事务内更新用户绑定号码、占号记录并清理过期的待验证与关联状态。
    async fn change(
        &self,
        db: &mut SqliteConnection,
        id: i64,
        n: Option<i64>,
        method: &str,
    ) -> Result<()> {
        let app: String = scalar("select app from people where id=? and merged is null")
            .bind(id)
            .fetch_one(&mut *db)
            .await?;
        if let Some(n) = n {
            qq(&n.to_string())?;
            let cfg = self.cfg();
            ensure!(
                !cfg.bots.iter().any(|b| b.self_id == n)
                    && !cfg.identity.reserved_ids.contains(&n)
                    && (method != "none" || !cfg.identity.protected_qq.contains(&n)),
                Fault::Denied
            );
            let ok=q("insert into claims values(?,?,'real',?) on conflict(app,n) do update set owner=excluded.owner where claims.kind='real' and claims.owner=excluded.owner").bind(&app).bind(n).bind(id).execute(&mut *db).await?.rows_affected();
            ensure!(ok == 1, Fault::Conflict)
        }
        q("update people set qq=?,method=?,verified=?,updated=unixepoch() where id=?")
            .bind(n)
            .bind(method)
            .bind(n.is_some() && method != "none")
            .bind(id)
            .execute(&mut *db)
            .await?;
        for sql in [
            "delete from pending where uid=?",
            "delete from links where uid=?",
        ] {
            q(sql).bind(id).execute(&mut *db).await?;
        }
        audit(db, if n.is_some() { method } else { "unbind" }, id).await
    }
    /// 在独立写事务中绑定或解除绑定真实 QQ 号。
    pub async fn bind(&self, id: i64, n: Option<i64>, method: &str) -> Result<()> {
        let mut t = self.tx().await?;
        self.change(&mut t, id, n, method).await?;
        t.commit().await?;
        Ok(())
    }
    /// 计算绑定 `(app, uid, qq, op, expires, code)` 的键控验证码摘要，防止跨账号或跨操作重放。
    fn otp(&self, app: &str, id: i64, n: i64, op: &str, expires: i64, code: &str) -> String {
        self.digest(&json!(["otp", app, id, n, op, expires, code]).to_string())
    }

    /// 发起绑定/换绑流程：按认证模式直接绑定、写入人工审批队列或发送 QQ 邮箱验证码。
    async fn issue(&self, app: &str, u: &User, n: i64, op: &str) -> Result<String> {
        let cfg = self.cfg();
        let v = &cfg.verification;
        let msg_cfg = &cfg.identity.messages;
        let method = cfg.identity.verification.as_str();
        if method == "none" {
            self.bind(u.id, Some(n), "none").await?;
            return Ok(msg_cfg.bound_unverified.clone());
        }
        if method == "qq_email" && !cfg.smtp.enabled {
            return Ok(msg_cfg.smtp_unconfigured.clone());
        }
        let code: String = (0..v.code_length)
            .map(|_| char::from(b'0' + rand::rng().random_range(0..10)))
            .collect();
        let expires = now()
            + if method == "admin" {
                86400
            } else {
                v.expire_seconds
            };
        let digest = if method == "admin" {
            "admin".into()
        } else {
            self.otp(app, u.id, n, op, expires, &code)
        };
        let mut t = self.tx().await?;
        let r=q("select count(*),count(case when uid=? then 1 end),count(case when qq=? then 1 end),count(case when (uid=? or qq=?) and t>unixepoch()-? then 1 end) from sends where t>unixepoch()-3600").bind(u.id).bind(n).bind(u.id).bind(n).bind(v.resend_interval_seconds).fetch_one(&mut *t).await?;
        ensure!(
            r.get::<i64, _>(0) < v.global_per_hour
                && r.get::<i64, _>(1) < v.max_per_user_per_hour
                && r.get::<i64, _>(2) < v.max_per_email_per_hour
                && r.get::<i64, _>(3) == 0,
            Fault::Rate
        );
        q("insert into sends(uid,qq) values(?,?)")
            .bind(u.id)
            .bind(n)
            .execute(&mut *t)
            .await?;
        q("insert or replace into pending(uid,qq,op,hash,expires) values(?,?,?,?,?)")
            .bind(u.id)
            .bind(n)
            .bind(op)
            .bind(&digest)
            .bind(expires)
            .execute(&mut *t)
            .await?;
        t.commit().await?;
        if method == "admin" {
            return Ok(msg_cfg.admin_submitted.clone());
        }
        let expire_str = v.expire_seconds.to_string();
        let body = IdentityMessages::render(
            &msg_cfg.email_body,
            &[("code", &code), ("expires", &expire_str)],
        );
        let sent = cfg
            .smtp
            .send(n, &msg_cfg.email_subject, &body)
            .await
            .is_ok();
        if !sent {
            return Ok(msg_cfg.email_send_failed.clone());
        }
        ensure!(
            q("update pending set ready=1 where uid=? and hash=?")
                .bind(u.id)
                .bind(digest)
                .execute(&self.db)
                .await?
                .rows_affected()
                == 1,
            Fault::Expired
        );
        let email = format!("{}@qq.com", mask(n));
        Ok(IdentityMessages::render(
            &msg_cfg.code_sent,
            &[
                ("email", &email),
                ("expires", &expire_str),
                ("verify_cmd", &cfg.identity.commands.verify),
            ],
        ))
    }
    /// 校验邮箱验证码；邮箱认证模式下若当前 uid 未绑定且目标 QQ 已被另一已认证 uid 占用，则自动合并。
    /// 返回绑定或合并后的最终虚拟 ID。
    pub async fn verify(&self, app: &str, id: i64, code: &str) -> Result<i64> {
        let mut t = self.tx().await?;
        let r=q("update pending set tries=tries+1 where uid=? and ready=1 and expires>unixepoch() and tries<? returning *").bind(id).bind(self.cfg().verification.max_attempts).fetch_optional(&mut *t).await?.ok_or(Fault::Expired)?;
        let n: i64 = r.get("qq");
        let op: String = r.get("op");
        let test = self.otp(app, id, n, &op, r.get("expires"), code);
        if test != r.get::<String, _>("hash") {
            t.commit().await?;
            bail!(Fault::Invalid)
        }
        let cfg = self.cfg();
        if cfg.identity.verification == "qq_email" {
            let cur_qq: Option<i64> = scalar("select qq from people where id=? and merged is null")
                .bind(id)
                .fetch_one(&mut *t)
                .await?;
            if cur_qq.is_none()
                && let Some(owner_row) = q(
                    "select p.id, p.vid from claims c join people p on p.id=c.owner \
                     where c.app=? and c.n=? and c.kind='real' and p.app=? and p.verified=1 and p.merged is null",
                )
                .bind(app)
                .bind(n)
                .bind(app)
                .fetch_optional(&mut *t)
                .await?
            {
                let owner: i64 = owner_row.get("id");
                let owner_vid: i64 = owner_row.get("vid");
                if owner != id {
                    ensure!(
                        !cfg.bots.iter().any(|b| b.self_id == n)
                            && !cfg.identity.reserved_ids.contains(&n),
                        Fault::Denied
                    );
                    let same_room: i64 = scalar(
                        "select count(*) from external e join external src on src.uid=? \
                         where e.app=src.app and e.kind=src.kind and e.room=src.room and e.uid=?",
                    )
                    .bind(id)
                    .bind(owner)
                    .fetch_one(&mut *t)
                    .await?;
                    ensure!(same_room == 0, Fault::Conflict);
                    ensure!(
                        q("update people set merged=? where id=? and qq is null and merged is null and (select count(*) from external where uid=?)=1")
                            .bind(owner)
                            .bind(id)
                            .bind(id)
                            .execute(&mut *t)
                            .await?
                            .rows_affected()
                            == 1,
                        Fault::Conflict
                    );
                    q("update external set uid=? where uid=?")
                        .bind(owner)
                        .bind(id)
                        .execute(&mut *t)
                        .await?;
                    for sql in [
                        "delete from pending where uid=?",
                        "delete from links where uid=?",
                    ] {
                        q(sql).bind(id).execute(&mut *t).await?;
                    }
                    audit(&mut t, &format!("auto_link:{owner}"), id).await?;
                    t.commit().await?;
                    return Ok(owner_vid);
                }
            }
        }
        self.change(&mut t, id, Some(n), "qq_email").await?;
        let vid: i64 = scalar("select vid from people where id=?")
            .bind(id)
            .fetch_one(&mut *t)
            .await?;
        t.commit().await?;
        Ok(vid)
    }
    /// 管理员批准尚在有效期内的 `admin` 待审绑定请求。
    pub async fn approve(&self, id: i64) -> Result<()> {
        let mut t = self.tx().await?;
        let n =
            scalar("select qq from pending where uid=? and hash='admin' and expires>unixepoch()")
                .bind(id)
                .fetch_optional(&mut *t)
                .await?
                .ok_or(Fault::Expired)?;
        self.change(&mut t, id, Some(n), "admin").await?;
        t.commit().await?;
        Ok(())
    }
    /// 私聊（或开启 allow_group_binding 时的群聊）生成一次性证明，关联时仅允许未关联的单一身份使用，旧虚拟号保持占用。
    async fn link(
        &self,
        app: &str,
        u: &User,
        arg: &str,
        group: bool,
        allow_group: bool,
    ) -> Result<String> {
        if !group || (allow_group && arg.is_empty()) {
            ensure!(u.verified, Fault::Denied);
            let token = random();
            q("insert or replace into links values(?,?,unixepoch()+120)")
                .bind(self.digest(&token))
                .bind(u.id)
                .execute(&self.db)
                .await?;
            return Ok(IdentityMessages::render(
                &self.cfg().identity.messages.link_token,
                &[
                    ("link_cmd", &self.cfg().identity.commands.link),
                    ("token", &token),
                ],
            ));
        }
        let mut t = self.tx().await?;
        let id:i64=scalar("delete from links where hash=? and expires>unixepoch() and uid in(select id from people where app=? and verified=1) returning uid").bind(self.digest(arg)).bind(app).fetch_optional(&mut *t).await?.ok_or(Fault::Expired)?;
        ensure!(id!=u.id&&q("update people set merged=? where id=? and qq is null and merged is null and (select count(*) from external where uid=?)=1").bind(id).bind(u.id).bind(u.id).execute(&mut *t).await?.rows_affected()==1,Fault::Conflict);
        q("update external set uid=? where uid=?")
            .bind(id)
            .bind(u.id)
            .execute(&mut *t)
            .await?;
        audit(&mut t, &format!("link:{id}"), u.id).await?;
        t.commit().await?;
        Ok(self.cfg().identity.messages.link_success.clone())
    }
    /// 解析并执行内部绑定命令；文本不匹配任何已配置命令前缀时返回 `Ok(None)`。
    pub async fn command(
        &self,
        app: &str,
        u: &User,
        text: &str,
        group: bool,
        mode: &str,
    ) -> Result<Option<String>> {
        let cfg = self.cfg();
        let c = &cfg.identity.commands;
        let msg_cfg = &cfg.identity.messages;
        let mut words = text.split_whitespace();
        let cmd = words.next().unwrap_or("");
        let arg = words.next().unwrap_or("");
        if ![
            &c.bind, &c.unbind, &c.verify, &c.rebind, &c.status, &c.help, &c.link,
        ]
        .iter()
        .any(|x| x.as_str() == cmd)
        {
            return Ok(None);
        }
        Ok(Some(if mode == "disabled" {
            msg_cfg.binding_disabled.clone()
        } else if cmd == c.link {
            self.link(app, u, arg, group, cfg.identity.allow_group_binding)
                .await?
        } else if group && !cfg.identity.allow_group_binding {
            msg_cfg.private_only.clone()
        } else if cmd == c.status {
            let vid = u.vid.to_string();
            let qq_masked = u.qq.map(mask).unwrap_or_else(|| "无".into());
            IdentityMessages::render(
                &msg_cfg.status_text,
                &[("vid", &vid), ("qq", &qq_masked), ("method", &u.method)],
            )
        } else if cmd == c.unbind {
            if arg != "confirm" {
                IdentityMessages::render(&msg_cfg.unbind_confirm, &[("unbind_cmd", &c.unbind)])
            } else {
                self.bind(u.id, None, "none").await?;
                msg_cfg.unbind_success.clone()
            }
        } else if cmd == c.verify {
            let vid = self.verify(app, u.id, arg).await?.to_string();
            IdentityMessages::render(
                &msg_cfg.verify_success,
                &[
                    ("link_cmd", &c.link),
                    ("status_cmd", &c.status),
                    ("vid", &vid),
                ],
            )
        } else if cmd == c.bind || cmd == c.rebind {
            let n = qq(arg)?;
            ensure!((cmd == c.rebind) == u.qq.is_some(), Fault::Conflict);
            if cmd == c.rebind && words.next() != Some("confirm") {
                IdentityMessages::render(&msg_cfg.rebind_confirm, &[("rebind_cmd", &c.rebind)])
            } else {
                self.issue(app, u, n, cmd).await?
            }
        } else {
            IdentityMessages::render(
                &msg_cfg.help_text,
                &[
                    ("bind_cmd", &c.bind),
                    ("verify_cmd", &c.verify),
                    ("status_cmd", &c.status),
                    ("unbind_cmd", &c.unbind),
                    ("rebind_cmd", &c.rebind),
                    ("link_cmd", &c.link),
                ],
            )
        }))
    }
}
