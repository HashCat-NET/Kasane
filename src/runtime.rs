//! 动态运行时管理模块。
//!
//! 负责协调全部启用 Bot 与后端路由的生命周期，支持日志级别、全局策略、
//! WebUI 密码哈希、Bot 实例及后端连接的在线热重载。
use super::*;
use std::collections::{HashMap, HashSet};

/// 用于运行时热更新 `tracing_subscriber` 日志过滤表达式的回调类型。
pub type FilterReloader = Arc<dyn Fn(&str) -> Result<()> + Send + Sync>;

/// 单个活跃后端路由及其独立取消信号与任务追踪器。
struct RouteHandle {
    route: Arc<Route>,
    stop: CancellationToken,
    tasks: TaskTracker,
}

/// 单个活跃 Bot 实例及其全部关联任务与后端路由句柄。
struct BotHandle {
    cfg: Bot,
    bridge: Arc<Bridge>,
    stop: CancellationToken,
    tasks: TaskTracker,
    routes: HashMap<String, RouteHandle>,
}

/// 一次热重载应用的汇总结果。
#[derive(Default)]
pub struct ReloadReport {
    /// 部分子项重载或启动失败时收集的可读错误信息。
    pub errors: Vec<String>,
    /// 本次应用是否成功重写了 WebUI 管理员密码的 Argon2 摘要。
    pub password_updated: bool,
}

/// 管理所有运行中 Bot 实例与热重载状态的协调器。
///
/// THREADING: `state` 仅在变更/停机时异步加锁；读路径通过 `snapshot` 读写锁获取 `Arc<Bridge>` 列表副本，避免阻塞请求处理。
pub struct Runtime {
    pub s: Store,
    root_stop: CancellationToken,
    filter: Option<FilterReloader>,
    state: tokio::sync::Mutex<HashMap<String, BotHandle>>,
    snapshot: std::sync::RwLock<Vec<Arc<Bridge>>>,
}

impl Runtime {
    /// 创建运行时管理器实例，但不立即启动任何 Bot。
    pub fn new(
        s: Store,
        root_stop: CancellationToken,
        filter: Option<FilterReloader>,
    ) -> Arc<Self> {
        Arc::new(Self {
            s,
            root_stop,
            filter,
            state: tokio::sync::Mutex::new(HashMap::new()),
            snapshot: std::sync::RwLock::new(Vec::new()),
        })
    }

