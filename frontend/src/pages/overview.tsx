// 服务运行概览仪表盘页面。
//
// 展示本地平滑递增的运行时长、Bot/后端在线数、绑定与虚拟用户统计、API 延迟与错误率、
// 近 60 分钟入站/出站真实消息活动图、最近审计活动以及快捷操作入口。
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bot,
  Cable,
  Clock,
  DatabaseBackup,
  MessageSquare,
  RefreshCw,
  ScrollText,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AreaChart, type ChartPoint } from "@/components/ui/chart";
import { BotAvatar } from "@/components/ui/bot-avatar";
import { KasaneMark } from "@/components/ui/brand";
import { SegmentedControl } from "@/components/ui/controls";
import {
  Badge,
  Button,
  EmptyBlock,
  KpiCard,
  Notice,
  PageHeader,
  Panel,
  PanelBody,
  PanelFooter,
  PanelHeader,
} from "@/components/ui/primitives";
import {
  auditActionLabel,
  backendTypeLabel,
  modeLabel,
  verificationLabel,
} from "@/lib/i18n";
import {
  formatBytes,
  formatDuration,
  formatNumber,
  formatRelative,
  formatTimestamp,
} from "@/lib/format";
import { useApp } from "@/lib/store";

export function OverviewPage() {
  const { data, dataError, lastUpdated, locale, setPage, refresh, confirm, call, toast, tr } = useApp();
  const [range, setRange] = useState<"15" | "60">("15");
  const [clockTick, setClockTick] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setClockTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const ov = data?.Overview?.[0];
  const liveUptime =
    ov && lastUpdated
      ? ov.uptime_s + Math.max(0, Math.floor((clockTick - lastUpdated) / 1000))
      : ov?.uptime_s ?? 0;
  const svc = data?.Service;
  const bots = data?.Bots ?? [];
  const backends = data?.Backends ?? [];
  const logs = data?.Logs ?? [];
  const loading = !data && !dataError;

  const chartData = useMemo<ChartPoint[]>(() => {
    const bucketMap = new Map<number, { in: number; out: number }>();
    for (const b of data?.Activity ?? []) {
      bucketMap.set(b.minute, { in: b.in, out: b.out });
    }
    const endMin = Math.floor(Date.now() / 60000);
    const step = range === "60" ? 4 : 1;
    const pts: ChartPoint[] = [];
    for (let i = 15; i >= 0; i -= 1) {
      const m = endMin - i * step;
      let a = 0;
      let b = 0;
      for (let j = 0; j < step; j += 1) {
        const hit = bucketMap.get(m - j);
        if (hit) {
          a += hit.in;
          b += hit.out;
        }
      }
      const d = new Date(m * 60000);
      const label = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
      pts.push({ label, a, b });
    }
    return pts;
  }, [data?.Activity, range]);

  const hasActivity = chartData.some((p) => p.a > 0 || p.b > 0);
  const errorRate =
    ov && ov.total_requests > 0
      ? `${((ov.total_errors / ov.total_requests) * 100).toFixed(1)}%`
      : "0%";

  const handleBackup = () => {
    confirm({
      title: tr("创建数据库快照备份", "Create database backup"),
      description: tr(
        "将在数据库同目录写入权限为 0600 的快照备份，服务无需停机。",
        "Creates a 0600 snapshot copy beside the database without stopping the service.",
      ),
      confirmLabel: tr("立即备份", "Backup now"),
      onConfirm: async () => {
        await call("backup", { confirm: true });
        toast("success", tr("数据库快照已创建", "Snapshot backup created"));
        void refresh(true);
      },
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={tr("概览", "Overview")}
        description={tr(
          "实时运行状态、消息吞吐趋势、Bot 与后端连接摘要",
          "Live runtime health, message throughput, bot and backend summary",
        )}
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              iconStart={<DatabaseBackup />}
              onClick={handleBackup}
            >
              {tr("快照备份", "Backup")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              iconStart={<Settings />}
              onClick={() => setPage("settings")}
            >
              {tr("打开设置", "Settings")}
            </Button>
          </>
        }
      />

      {dataError && (
        <Notice
          tone="destructive"
          actions={
            <Button size="xs" variant="secondary" iconStart={<RefreshCw />} onClick={() => void refresh(false)}>
              {tr("重试", "Retry")}
            </Button>
          }
        >
          {tr("无法刷新运行状态：", "Failed to refresh metrics: ")}
          {dataError}
        </Notice>
      )}

      {data?.risk && (
        <Notice
          tone="warning"
          icon={<ShieldAlert className="size-4 shrink-0 text-warning-strong" />}
          actions={
            <Button size="xs" variant="secondary" onClick={() => setPage("verification")}>
              {tr("前往认证配置", "Review")}
            </Button>
          }
        >
          {tr(
            "当前启用了免认证绑定模式，无法证明 QQ 归属，存在身份冒用风险。",
            "Verification mode is set to none — QQ ownership cannot be proven.",
          )}
        </Notice>
      )}

      {(ov?.restart_pending || svc?.restart_pending) && (
        <Notice
          tone="warning"
          icon={<AlertTriangle className="size-4 shrink-0 text-warning-strong" />}
          actions={
            <Button size="xs" variant="secondary" onClick={() => setPage("settings")}>
              {tr("查看设置", "Open Settings")}
            </Button>
          }
        >
          {tr(
            "配置文件已有待重启生效的变更，当前运行指标仍反映启动时配置。",
            "Saved configuration changes are waiting for a Kasane restart to take effect.",
          )}
        </Notice>
      )}

      {/* 服务状态主卡片 */}
      <Panel className="overflow-hidden">
        <div className="flex flex-col gap-4 p-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-center gap-4">
            <div className="flex size-12 shrink-0 items-center justify-center rounded-2xl border border-brand/25 bg-brand-soft text-brand">
              <KasaneMark className="size-7" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold tracking-[-0.01em] text-foreground">
                  Kasane Relay Server
                </h2>
                <Badge
                  tone={
                    !ov
                      ? "neutral"
                      : ov.bots_enabled === 0
                        ? "brand"
                        : ov.bots_online === ov.bots_enabled
                          ? "success"
                          : "warning"
                  }
                  dot
                  pulse={Boolean(ov && ov.bots_enabled > 0 && ov.bots_online === ov.bots_enabled)}
                >
                  {!ov
                    ? tr("读取中", "Loading")
                    : ov.bots_enabled === 0
                      ? tr("仅管理台运行", "Admin UI active")
                      : ov.bots_online === ov.bots_enabled
                        ? tr("全部 Bot 在线", "All bots online")
                        : tr(`${ov.bots_online}/${ov.bots_enabled} Bot 在线`, `${ov.bots_online}/${ov.bots_enabled} bots online`)}
                </Badge>
                {svc && (
                  <Badge variant="outline" tone="neutral">
                    v{svc.version}
                  </Badge>
                )}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>
                  {tr("身份模式", "Identity")}:{" "}
                  <strong className="font-medium text-foreground">
                    {svc ? modeLabel(svc.identity_mode, locale) : "—"}
                  </strong>
                </span>
                <span>·</span>
                <span>
                  {tr("认证", "Verification")}:{" "}
                  <strong className="font-medium text-foreground">
                    {svc ? verificationLabel(svc.verification, locale) : "—"}
                  </strong>
                </span>
                <span>·</span>
                <span className="font-mono">
                  {svc ? `${svc.os}/${svc.arch}` : "—"}
                </span>
                <span>·</span>
                <span>
                  {tr("数据库", "DB")}:{" "}
                  <strong className="font-mono font-medium text-foreground">
                    {formatBytes(ov?.db_size_bytes ?? svc?.db_size_bytes)}
                  </strong>
                </span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center justify-between gap-5 rounded-xl border border-border bg-muted/55 px-4 py-3 lg:flex-col lg:items-end lg:gap-1">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Clock className="size-3.5" aria-hidden="true" />
              <span>{tr("运行时长", "Uptime")}</span>
            </div>
            <p className="font-mono text-2xl leading-8 font-semibold tracking-[-0.02em] text-foreground tabular-nums">
              {ov ? formatDuration(liveUptime) : "—"}
            </p>
          </div>
        </div>
      </Panel>

      {/* 核心指标 */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <KpiCard
          loading={loading}
          label={tr("Bot 在线", "Bots online")}
          value={ov ? `${ov.bots_online} / ${ov.bots_enabled}` : "—"}
          sub={ov ? tr(`已配置 ${ov.bots_configured} 个实例`, `${ov.bots_configured} configured`) : undefined}
          icon={<Bot />}
          tone={ov && ov.bots_enabled > 0 && ov.bots_online === ov.bots_enabled ? "success" : "brand"}
        />
        <KpiCard
          loading={loading}
          label={tr("后端连接", "Backends")}
          value={ov ? `${ov.backends_connected} / ${ov.backends_enabled}` : "—"}
          sub={tr("活跃连接 / 已启用", "Connected / enabled")}
          icon={<Cable />}
          tone={ov && ov.backends_connected > 0 ? "success" : "neutral"}
        />
        <KpiCard
          loading={loading}
          label={tr("已绑定用户", "Bound users")}
          value={ov ? formatNumber(ov.bound) : "—"}
          sub={ov ? tr(`虚拟用户 ${formatNumber(ov.virtual)}`, `${formatNumber(ov.virtual)} virtual`) : undefined}
          icon={<Users />}
          tone="brand"
        />
        <KpiCard
          loading={loading}
          label={tr("消息吞吐", "Throughput")}
          value={ov ? `${formatNumber(ov.messages_min)} / min` : "—"}
          sub={
            ov
              ? tr(
                  `入 ${formatNumber(ov.messages_in_total)} · 出 ${formatNumber(ov.messages_out_total)}`,
                  `In ${formatNumber(ov.messages_in_total)} · Out ${formatNumber(ov.messages_out_total)}`,
                )
              : undefined
          }
          icon={<MessageSquare />}
          tone="neutral"
        />
        <KpiCard
          loading={loading}
          label={tr("API 延迟", "API latency")}
          value={ov ? `${ov.avg_latency_ms} ms` : "—"}
          sub={
            ov
              ? tr(
                  `失败 ${ov.total_errors}/${ov.total_requests} (${errorRate})`,
                  `Errors ${ov.total_errors}/${ov.total_requests} (${errorRate})`,
                )
              : undefined
          }
          icon={<Activity />}
          tone={ov && ov.total_errors > 0 ? "warning" : "success"}
        />
      </div>

      {/* 吞吐趋势 + 服务连接摘要 */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
        <Panel>
          <PanelHeader
            title={tr("消息活动", "Message activity")}
            description={tr("基于数据库实际消息记录按分钟汇总", "Real inbound & outbound message counts from SQLite")}
            icon={<MessageSquare />}
            actions={
              <SegmentedControl
                size="xs"
                value={range}
                onChange={setRange}
                ariaLabel={tr("时间范围", "Time range")}
                options={[
                  { value: "15", label: tr("15 分钟", "15m") },
                  { value: "60", label: tr("1 小时", "1h") },
                ]}
              />
            }
          />
          <PanelBody className="flex flex-1 flex-col justify-center">
            {hasActivity ? (
              <AreaChart
                data={chartData}
                nameA={tr("入站", "Inbound")}
                nameB={tr("出站", "Outbound")}
                height={208}
              />
            ) : (
              <EmptyBlock
                icon={<MessageSquare />}
                title={tr("暂无近期消息流量", "No recent message traffic")}
                description={tr(
                  `最近 ${range} 分钟内数据库未记录到新的入站或出站消息。连接 QQ Bot 并收发消息后将自动绘制。`,
                  `No inbound or outbound messages recorded in the last ${range} minutes.`,
                )}
                className="py-10"
              />
            )}
          </PanelBody>
          <PanelFooter>
            <span>
              {tr("消息保留策略", "Cache TTL")}:{" "}
              {svc ? `${Math.round(svc.message_cache_ttl_seconds / 3600)}h` : "—"} ·{" "}
              {svc?.record_content
                ? tr("已开启正文记录", "Body recording ON")
                : tr("仅记录元数据", "Metadata only")}
            </span>
            <button
              type="button"
              onClick={() => setPage("messages")}
              className="inline-flex cursor-pointer items-center gap-1 text-brand-strong hover:underline"
            >
              {tr("查看记录", "Inspect")}
              <ArrowRight className="size-3" />
            </button>
          </PanelFooter>
        </Panel>

        <Panel>
          <PanelHeader
            title={tr("运行实例", "Active instances")}
            description={tr("当前已启用的 Bot 与后端连接", "Enabled bots and OneBot backends")}
            icon={<Cable />}
            actions={
              <Button variant="ghost" size="xs" iconEnd={<ArrowRight />} onClick={() => setPage("bots")}>
                {tr("管理", "Manage")}
              </Button>
            }
          />
          <PanelBody className="flex flex-col gap-2">
            {bots.length === 0 && backends.length === 0 ? (
              <EmptyBlock
                icon={<Bot />}
                title={tr("当前无运行中 Bot", "No active bots")}
                description={tr(
                  "你可以在「Bot」页面新增或启用实例，并配置对应的 OneBot 后端连接。",
                  "Create or enable a bot instance in Bots and attach OneBot backends.",
                )}
                actions={
                  <Button variant="secondary" size="sm" onClick={() => setPage("bots")}>
                    {tr("前往 Bot 页", "Go to Bots")}
                  </Button>
                }
                className="py-8"
              />
            ) : (
              <>
                {bots.map((b) => (
                  <div
                    key={b.bot}
                    onClick={() => setPage("bots")}
                    className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-border bg-muted/45 px-3 py-2.5 transition-colors hover:border-border-strong hover:bg-accent/50"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <BotAvatar
                        botId={b.bot}
                        name={b.username || b.bot}
                        hasAvatar={b.has_avatar}
                        avatarRev={b.avatar_rev}
                        online={b.online}
                        enabled
                        size="sm"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[13px] font-medium text-foreground">
                            {b.username || b.bot}
                          </span>
                          <Badge tone={b.online ? "success" : "destructive"} size="xs" dot>
                            {b.online ? tr("在线", "Online") : tr("离线", "Offline")}
                          </Badge>
                        </div>
                        <p className="truncate font-mono text-[11px] text-muted-foreground">
                          {b.transport} · {b.events} {tr("事件", "events")} · {b.avg_ms} ms
                        </p>
                      </div>
                    </div>
                    <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" />
                  </div>
                ))}
                {backends.slice(0, 4).map((be) => (
                  <div
                    key={`${be.bot}:${be.backend}`}
                    onClick={() => setPage("backends")}
                    className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2 transition-colors hover:border-border-strong hover:bg-accent/40"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-xs font-medium text-foreground">
                          {be.bot} / {be.backend}
                        </span>
                        <Badge tone={be.connections > 0 ? "success" : "neutral"} size="xs" dot>
                          {be.connections > 0
                            ? `${be.connections} ${tr("已连", "live")}`
                            : tr("等待连接", "idle")}
                        </Badge>
                      </div>
                      <p className="truncate font-mono text-[11px] text-muted-foreground">
                        {backendTypeLabel(be.type, locale)} · {be.url_preview || be.listen || "—"}
                      </p>
                    </div>
                    {be.errors > 0 && (
                      <Badge tone="destructive" size="xs">
                        {be.errors} err
                      </Badge>
                    )}
                  </div>
                ))}
              </>
            )}
          </PanelBody>
        </Panel>
      </div>

      {/* 最近活动 + 快捷入口 */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Panel>
          <PanelHeader
            title={tr("最近管理活动", "Recent activity")}
            description={tr("来自审计表的最新操作记录", "Latest admin audit trail entries")}
            icon={<ScrollText />}
            actions={
              <Button variant="ghost" size="xs" iconEnd={<ArrowRight />} onClick={() => setPage("logs")}>
                {tr("查看全部", "View logs")}
              </Button>
            }
          />
          <PanelBody flush>
            {logs.length === 0 ? (
              <EmptyBlock
                icon={<ScrollText />}
                title={tr("暂无审计记录", "No audit entries yet")}
                description={tr("配置保存、绑定审批、备份等管理操作会记录在此。", "Admin operations will appear here.")}
                className="py-8"
              />
            ) : (
              <ul className="divide-y divide-border">
                {logs.slice(0, 7).map((entry, idx) => (
                  <li
                    key={`${entry.time}-${entry.action}-${idx}`}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="size-1.5 shrink-0 rounded-full bg-brand" aria-hidden="true" />
                      <span className="truncate font-medium text-foreground">
                        {auditActionLabel(entry.action, locale)}
                      </span>
                      {entry.id > 0 && (
                        <Badge variant="outline" size="xs">
                          #{entry.id}
                        </Badge>
                      )}
                    </div>
                    <span
                      title={formatTimestamp(entry.time)}
                      className="shrink-0 font-mono text-[11px] text-muted-foreground"
                    >
                      {formatRelative(entry.time, locale)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </PanelBody>
        </Panel>

        <Panel>
          <PanelHeader
            title={tr("快速操作", "Quick actions")}
            description={tr("常用运维入口", "Common management shortcuts")}
            icon={<ShieldCheck />}
          />
          <PanelBody className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {[
              {
                icon: <Bot className="size-4 text-brand-strong" />,
                title: tr("Bot 实例", "Bots"),
                desc: tr("启停、刷新认证与新增实例", "Status, refresh & create"),
                onClick: () => setPage("bots"),
              },
              {
                icon: <Cable className="size-4 text-brand-strong" />,
                title: tr("后端连接", "Backends"),
                desc: tr("编辑 OneBot 路由与权限", "Routes & permissions"),
                onClick: () => setPage("backends"),
              },
              {
                icon: <Users className="size-4 text-brand-strong" />,
                title: tr("身份审批", "Identities"),
                desc: tr("查看映射、审批与解绑", "Mappings & approvals"),
                onClick: () => setPage("identities"),
              },
              {
                icon: <ShieldCheck className="size-4 text-brand-strong" />,
                title: tr("认证与 SMTP", "Verification"),
                desc: tr("测试邮件与调整限流", "SMTP test & limits"),
                onClick: () => setPage("verification"),
              },
              {
                icon: <ScrollText className="size-4 text-brand-strong" />,
                title: tr("实时日志", "Live logs"),
                desc: tr("排查 tracing 运行事件", "Inspect tracing stream"),
                onClick: () => setPage("logs"),
              },
              {
                icon: <DatabaseBackup className="size-4 text-brand-strong" />,
                title: tr("数据库备份", "DB backup"),
                desc: tr("立即创建 0600 快照", "Create 0600 snapshot"),
                onClick: handleBackup,
              },
            ].map((item, i) => (
              <button
                key={i}
                type="button"
                onClick={item.onClick}
                className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border bg-muted/40 p-3 text-left transition-[border-color,background-color,transform] duration-150 hover:border-brand/35 hover:bg-accent/60 active:scale-[0.99]"
              >
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-card">
                  {item.icon}
                </span>
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium text-foreground">{item.title}</span>
                  <span className="mt-0.5 block text-[11.5px] leading-4 text-muted-foreground">
                    {item.desc}
                  </span>
                </span>
              </button>
            ))}
          </PanelBody>
        </Panel>
      </div>
    </div>
  );
}
