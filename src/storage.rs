//! SQLite 存储与虚拟身份分配模块。
//!
//! 维护全局数据库连接池、用于派生的内部密钥和可热重载的 `Config` 快照。
//! INVARIANT: 所有写操作与数字号分配均通过 `BEGIN IMMEDIATE` 开启写事务，避免并发读事务升级导致死锁。
use super::*;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};

/// 全局持久化存储句柄与实时配置容器。
///
/// 通过克隆共享内部 `SqlitePool` 与 `Arc<RwLock<Arc<Config>>>`；
/// 配置更新会发布新的不可变 `Arc<Config>`，读路径无须跨 `.await` 持锁。
#[derive(Clone)]
pub struct Store {
    pub db: SqlitePool,
    /// 从 `meta.key` 加载的 32 字节密钥，用于 `blake3::keyed_hash` 摘要与虚拟号派生。
    pub key: [u8; 32],
    cfg: Arc<std::sync::RwLock<Arc<Config>>>,
}

/// `people` 表中未合并身份的核心字段投影。
#[derive(Clone, sqlx::FromRow)]
pub struct User {
    /// 数据库内部自增主键，创建后不可变。
    pub id: i64,
    /// 持久分配给该身份的虚拟 QQ 号。
    pub vid: i64,
    /// 已绑定的真实 QQ 号；未绑定时为 `None`。
    pub qq: Option<i64>,
    /// 当前绑定是否已通过验证（`qq_email` 或 `admin`）。
    pub verified: bool,
    /// 绑定验证方式：`none`、`qq_email` 或 `admin`。
    pub method: String,
}
impl User {
    /// 按绑定模式与严格校验要求计算对外暴露的 OneBot `user_id`。
    ///
    /// `mode` 为 `disabled` 或（`strict` 为 `true` 且未完成验证）时仅暴露虚拟 ID `vid`。
    pub fn visible(&self, mode: &str, strict: bool) -> i64 {
        if mode != "disabled" && (!strict || self.verified) {
            self.qq.unwrap_or(self.vid)
        } else {
            self.vid
        }
    }
}
/// 追加一条管理或绑定审计事件记录。
pub async fn audit(db: &mut SqliteConnection, action: &str, id: i64) -> Result<()> {
    q("insert into audit(action,uid) values(?,?)")
        .bind(action)
        .bind(id)
        .execute(db)
        .await?;
    Ok(())
}
impl Store {
    /// 打开或创建 SQLite 数据库（Unix 下新建文件权限为 `0600`）、执行迁移并加载内部派生密钥。
    pub async fn open(c: Config) -> Result<Self> {
        let path = std::path::Path::new(&c.database.path);
        if let Some(p) = path.parent() {
            tokio::fs::create_dir_all(p).await?
        }
        #[cfg(unix)]
        if !tokio::fs::try_exists(path).await? {
            tokio::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(path)
                .await?;
        }
        let db = SqlitePoolOptions::new()
            .max_connections(8)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(path)
                    .create_if_missing(true)
                    .journal_mode(SqliteJournalMode::Wal)
                    .foreign_keys(true)
                    .busy_timeout(Duration::from_millis(c.database.busy_timeout_ms)),
            )
            .await?;
        sqlx::migrate!().run(&db).await?;
        q("insert or ignore into meta values('key',?)")
            .bind(random())
            .execute(&db)
            .await?;
        let s: String = scalar("select v from meta where k='key'")
            .fetch_one(&db)
            .await?;
        Ok(Self {
            db,
            key: hex::decode(s)?
                .try_into()
                .map_err(|_| anyhow!("密钥错误"))?,
            cfg: Arc::new(std::sync::RwLock::new(Arc::new(c))),
        })
    }
    /// 返回当前生效配置的不可变快照。
    pub fn cfg(&self) -> Arc<Config> {
        self.cfg.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// 原子发布新的全局配置快照，供运行中模块热读取。
    pub fn set_cfg(&self, c: Config) {
        *self.cfg.write().unwrap_or_else(|e| e.into_inner()) = Arc::new(c);
    }

    /// 测试辅助：克隆并原地修改当前配置后写回快照。
    #[cfg(test)]
    pub fn update_cfg<F: FnOnce(&mut Config)>(&self, f: F) {
        let mut next = (*self.cfg()).clone();
        f(&mut next);
        self.set_cfg(next);
    }

    /// 开启 `BEGIN IMMEDIATE` 写事务，序列化并发写入与号段分配。
    pub async fn tx(&self) -> Result<sqlx::Transaction<'static, sqlx::Sqlite>> {
        Ok(self.db.begin_with("BEGIN IMMEDIATE").await?)
    }

    /// 使用内部 `key` 对输入字符串计算 `blake3` 键控十六进制摘要。
    pub fn digest(&self, data: &str) -> String {
        blake3::keyed_hash(&self.key, data.as_bytes())
            .to_hex()
            .to_string()
    }

    /// 从 `(scope, app, key, count)` 稳定派生指定位数（无前导零）的十进制整数 ID。
    fn derive(&self, scope: &str, app: &str, key: &str, count: u32, len: u32) -> i64 {
        let h = blake3::keyed_hash(
            &self.key,
            json!([scope, app, key, count]).to_string().as_bytes(),
        );
        let mut b = [0; 8];
        b.copy_from_slice(&h.as_bytes()[..8]);
        let min = 10u64.pow(len - 1);
        (min + u64::from_le_bytes(b) % (9 * min)) as i64
    }
    /// 在 `claims` 表中为 `(app, key)` 排他分配一个未冲突的虚拟用户 ID。
    ///
    /// INVARIANT: 虚拟号占用记录永久保留，解绑或迁移不会把旧号码重新分配给另一用户。
    async fn allocate(&self, db: &mut SqliteConnection, app: &str, key: &str) -> Result<i64> {
        let cfg = self.cfg();
        let i = &cfg.identity;
        for j in 0..10000 {
            let n = self.derive("user", app, key, j, i.virtual_id_length);
            if i.reserved_ids.contains(&n)
                || i.protected_qq.contains(&n)
                || cfg.bots.iter().any(|b| b.self_id == n)
            {
                continue;
            }
            if q("insert or ignore into claims values(?,?,'virtual',null)")
                .bind(app)
                .bind(n)
                .execute(&mut *db)
                .await?
                .rows_affected()
                == 1
            {
                return Ok(n);
            }
        }
        bail!("数字空间不足")
    }
    /// 初始化并校验 Bot 的持久 `self_id`、号段占用以及配置文件声明的静态群映射。
    pub async fn setup(&self, b: &Bot) -> Result<i64> {
        let mut tx = self.tx().await?;
        let k = format!("self:{}", b.app_id);
        let n = scalar::<_, String>("select v from meta where k=?")
            .bind(&k)
            .fetch_optional(&mut *tx)
            .await?
            .map(|s| number(&s))
            .transpose()?
            .unwrap_or_else(|| {
                if b.self_id > 0 {
                    b.self_id
                } else {
                    self.derive("bot", &b.app_id, "", 0, 12)
                }
            });
        ensure!(b.self_id == 0 || n == b.self_id, "self_id 与持久记录不一致");
        ensure!(
            scalar::<_, i64>("select count(*) from meta where k like 'self:%' and k<>? and v=?")
                .bind(&k)
                .bind(n.to_string())
                .fetch_one(&mut *tx)
                .await?
                == 0,
            "self_id 冲突"
        );
        q("insert or ignore into meta values(?,?)")
            .bind(k)
            .bind(n.to_string())
            .execute(&mut *tx)
            .await?;
        q("insert or ignore into claims values(?,?,'bot',null)")
            .bind(&b.app_id)
            .bind(n)
            .execute(&mut *tx)
            .await?;
        ensure!(
            scalar::<_, String>("select kind from claims where app=? and n=?")
                .bind(&b.app_id)
                .bind(n)
                .fetch_one(&mut *tx)
                .await?
                == "bot",
            "self_id 已占用"
        );
        for (ext, gid) in &b.groups {
            ensure!(*gid > 0, "groups");
            q("insert into rooms(app,ext,gid) values(?,?,?) on conflict(app,ext) do update set seen=unixepoch() returning gid").bind(&b.app_id).bind(ext).bind(gid).fetch_one(&mut *tx).await?.try_get::<i64,_>(0).and_then(|x|if x==*gid{Ok(x)}else{Err(sqlx::Error::RowNotFound)}).context("群映射冲突")?;
        }
        tx.commit().await?;
        Ok(n)
    }
    /// 为外部 `group_openid` 获取或派生持久虚拟群 ID，并刷新最近活跃时间 `seen`。
    pub async fn group(&self, app: &str, ext: &str) -> Result<i64> {
        let group_len = self.cfg().identity.group_id_length;
        let mut t = self.tx().await?;
        for j in 0..10000 {
            let n = self.derive("group", app, ext, j, group_len);
            if let Some(g)=scalar("insert or ignore into rooms(app,ext,gid) values(?,?,?) on conflict(app,ext) do update set seen=unixepoch() returning gid").bind(app).bind(ext).bind(n).fetch_optional(&mut *t).await?{t.commit().await?;return Ok(g)}
        }
        bail!("群号空间不足")
    }
    /// 查询未合并的内部用户记录；不存在或已合并时返回 `Fault::Missing`。
    pub async fn user(&self, id: i64) -> Result<User> {
        sqlx::query_as("select * from people where id=? and merged is null")
            .bind(id)
            .fetch_optional(&self.db)
            .await?
            .ok_or_else(|| Fault::Missing.into())
    }
    /// 解析外部 `(app, kind, room, ext)` 对应的内部身份，不存在时自动分配新虚拟 ID 并建档。
    ///
    /// `room` 为空表示私聊 `user_openid`，非空表示群内 `member_openid`；不同场景不会自动合并。
    pub async fn resolve(&self, app: &str, room: &str, ext: &str) -> Result<User> {
        let kind = if room.is_empty() {
            "user_openid"
        } else {
            "member_openid"
        };
        let mut t = self.tx().await?;
        let id=if let Some(id)=scalar("update external set seen=unixepoch() where app=? and kind=? and room=? and ext=? returning uid").bind(app).bind(kind).bind(room).bind(ext).fetch_optional(&mut *t).await?{id}else{
let n=self.allocate(&mut t,app,&json!([kind,room,ext]).to_string()).await?;
let id=q("insert into people(app,vid) values(?,?)").bind(app).bind(n).execute(&mut *t).await?.last_insert_rowid();
q("insert into external(app,kind,room,ext,uid) values(?,?,?,?,?)").bind(app).bind(kind).bind(room).bind(ext).bind(id).execute(&mut *t).await?;id};
        t.commit().await?;
        self.user(id).await
    }
    /// 按 OneBot `user_id`（真实 QQ 或虚拟 ID）反查当前场景内的外部 `openid` 与身份记录。
    ///
    /// 必须与 `User::visible(mode, strict)` 的对外可见值完全一致，防止未验证或已绑定状态下的越权寻址。
    pub async fn reverse(
        &self,
        app: &str,
        room: &str,
        n: i64,
        mode: &str,
        strict: bool,
    ) -> Result<(String, User)> {
        let r=q("select p.*,e.ext from people p join external e on p.id=e.uid where p.app=? and e.room=? and (p.vid=? or p.qq=?)").bind(app).bind(room).bind(n).bind(n).fetch_optional(&self.db).await?.ok_or(Fault::Missing)?;
        let u = <User as sqlx::FromRow<_>>::from_row(&r)?;
        ensure!(u.visible(mode, strict) == n, Fault::Missing);
        Ok((r.get("ext"), u))
    }
    /// 为指定内部用户重新分配新的虚拟 ID，并保留旧号在 `claims` 中的占用记录。
    pub async fn migrate(&self, id: i64) -> Result<i64> {
        let mut t = self.tx().await?;
        let a: String = scalar("select app from people where id=? and merged is null")
            .bind(id)
            .fetch_one(&mut *t)
            .await?;
        let n = self
            .allocate(&mut t, &a, &format!("migration:{id}"))
            .await?;
        q("update people set vid=?,updated=unixepoch() where id=?")
            .bind(n)
            .bind(id)
            .execute(&mut *t)
            .await?;
        audit(&mut t, "migrate", id).await?;
        t.commit().await?;
        Ok(n)
    }
    /// 清理过期的关联口令、待审记录、发信计数、去重键、媒体缓存以及超出保留期的消息元数据。
    pub async fn clean(&self) -> Result<()> {
        for sql in [
            "delete from links where expires<=unixepoch()",
            "delete from pending where expires<=unixepoch()",
            "delete from sends where t<=unixepoch()-3600",
            "delete from dedup where t<unixepoch()-86400",
            "delete from media where expires<=unixepoch()",
        ] {
            q(sql).execute(&self.db).await?;
        }
        q("delete from messages where t<unixepoch()-?")
            .bind(self.cfg().message.message_cache_ttl_seconds)
            .execute(&self.db)
            .await?;
        Ok(())
    }
}
#[cfg(test)]
impl Store {
    /// 测试辅助：模拟并发冲突时直接为私聊外部键预分配一个虚拟 ID。
    pub async fn resolve_for_test(&self, db: &mut SqliteConnection, app: &str, ext: &str) -> i64 {
        self.allocate(db, app, &json!(["user_openid", "", ext]).to_string())
            .await
            .unwrap()
    }
}
