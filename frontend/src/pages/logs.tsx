// 实时运行日志与管理审计页面。
//
// 通过鉴权 SSE 流订阅后端有界 tracing 日志缓冲（敏感字段已在服务端脱敏），
// 支持暂停/继续、自动滚动、搜索、级别/模块筛选、导出及切换查看管理操作审计记录。
import {
  ArrowDownToLine,
  Download,
  History,
  Pause,
  Play,
  ScrollText,
  Search,
  Terminal,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Select } from "@/components/ui/controls";
import { Tabs } from "@/components/ui/overlays";
import {
  Badge,
  Button,
  EmptyBlock,
  IconButton,
  PageHeader,
  Panel,
  PanelBody,
  PanelFooter,
} from "@/components/ui/primitives";
import { streamLogs } from "@/lib/api";
import { downloadTextFile, formatTimestamp } from "@/lib/format";
import { auditActionLabel } from "@/lib/i18n";
import { useApp } from "@/lib/store";
import type { LogEntry, LogsResponse } from "@/lib/types";

const MAX_VIEW_LOGS = 1000;

function levelTone(level: string): "neutral" | "brand" | "success" | "warning" | "destructive" {
  switch (level.toLowerCase()) {
    case "error":
      return "destructive";
    case "warn":
    case "warning":
      return "warning";
    case "info":
      return "brand";
    default:
      return "neutral";
  }
}

