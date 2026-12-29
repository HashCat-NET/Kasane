//! 命令行入口、日志初始化、HTTP 监听器及主进程生命周期管理模块。
//!
//! 负责解析 CLI 子命令、执行配置校验与数据库维护操作、装配 `tracing` 多图层订阅器，
//! 以及在 `run` 模式下托管 `Runtime`、WebUI 服务和信号驱动的热重载/优雅停机循环。
use super::*;
use clap::{Parser, Subcommand};
use std::path::Path as FilePath;
use tokio::fs;
/// 嵌入 binaries 的默认配置模板，供 `kasane init` 与单元测试使用。
pub const EXAMPLE: &str = include_str!("../config.example.toml");

/// Kasane 顶层命令行参数。
#[derive(Parser)]
#[command(version, about)]
struct Args {
    #[arg(long, global = true, default_value = "config.toml")]
    config: String,
    #[arg(long, global = true)]
    no_webui: bool,
    #[arg(long, global = true)]
    log_level: Option<String>,
    #[command(subcommand)]
    cmd: Option<Cmd>,
}

/// 支持的 CLI 子命令集合。
#[derive(Subcommand)]
enum Cmd {
    Run,
    Init,
    Version,
    Check,
    #[command(subcommand)]
    Db(Db),
    #[command(subcommand)]
    Identity(IdentityCmd),
    #[command(subcommand)]
    Smtp(Mail),
    #[command(subcommand)]
    Admin(Admin),
}

/// 数据库维护子命令。
#[derive(Subcommand)]
enum Db {
    Migrate,
    Check,
    Backup { file: String },
    Restore { file: String },
}

/// 身份管理子命令。
#[derive(Subcommand)]
enum IdentityCmd {
    List,
    Inspect { id: i64 },
    Bind { id: i64, qq: i64 },
    Approve { id: i64 },
    Unbind { id: i64 },
    Migrate { id: i64 },
}

/// SMTP 连通性测试子命令。
#[derive(Subcommand)]
enum Mail {
    Test { qq: i64 },
}

/// WebUI 管理员账户子命令。
#[derive(Subcommand)]
enum Admin {
    ResetPassword,
}

