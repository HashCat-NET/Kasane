// 消息转换记录查看页面。
//
// 按方向（入站/出站）、状态与关键字分页检索消息元数据及投递次数；
// 尊重后端 record_content 隐私开关，默认仅显示脱敏后的官方消息 ID 尾号。
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  MessageSquare,
  RefreshCw,
  Search,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { SegmentedControl, Select } from "@/components/ui/controls";
import { Drawer } from "@/components/ui/overlays";
import {
  Badge,
  Button,
  DefinitionList,
  EmptyBlock,
  Notice,
  PageHeader,
  Panel,
  PanelBody,
  PanelFooter,
  Skeleton,
} from "@/components/ui/primitives";
import { formatTimestamp } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { MessageRow, MessagesResponse } from "@/lib/types";

const PAGE_SIZE = 40;

export function MessagesPage() {
  const { call, toast, tr } = useApp();
  const [query, setQuery] = useState("");
  const [direction, setDirection] = useState<"all" | "in" | "out">("all");
  const [status, setStatus] = useState<"all" | "active" | "deleted">("all");
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [resp, setResp] = useState<MessagesResponse | null>(null);
  const [selected, setSelected] = useState<MessageRow | null>(null);

  const fetchList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await call<MessagesResponse>("messages", {
        q: query,
        direction,
        status,
        offset,
        limit: PAGE_SIZE,
      });
      setResp(res);
    } catch (err) {
      toast("destructive", tr("读取消息记录失败", "Failed to load messages"), err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [call, direction, offset, query, status, toast, tr]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchList();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [fetchList]);

  const rows = resp?.rows ?? [];
  const total = resp?.total ?? 0;
  const recordContent = Boolean(resp?.record_content);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={tr("消息", "Messages")}
        description={tr(
          "查看入站与出站 OneBot 消息转换元数据、官方 ID 脱敏及回复序号",
          "Inspect inbound & outbound message conversion metadata and reply sequences",
        )}
        actions={
          <Button variant="secondary" size="sm" iconStart={<RefreshCw />} onClick={() => void fetchList()}>
            {tr("刷新", "Refresh")}
          </Button>
        }
      />

      {resp && !recordContent && (
        <Notice tone="info">
          {tr(
            "当前配置未启用正文记录（默认隐私策略），列表仅展示元数据与脱敏后的官方消息 ID。",
            "Message body recording is disabled (privacy default). Only metadata and redacted official IDs are stored.",
          )}
        </Notice>
      )}

      <Panel>
        <div className="flex flex-col gap-3 border-b border-border p-3.5 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative flex-1 lg:max-w-sm">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setOffset(0);
              }}
              placeholder={tr("搜索消息 ID、群 ID 或官方后缀…", "Search message ID, group ID or suffix…")}
              className="h-9 w-full rounded-lg border border-input bg-background ps-9 pe-3 text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus:border-brand focus:ring-2 focus:ring-ring"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              value={direction}
              onChange={(v) => {
                setDirection(v);
                setOffset(0);
              }}
              options={[
                { value: "all", label: tr("全部方向", "All") },
                { value: "in", label: tr("入站", "Inbound") },
                { value: "out", label: tr("出站", "Outbound") },
              ]}
            />
            <Select
              size="sm"
              className="w-28"
              value={status}
              onChange={(v) => {
                setStatus(v as "all" | "active" | "deleted");
                setOffset(0);
              }}
              options={[
                { value: "all", label: tr("全部状态", "All states") },
                { value: "active", label: tr("正常", "Active") },
                { value: "deleted", label: tr("已撤回", "Deleted") },
              ]}
            />
          </div>
        </div>

        <PanelBody flush>
          {loading && !resp ? (
            <div className="flex flex-col gap-2 p-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-11 w-full" />
              ))}
            </div>
          ) : rows.length === 0 ? (
            <EmptyBlock
              icon={<MessageSquare />}
              title={tr("没有匹配的消息记录", "No matching messages")}
              description={tr("当有入站或出站消息经过 Kasane 转换时会记录在此。", "Converted messages will appear here.")}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[740px] border-collapse text-left text-[13px]">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground">
                    <th className="px-4 py-2.5">{tr("方向", "Direction")}</th>
                    <th className="px-4 py-2.5">OneBot ID</th>
                    <th className="px-4 py-2.5">{tr("会话", "Scope")}</th>
                    <th className="px-4 py-2.5">{tr("官方 ID", "Official ID")}</th>
                    <th className="px-4 py-2.5">{tr("回复序号", "Seq")}</th>
                    <th className="px-4 py-2.5">{tr("投递", "Deliveries")}</th>
                    <th className="px-4 py-2.5">{tr("时间", "Time")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((m) => {
                    const isIn = m.direction === "in";
                    const deleted = Boolean(m.deleted);
                    return (
                      <tr
                        key={m.id}
                        onClick={() => setSelected(m)}
                        className="cursor-pointer transition-colors hover:bg-muted/40"
                      >
                        <td className="px-4 py-2.5">
                          <Badge tone={isIn ? "brand" : "success"} size="xs">
                            {isIn ? (
                              <ArrowDownLeft className="size-3" />
                            ) : (
                              <ArrowUpRight className="size-3" />
                            )}
                            {isIn ? tr("入站", "Inbound") : tr("出站", "Outbound")}
                          </Badge>
                          {deleted && (
                            <Badge tone="destructive" size="xs" className="ms-1.5">
                              {tr("撤回", "Deleted")}
                            </Badge>
                          )}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs font-medium text-foreground">
                          #{m.id}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground">
                          {m.group_id > 0 ? `Group ${m.group_id}` : tr("私聊", "Private")}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs text-foreground">
                          {m.official}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground tabular-nums">
                          {m.seq}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground tabular-nums">
                          {m.deliveries ?? 0}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[11.5px] text-muted-foreground">
                          {formatTimestamp(m.time)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </PanelBody>

        <PanelFooter>
          <span>
            {tr(`共 ${total} 条记录`, `${total} records`)}
            {total > 0 && ` · ${offset + 1}–${Math.min(offset + PAGE_SIZE, total)}`}
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              variant="secondary"
              disabled={offset === 0}
              iconStart={<ChevronLeft />}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            >
              {tr("上一页", "Prev")}
            </Button>
            <Button
              size="xs"
              variant="secondary"
              disabled={offset + PAGE_SIZE >= total}
              iconEnd={<ChevronRight />}
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              {tr("下一页", "Next")}
            </Button>
          </div>
        </PanelFooter>
      </Panel>

      <Drawer
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={selected ? `${tr("消息详情", "Message")} #${selected.id}` : ""}
        subtitle={selected ? formatTimestamp(selected.time) : undefined}
      >
        {selected && (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap gap-2">
              <Badge tone={selected.direction === "in" ? "brand" : "success"}>
                {selected.direction === "in" ? tr("入站消息", "Inbound") : tr("出站消息", "Outbound")}
              </Badge>
              {Boolean(selected.deleted) && (
                <Badge tone="destructive">{tr("已撤回 / 删除", "Deleted")}</Badge>
              )}
            </div>
            <Panel>
              <PanelBody>
                <DefinitionList
                  items={[
                    ["OneBot ID", <span className="font-mono">{selected.id}</span>],
                    ["AppID", <span className="font-mono">{selected.app}</span>],
                    [
                      tr("会话范围", "Scope"),
                      <span className="font-mono">
                        {selected.group_id > 0 ? `Group ${selected.group_id}` : tr("私聊 (C2C)", "Private (C2C)")}
                      </span>,
                    ],
                    [tr("官方 ID（脱敏）", "Official ID"), <span className="font-mono">{selected.official}</span>],
                    [tr("回复序号", "Reply seq"), <span className="font-mono">{selected.seq}</span>],
                    [tr("已投递后端数", "Deliveries"), String(selected.deliveries ?? 0)],
                    [tr("记录时间", "Timestamp"), <span className="font-mono text-xs">{formatTimestamp(selected.time)}</span>],
                  ]}
                />
              </PanelBody>
            </Panel>
            <Panel>
              <PanelBody>
                <p className="mb-2 text-xs font-semibold text-muted-foreground uppercase">
                  {tr("消息正文", "Body preview")}
                </p>
                {selected.has_body && selected.body_preview ? (
                  <pre className="max-h-64 overflow-auto rounded-lg border border-border bg-code-bg p-3 font-mono text-xs leading-5 whitespace-pre-wrap break-all text-foreground">
                    {selected.body_preview}
                  </pre>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {recordContent
                      ? tr("该条记录未包含正文内容。", "No body recorded for this entry.")
                      : tr("按当前配置未记录消息正文。", "Message body recording is disabled in Settings.")}
                  </p>
                )}
              </PanelBody>
            </Panel>
          </div>
        )}
      </Drawer>
    </div>
  );
}