    /// 返回当前活跃 Bot 的 `Bridge` 句柄快照。
    pub fn bots(&self) -> Vec<Arc<Bridge>> {
        self.snapshot
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// 构造仅包含固定测试 Bot 快照的运行时实例。
    #[cfg(test)]
    pub fn with_static_bots(s: Store, bots: Vec<Arc<Bridge>>) -> Arc<Self> {
        let rt = Self::new(s, CancellationToken::new(), None);
        *rt.snapshot.write().unwrap_or_else(|e| e.into_inner()) = bots;
        rt
    }

    /// 按当前配置启动初始 Bot 与后端路由；任一项启动失败则返回首个错误。
    pub async fn start_initial(&self) -> Result<()> {
        let cfg = self.s.cfg();
        let report = self.apply(&cfg, false).await;
        if let Some(first) = report.errors.into_iter().next() {
            bail!(first);
        }
        Ok(())
    }

    /// 将新配置增量应用到运行中的服务并返回重载结果报告。
    ///
    /// `update_password` 为 `true` 且 `webui.password` 发生变更时，会重新生成 Argon2 摘要并使旧会话失效。
    /// 核心参数未变的 Bot 及其未变更后端保持不断线运行。
    pub async fn apply(&self, next: &Config, update_password: bool) -> ReloadReport {
        let mut report = ReloadReport::default();
        let prev_cfg = self.s.cfg();

        // 1. 热切换 tracing 日志级别。
        if prev_cfg.server.log_level != next.server.log_level
            && let Some(reloader) = &self.filter
            && let Err(e) = reloader(&next.server.log_level)
        {
            report.errors.push(format!("日志级别重载失败: {e}"));
        }

        // 2. 更新全局配置快照（身份、命令、提示、验证、SMTP、消息与媒体限制立即生效）。
        self.s.set_cfg(next.clone());

        // 3. 管理员密码变更时重写 Argon2 摘要并清空旧会话。
        if update_password
            && !next.webui.password.is_empty()
            && next.webui.password != prev_cfg.webui.password
        {
            match web::set_password_value(&self.s, &next.webui.password).await {
                Ok(()) => report.password_updated = true,
                Err(e) => report.errors.push(format!("管理台密码更新失败: {e}")),
            }
        }

        // 4. 在 state 锁内对账 Bot 本体及其后端路由。
        let mut map = self.state.lock().await;
        let desired_enabled: HashMap<&str, &Bot> = next
            .bots
            .iter()
            .filter(|b| b.enabled)
            .map(|b| (b.id.as_str(), b))
            .collect();

        // 4.1. 停止已禁用、已删除或核心接入参数变更的 Bot。
        let to_stop: Vec<String> = map
            .iter()
            .filter(|(id, handle)| {
                desired_enabled
                    .get(id.as_str())
                    .is_none_or(|b| handle.cfg.core_changed(b))
            })
            .map(|(id, _)| id.clone())
            .collect();

        for id in to_stop {
            if let Some(handle) = map.remove(&id) {
                stop_bot(handle).await;
            }
        }

        // 4.2. 增量更新保留的 Bot，或启动新增/待重建的 Bot。
        for bot in next.bots.iter().filter(|b| b.enabled) {
            if let Some(handle) = map.get_mut(&bot.id) {
                // WHY: 未重建本体时仅通过 watch 通道热更新提示与模式，避免断开 QQ 网关或 Webhook 监听。
                handle
                    .bridge
                    .prompt
                    .send_replace(next.identity.prompt.clone());
                handle
                    .bridge
                    .policy
                    .send_replace((bot.mode.clone(), bot.group_modes.clone()));
                reconcile_routes(handle, bot, &mut report.errors).await;
                handle.cfg = bot.clone();
            } else {
                match start_bot(self.s.clone(), bot.clone(), self.root_stop.child_token()).await {
                    Ok((handle, mut errs)) => {
                        report.errors.append(&mut errs);
                        map.insert(bot.id.clone(), handle);
                    }
                    Err(e) => {
                        report.errors.push(format!("Bot {} 启动失败: {e}", bot.id));
                    }
                }
            }
        }

        // 5. 按配置顺序发布新的只读 Bot 快照。
        let snap: Vec<Arc<Bridge>> = next
            .bots
            .iter()
            .filter_map(|b| map.get(&b.id).map(|h| h.bridge.clone()))
            .collect();
        *self.snapshot.write().unwrap_or_else(|e| e.into_inner()) = snap;
        report
    }

    /// 停止全部活跃 Bot 与后端任务，并清空对外快照。
    pub async fn shutdown(&self) {
        let handles: Vec<BotHandle> = {
            let mut map = self.state.lock().await;
            map.drain().map(|(_, h)| h).collect()
        };
        for handle in handles {
            stop_bot(handle).await;
        }
        self.snapshot
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
    }
}

/// 取消单个后端任务并等待最多 3 秒完成退出。
async fn stop_route(rh: RouteHandle) {
    rh.stop.cancel();
    rh.tasks.close();
    if tokio::time::timeout(Duration::from_secs(3), rh.tasks.wait())
        .await
        .is_err()
    {
        tracing::warn!(backend = %rh.route.c.id, "后端停止超时");
    }
}

/// 停止 Bot 及其下属全部后端路由，分别设置 3 秒与 4 秒退出超时。
async fn stop_bot(handle: BotHandle) {
    handle.stop.cancel();
    for (_, rh) in handle.routes {
        rh.stop.cancel();
        rh.tasks.close();
        let _ = tokio::time::timeout(Duration::from_secs(3), rh.tasks.wait()).await;
    }
    handle.tasks.close();
    if tokio::time::timeout(Duration::from_secs(4), handle.tasks.wait())
        .await
        .is_err()
    {
        tracing::warn!(bot = %handle.cfg.id, "Bot 停止超时");
    }
}

/// 对账 Bot 的后端路由集合：保留未变更连接，重建变更项并启动新增项。
async fn reconcile_routes(handle: &mut BotHandle, next_bot: &Bot, errors: &mut Vec<String>) {
    let desired: HashMap<&str, &Backend> = next_bot
        .backends
        .iter()
        .filter(|a| a.enabled)
        .map(|a| (a.id.as_str(), a))
        .collect();
    let keep_ids: HashSet<String> = handle
        .routes
        .iter()
        .filter(|(id, rh)| desired.get(id.as_str()).is_some_and(|c| &rh.route.c == *c))
        .map(|(id, _)| id.clone())
        .collect();

    let removed_ids: Vec<String> = handle
        .routes
        .keys()
        .filter(|id| !keep_ids.contains(*id))
        .cloned()
        .collect();

    // 先停掉需要移除或变更的路由，确保端口释放后再重绑
    for id in removed_ids {
        if let Some(rh) = handle.routes.remove(&id) {
            stop_route(rh).await;
        }
    }

    let mut ordered_routes = Vec::new();
    for a in next_bot.backends.iter().filter(|a| a.enabled) {
        if let Some(existing) = handle.routes.get(&a.id) {
            ordered_routes.push(existing.route.clone());
            continue;
        }
        let route = Arc::new(Route::new(a.clone()));
        let rstop = handle.stop.child_token();
        let rtasks = TaskTracker::new();
        match transport::start(handle.bridge.clone(), route.clone(), rstop.clone(), &rtasks).await {
            Ok(()) => {
                ordered_routes.push(route.clone());
                handle.routes.insert(
                    a.id.clone(),
                    RouteHandle {
                        route,
                        stop: rstop,
                        tasks: rtasks,
                    },
                );
            }
            Err(e) => {
                errors.push(format!("后端 {}/{} 启动失败: {e}", next_bot.id, a.id));
            }
        }
    }
    handle.bridge.set_routes(ordered_routes);
}

/// 初始化并启动单个 Bot 实例，包括入站分片队列、QQ 网关/Webhook、资料刷新与令牌续期任务。
async fn start_bot(
    s: Store,
    mut bot: Bot,
    stop: CancellationToken,
) -> Result<(BotHandle, Vec<String>)> {
    // 1. 注册持久 Bot 身份、群映射并创建 QQ API 客户端。
    bot.self_id = s.setup(&bot).await?;
    let secret = resolve_secret(&bot.app_secret, &bot.app_secret_env)?;
    let api = qq::Api::new(bot.app_id.clone(), secret)?;
    let bridge = Arc::new(Bridge::new(s.clone(), bot.clone(), api));
    let tasks = TaskTracker::new();

    // 2. 创建 8 个固定分片工作队列，按会话键哈希保证单会话事件有序处理。
    let mut queues = vec![];
    for _ in 0..8 {
        let (tx, mut rx) = tokio::sync::mpsc::channel(64);
        queues.push(tx);
        let b = bridge.clone();
        tasks.spawn(async move {
            while let Some(event) = rx.recv().await {
                if let Err(e) = b.ingest(event).await {
                    tracing::warn!(bot=%b.bot.id, error=%fault(&e), "事件处理失败");
                }
            }
        });
    }
    let inbox = qq::Inbox(queues);

    // 3. 按接入方式启动 Webhook 监听或官方 WebSocket 网关重连循环。
    if bridge.bot.transport == "webhook" {
        let h = bridge.bot.webhook.as_ref().context("webhook")?;
        cli::listen(
            &h.listen,
            qq::hook(bridge.api.clone(), inbox, &h.path),
            stop.clone(),
            &tasks,
        )
        .await?;
        bridge.online.store(true, Relaxed);
    } else {
        let b = bridge.clone();
        let ws_stop = stop.clone();
        tasks.spawn(async move {
            let mut session = qq::Session::default();
            let mut n = 0;
            loop {
                tokio::select! {
                    _ = ws_stop.cancelled() => return,
                    _ = b.reconnect.notified() => {},
                    _ = session.run(&b, &inbox) => {}
                }
                if b.online.swap(false, Relaxed) {
                    n = 0;
                }
                tracing::warn!(bot=%b.bot.id, "网关重连");
                tokio::select! {
                    _ = ws_stop.cancelled() => return,
                    _ = tokio::time::sleep(qq::backoff(1200, n)) => {}
                }
                n += 1;
            }
        });
    }

    // 4. 启动后台资料/头像定期刷新任务（成功缓存 30 分钟，失败至少间隔 60 秒重试）。
    let profile_bot = bridge.clone();
    let profile_stop = stop.clone();
    tasks.spawn(async move {
        let mut last_try = 0i64;
        let mut tick = tokio::time::interval(Duration::from_secs(30));
        loop {
            let need = {
                let g = profile_bot.profile.read().await;
                match g.as_ref() {
                    None => now() - last_try >= 60,
                    Some(p) => now() - p.fetched_at >= 1800 && now() - last_try >= 60,
                }
            };
            if need {
                last_try = now();
                if let Err(e) = profile_bot.refresh_profile().await {
                    tracing::warn!(bot = %profile_bot.bot.id, error = %fault(&e), "Bot 资料拉取失败");
                }
            }
            tokio::select! {
                _ = profile_stop.cancelled() => return,
                _ = tick.tick() => {}
            }
        }
    });

    let refresh_bot = bridge.clone();
    let refresh_stop = stop.clone();
    tasks.spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(30));
        loop {
            tokio::select! {
                _ = refresh_stop.cancelled() => return,
                _ = tick.tick() => {
                    if refresh_bot.api.access().await.is_err() {
                        tracing::warn!(bot=%refresh_bot.bot.id, "令牌刷新失败");
                    }
                }
            }
        }
    });

    let mut handle = BotHandle {
        cfg: bot.clone(),
        bridge,
        stop,
        tasks,
        routes: HashMap::new(),
    };
    let mut errors = Vec::new();
    reconcile_routes(&mut handle, &bot, &mut errors).await;
    Ok((handle, errors))
}