export function LogsPage() {
  const { csrf, call, data, toast, locale, tr } = useApp();
  const [tab, setTab] = useState<"runtime" | "audit">("runtime");
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [targets, setTargets] = useState<string[]>([]);
  const [dropped, setDropped] = useState(0);
  const [streamState, setStreamState] = useState<"connecting" | "live" | "paused" | "error">("connecting");
  const [paused, setPaused] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [level, setLevel] = useState("all");
  const [target, setTarget] = useState("all");
  const [query, setQuery] = useState("");
  const [auditQuery, setAuditQuery] = useState("");
  const scrollerRef = useRef<HTMLDivElement>(null);

  const loadSnapshot = useCallback(async () => {
    try {
      const res = await call<LogsResponse>("logs", { after: 0, limit: 500 });
      setEntries(res.entries ?? []);
      setTargets(res.targets ?? []);
      setDropped(res.dropped ?? 0);
    } catch (err) {
      toast("destructive", tr("读取运行日志失败", "Failed to load logs"), err instanceof Error ? err.message : undefined);
    }
  }, [call, toast, tr]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  useEffect(() => {
    if (paused || !csrf) {
      setStreamState("paused");
      return;
    }
    const controller = new AbortController();
    let retryTimer: number | null = null;
    let disposed = false;

    const connect = async () => {
      setStreamState("connecting");
      try {
        setStreamState("live");
        await streamLogs(csrf, controller.signal, {
          onEntry: (entry) => {
            setEntries((prev) => {
              if (prev.length && prev[prev.length - 1].seq >= entry.seq) return prev;
              const next = [...prev, entry];
              return next.length > MAX_VIEW_LOGS ? next.slice(next.length - MAX_VIEW_LOGS) : next;
            });
            setTargets((prev) =>
              prev.includes(entry.target) ? prev : [...prev, entry.target].sort(),
            );
          },
          onLagged: (n) => setDropped((d) => d + n),
        });
      } catch {
        if (!disposed && !controller.signal.aborted) {
          setStreamState("error");
          retryTimer = window.setTimeout(() => void connect(), 2500);
        }
      }
    };
    void connect();

    return () => {
      disposed = true;
      controller.abort();
      if (retryTimer) window.clearTimeout(retryTimer);
    };
  }, [csrf, paused]);

  const filteredLogs = useMemo(() => {
    const q = query.trim().toLowerCase();
    const minRank =
      level === "error" ? 5 : level === "warn" ? 4 : level === "info" ? 3 : level === "debug" ? 2 : 0;
    const rankOf = (lv: string) =>
      lv === "error" ? 5 : lv === "warn" || lv === "warning" ? 4 : lv === "info" ? 3 : lv === "debug" ? 2 : 1;
    return entries.filter((e) => {
      if (minRank > 0 && rankOf(e.level) < minRank) return false;
      if (target !== "all" && e.target !== target) return false;
      if (q) {
        const hay = `${e.level} ${e.target} ${e.message} ${JSON.stringify(e.fields ?? {})}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [entries, level, query, target]);

  useEffect(() => {
    if (autoScroll && tab === "runtime" && scrollerRef.current) {
      scrollerRef.current.scrollTop = scrollerRef.current.scrollHeight;
    }
  }, [autoScroll, filteredLogs.length, tab]);

  const auditRows = useMemo(() => {
    const q = auditQuery.trim().toLowerCase();
    const list = data?.Logs ?? [];
    if (!q) return list;
    return list.filter((r) =>
      `${r.action} ${auditActionLabel(r.action, locale)} ${r.id}`.toLowerCase().includes(q),
    );
  }, [auditQuery, data?.Logs, locale]);

  const exportRuntime = () => {
    const lines = filteredLogs.map((e) => JSON.stringify(e)).join("\n");
    downloadTextFile(`kasane-logs-${Date.now()}.jsonl`, lines, "application/x-ndjson");
    toast("success", tr("已导出运行日志", "Exported runtime logs"));
  };

  const exportAudit = () => {
    const lines = auditRows.map((r) => JSON.stringify(r)).join("\n");
    downloadTextFile(`kasane-audit-${Date.now()}.jsonl`, lines, "application/x-ndjson");
    toast("success", tr("已导出审计记录", "Exported audit trail"));
  };

  const stateBadge =
    streamState === "live" ? (
      <Badge tone="success" size="xs" dot pulse>
        {tr("实时流", "Live")}
      </Badge>
    ) : streamState === "paused" ? (
      <Badge tone="warning" size="xs" dot>
        {tr("已暂停", "Paused")}
      </Badge>
    ) : streamState === "error" ? (
      <Badge tone="destructive" size="xs" dot>
        {tr("重连中", "Reconnecting")}
      </Badge>
    ) : (
      <Badge tone="neutral" size="xs" dot>
        {tr("连接中", "Connecting")}
      </Badge>
    );

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={tr("日志", "Logs")}
        description={tr(
          "查看真实 tracing 运行事件流与管理操作审计记录（敏感字段自动脱敏）",
          "Live tracing event stream and admin audit trail (sensitive fields auto-redacted)",
        )}
        actions={
          tab === "runtime" ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                iconStart={paused ? <Play /> : <Pause />}
                onClick={() => setPaused((p) => !p)}
              >
                {paused ? tr("恢复", "Resume") : tr("暂停", "Pause")}
              </Button>
              <Button
                variant={autoScroll ? "primary" : "secondary"}
                size="sm"
                iconStart={<ArrowDownToLine />}
                onClick={() => setAutoScroll((v) => !v)}
              >
                {tr("自动滚动", "Follow")}
              </Button>
              <Button variant="secondary" size="sm" iconStart={<Download />} onClick={exportRuntime}>
                {tr("导出", "Export")}
              </Button>
            </>
          ) : (
            <Button variant="secondary" size="sm" iconStart={<Download />} onClick={exportAudit}>
              {tr("导出", "Export")}
            </Button>
          )
        }
      />

      <Tabs
        active={tab}
        onChange={setTab}
        items={[
          {
            id: "runtime",
            label: tr("运行日志", "Runtime tracing"),
            count: entries.length,
            icon: <Terminal />,
          },
          {
            id: "audit",
            label: tr("审计记录", "Audit trail"),
            count: data?.Logs?.length ?? 0,
            icon: <History />,
          },
        ]}
      />

      {tab === "runtime" ? (
        <Panel>
          <div className="flex flex-col gap-2.5 border-b border-border p-3.5 lg:flex-row lg:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={tr("搜索日志消息、模块或字段…", "Filter by message, module or field…")}
                className="h-8 w-full rounded-lg border border-input bg-background ps-9 pe-3 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-brand focus:ring-2 focus:ring-ring"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {stateBadge}
              <Select
                size="sm"
                className="w-28"
                value={level}
                onChange={setLevel}
                options={[
                  { value: "all", label: tr("全部级别", "All levels") },
                  { value: "debug", label: "DEBUG+" },
                  { value: "info", label: "INFO+" },
                  { value: "warn", label: "WARN+" },
                  { value: "error", label: "ERROR" },
                ]}
              />
              <Select
                size="sm"
                className="w-40"
                value={target}
                onChange={setTarget}
                options={[
                  { value: "all", label: tr("全部模块", "All modules") },
                  ...targets.map((tg) => ({ value: tg, label: tg })),
                ]}
              />
              <IconButton
                aria-label={tr("清空当前视图", "Clear view")}
                size="sm"
                className="size-8"
                onClick={() => setEntries([])}
              >
                <Trash2 className="size-3.5" />
              </IconButton>
            </div>
          </div>

          <div
            ref={scrollerRef}
            className="h-[min(60vh,560px)] overflow-auto bg-code-bg p-2 font-mono text-[12px] leading-5"
          >
            {filteredLogs.length === 0 ? (
              <EmptyBlock
                icon={<Terminal />}
                title={tr("暂无匹配的运行日志", "No runtime log entries")}
                description={tr(
                  "此终端直接接入后端 tracing 层（内存环形缓冲上限 1000 条），不会伪造日志。",
                  "Connected directly to the Rust tracing layer (1000-entry ring buffer). No synthetic logs.",
                )}
              />
            ) : (
              filteredLogs.map((e) => (
                <div
                  key={e.seq}
                  className="grid grid-cols-[72px_58px_minmax(0,1fr)] items-baseline gap-2 rounded-md px-2 py-1 hover:bg-white/[0.04]"
                >
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {formatTimestamp(e.ts, false)}
                  </span>
                  <span>
                    <Badge tone={levelTone(e.level)} size="xs" className="px-1.5 font-mono uppercase">
                      {e.level}
                    </Badge>
                  </span>
                  <div className="min-w-0 break-all">
                    <span className="me-2 text-[11px] text-brand-light">{e.target}</span>
                    <span className="text-foreground">{e.message || "—"}</span>
                    {e.fields && Object.keys(e.fields).length > 0 && (
                      <span className="ms-2 text-[11px] text-muted-foreground">
                        {Object.entries(e.fields)
                          .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
                          .join(" ")}
                      </span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          <PanelFooter>
            <span>
              {tr(`显示 ${filteredLogs.length} / ${entries.length} 条`, `Showing ${filteredLogs.length} / ${entries.length}`)}
              {dropped > 0 && ` · ${tr(`已丢弃旧日志 ${dropped}`, `${dropped} dropped`)}`}
            </span>
            <span>{tr("环形缓冲上限 1000 条 · 鉴权 SSE 流", "1000-entry buffer · Authenticated SSE")}</span>
          </PanelFooter>
        </Panel>
      ) : (
        <Panel>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-3.5">
            <div className="relative w-full sm:max-w-sm">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                value={auditQuery}
                onChange={(e) => setAuditQuery(e.target.value)}
                placeholder={tr("搜索审计动作或对象编号…", "Search action or target ID…")}
                className="h-8 w-full rounded-lg border border-input bg-background ps-9 pe-3 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-brand focus:ring-2 focus:ring-ring"
              />
            </div>
            <span className="text-xs text-muted-foreground">
              {tr(`最近 ${auditRows.length} 条`, `${auditRows.length} entries`)}
            </span>
          </div>
          <PanelBody flush>
            {auditRows.length === 0 ? (
              <EmptyBlock
                icon={<ScrollText />}
                title={tr("暂无审计记录", "No audit records")}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[540px] border-collapse text-left text-[13px]">
                  <thead>
                    <tr className="border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground">
                      <th className="px-4 py-2.5">{tr("时间", "Time")}</th>
                      <th className="px-4 py-2.5">{tr("操作", "Action")}</th>
                      <th className="px-4 py-2.5">{tr("标识", "Raw key")}</th>
                      <th className="px-4 py-2.5">{tr("目标 ID", "Target ID")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {auditRows.map((r, i) => (
                      <tr key={`${r.time}-${r.action}-${i}`} className="hover:bg-muted/35">
                        <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground">
                          {formatTimestamp(r.time)}
                        </td>
                        <td className="px-4 py-2.5 font-medium text-foreground">
                          {auditActionLabel(r.action, locale)}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground">
                          {r.action}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground">
                          {r.id > 0 ? `#${r.id}` : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </PanelBody>
        </Panel>
      )}
    </div>
  );
}