/// 从磁盘读取并解析 TOML 配置文件。
async fn load(path: &str) -> Result<Config> {
    let raw = fs::read_to_string(path)
        .await
        .with_context(|| format!("无法读取 {path}，请先执行 kasane init"))?;
    toml::from_str(&raw).map_err(|e| anyhow!("配置错误，字节位置 {:?}: {}", e.span(), e.message()))
}
/// 校验 SQLite 完整性、外键约束、内部密钥记录以及 `_sqlx_migrations` 版本与校验和。
async fn check(db: &SqlitePool) -> Result<()> {
    let ok: String = scalar("pragma integrity_check").fetch_one(db).await?;
    ensure!(
        ok == "ok"
            && q("pragma foreign_key_check")
                .fetch_optional(db)
                .await?
                .is_none(),
        "SQLite 完整性检查失败"
    );
    ensure!(
        scalar::<_, i64>("select count(*) from meta where k='key' and length(v)=64")
            .fetch_one(db)
            .await?
            == 1,
        "无效的 Kasane 数据库"
    );
    let rows = q("select version,checksum from _sqlx_migrations where success=1 order by version")
        .fetch_all(db)
        .await?;
    let migrations = sqlx::migrate!();
    ensure!(
        rows.len() == migrations.iter().count()
            && rows
                .iter()
                .zip(migrations.iter())
                .all(|(r, m)| r.get::<i64, _>(0) == m.version
                    && r.get::<Vec<u8>, _>(1) == m.checksum.as_ref()),
        "迁移版本或校验值不符"
    );
    Ok(())
}
/// 使用 `VACUUM INTO` 创建私有权限（Unix 下为 `0600`）的 SQLite 一致性快照备份。
///
/// 目标文件已存在时拒绝覆盖。
pub async fn backup(db: &SqlitePool, file: &str) -> Result<()> {
    ensure!(!fs::try_exists(file).await?, "目标已存在");
    #[cfg(unix)]
    tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(file)
        .await?;
    q("VACUUM INTO ?").bind(file).execute(db).await?;
    Ok(())
}
/// 校验备份文件后通过硬链接原子恢复至尚未创建的新数据库路径。
async fn restore(c: &Config, file: &str) -> Result<()> {
    let target = FilePath::new(&c.database.path);
    ensure!(
        !fs::try_exists(target).await?,
        "只允许恢复到不存在的新数据库路径"
    );
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).await?
    }
    let source = sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            sqlx::sqlite::SqliteConnectOptions::new()
                .filename(file)
                .read_only(true),
        )
        .await?;
    check(&source).await?;
    let tmp = format!("{}.{}", c.database.path, random());
    backup(&source, &tmp).await?;
    fs::hard_link(&tmp, target).await?;
    fs::remove_file(tmp).await?;
    Ok(())
}
/// 解析 CLI 参数、初始化日志并分派执行对应子命令。
pub async fn run() -> Result<()> {
    let args = Args::parse();
    let cmd = args.cmd.unwrap_or(Cmd::Run);
    match &cmd {
        Cmd::Init => {
            use tokio::io::AsyncWriteExt;
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(args.config)
                .await?;
            file.write_all(EXAMPLE.as_bytes()).await?;
            file.flush().await?;
            return Ok(());
        }
        Cmd::Version => {
            println!("Kasane {}", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
        _ => {}
    }
    let mut c = load(&args.config).await?;
    if args.no_webui {
        c.webui.enabled = false
    }
    if let Cmd::Db(Db::Restore { file }) = &cmd {
        return restore(&c, file).await;
    }
    if matches!(cmd, Cmd::Run | Cmd::Check) {
        c.validate()?
    }
    let filter = tracing_subscriber::EnvFilter::try_new(
        args.log_level.unwrap_or_else(|| c.server.log_level.clone()),
    )?;
    let (filter_layer, filter_handle) = tracing_subscriber::reload::Layer::new(filter);
    let logs = logbuf::LogBuffer::new();
    let buf_layer = logbuf::layer(logs.clone());
    let ansi = c.server.log_dir.is_none() && !c.server.json;
    use tracing_subscriber::prelude::*;
    let _guard;
    if let Some(dir) = &c.server.log_dir {
        let writer = tracing_appender::rolling::Builder::new()
            .rotation(tracing_appender::rolling::Rotation::DAILY)
            .filename_prefix("kasane")
            .max_log_files(14)
            .build(dir)?;
        let (writer, guard) = tracing_appender::non_blocking(writer);
        _guard = guard;
        if c.server.json {
            tracing_subscriber::registry()
                .with(filter_layer)
                .with(buf_layer)
                .with(
                    tracing_subscriber::fmt::layer()
                        .with_ansi(false)
                        .with_writer(writer)
                        .json(),
                )
                .init();
        } else {
            tracing_subscriber::registry()
                .with(filter_layer)
                .with(buf_layer)
                .with(
                    tracing_subscriber::fmt::layer()
                        .with_ansi(false)
                        .with_writer(writer),
                )
                .init();
        }
    } else if c.server.json {
        tracing_subscriber::registry()
            .with(filter_layer)
            .with(buf_layer)
            .with(tracing_subscriber::fmt::layer().with_ansi(false).json())
            .init();
    } else {
        tracing_subscriber::registry()
            .with(filter_layer)
            .with(buf_layer)
            .with(tracing_subscriber::fmt::layer().with_ansi(ansi))
            .init();
    }
    let filter_reloader: runtime::FilterReloader = Arc::new(move |spec: &str| {
        let next_filter = tracing_subscriber::EnvFilter::try_new(spec)?;
        filter_handle
            .reload(next_filter)
            .map_err(|e| anyhow!("日志级别重载失败: {e}"))?;
        Ok(())
    });
    if c.identity.verification == "none" {
        tracing::warn!("免认证绑定无法证明 QQ 归属，存在身份冒用风险")
    }
    if matches!(cmd, Cmd::Check) {
        println!("配置有效");
        return Ok(());
    }
    if matches!(cmd, Cmd::Run) && !c.webui.enabled && !c.bots.iter().any(|b| b.enabled) {
        bail!("未启用 Bot 或 WebUI")
    }
    let s = Store::open(c).await?;
    match cmd {
        Cmd::Db(Db::Check) => {
            check(&s.db).await?;
            println!("ok")
        }
        Cmd::Db(Db::Backup { file }) => backup(&s.db, &file).await?,
        Cmd::Admin(Admin::ResetPassword) => web::password(&s, true).await?,
        Cmd::Smtp(Mail::Test { qq }) => {
            s.cfg()
                .smtp
                .send(qq, "[Kasane] SMTP 连接测试", "Kasane SMTP 连接测试")
                .await?
        }
        Cmd::Identity(op) => match op {
            IdentityCmd::List | IdentityCmd::Inspect { .. } => {
                let id = match op {
                    IdentityCmd::Inspect { id } => Some(id),
                    _ => None,
                };
                for row in q("select p.id,app,vid,p.qq,method,v.qq as requested from people p left join pending v on p.id=v.uid where (? is null or p.id=?) and merged is null").bind(id).bind(id).fetch_all(&s.db).await?{println!("id={} app={} virtual={} qq={:?} method={} pending={:?}",row.get::<i64,_>(0),row.get::<String,_>(1),row.get::<i64,_>(2),row.get::<Option<i64>,_>(3).map(binding::mask),row.get::<String,_>(4),row.get::<Option<i64>,_>(5).map(binding::mask))}
            }
            IdentityCmd::Bind { id, qq } => s.bind(id, Some(qq), "admin").await?,
            IdentityCmd::Unbind { id } => s.bind(id, None, "none").await?,
            IdentityCmd::Approve { id } => s.approve(id).await?,
            IdentityCmd::Migrate { id } => println!("{}", s.migrate(id).await?),
        },
        Cmd::Run => serve(s.clone(), args.config, logs, filter_reloader).await?,
        _ => {}
    }
    s.db.close().await;
    Ok(())
}
/// 绑定 TCP 监听端口并在后台任务中托管 `axum` 服务（默认附加 64 并发限制）。
pub async fn listen(
    addr: &str,
    router: axum::Router,
    stop: CancellationToken,
    tracker: &TaskTracker,
) -> Result<()> {
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .with_context(|| format!("无法监听 {addr}"))?;
    tracing::info!(addr, "监听已启动");
    let router = router.layer(tower::limit::ConcurrencyLimitLayer::new(64));
    tracker.spawn(async move {
        if axum::serve(listener, router)
            .with_graceful_shutdown(stop.cancelled_owned())
            .await
            .is_err()
        {
            tracing::error!(addr = "listener", "监听器退出")
        }
    });
    Ok(())
}
/// 运行常驻服务循环，处理周期数据清理、`SIGHUP` 热重载及 `SIGINT`/`SIGTERM` 优雅退出。
async fn serve(
    s: Store,
    file: String,
    logs: Arc<logbuf::LogBuffer>,
    filter_reloader: runtime::FilterReloader,
) -> Result<()> {
    let stop = CancellationToken::new();
    let tracker = TaskTracker::new();
    let rt = runtime::Runtime::new(s.clone(), stop.clone(), Some(filter_reloader));
    rt.start_initial().await?;
    let cfg = s.cfg();
    if cfg.webui.enabled {
        web::password(&s, false).await?;
        listen(
            &cfg.webui.listen,
            web::router_with_runtime(s.clone(), rt.clone(), file.clone(), logs),
            stop.clone(),
            &tracker,
        )
        .await?
    }
    tracing::info!(bots = rt.bots().len(), "Kasane 已启动");
    #[cfg(unix)]
    let mut hup = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::hangup())?;
    #[cfg(unix)]
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let mut tick = tokio::time::interval(Duration::from_secs(300));
    loop {
        let sigterm = async {
            #[cfg(unix)]
            term.recv().await;
            #[cfg(not(unix))]
            std::future::pending::<()>().await;
        };
        let reload = async {
            #[cfg(unix)]
            hup.recv().await;
            #[cfg(not(unix))]
            std::future::pending::<()>().await;
        };
        tokio::select! {
            _ = tokio::signal::ctrl_c() => break,
            _ = sigterm => break,
            _ = tick.tick() => if s.clean().await.is_err() { tracing::warn!("清理失败") },
            _ = reload => match load(&file).await {
                Ok(c) if c.validate().is_ok() => {
                    let report = rt.apply(&c, true).await;
                    if report.errors.is_empty() {
                        tracing::info!(bots = rt.bots().len(), "已热重载配置")
                    } else {
                        tracing::warn!(errors = ?report.errors, "部分配置热重载失败")
                    }
                }
                _ => tracing::warn!("重载失败，保留原配置")
            }
        }
    }
    rt.shutdown().await;
    stop.cancel();
    tracker.close();
    if tokio::time::timeout(Duration::from_secs(15), tracker.wait())
        .await
        .is_err()
    {
        tracing::warn!("关闭超时")
    }
    Ok(())
}
