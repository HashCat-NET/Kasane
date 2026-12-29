// 群组映射与群级身份策略页面。
//
// 展示已发现群组的虚拟群 ID、最近活跃时间、成员/消息统计，并支持原地覆写群级绑定模式（立即热重载）。
import {
  Clock,
  MessageSquare,
  RefreshCw,
  Search,
  Users,
  UsersRound,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Select } from "@/components/ui/controls";
import {
  Badge,
  Button,
  EmptyBlock,
  PageHeader,
  Panel,
  PanelBody,
  PanelFooter,
  Skeleton,
} from "@/components/ui/primitives";
import { formatRelative, formatTimestamp } from "@/lib/format";
import { modeLabel } from "@/lib/i18n";
import { useApp } from "@/lib/store";
import type { ConfigSaveResponse, GroupRow, IdentityMode } from "@/lib/types";

export function GroupsPage() {
  const { call, config, applyConfigResponse, confirm, toast, locale, tr } = useApp();
  const [rows, setRows] = useState<GroupRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");

  const fetchGroups = useCallback(async () => {
    setLoading(true);
    try {
      const res = await call<{ rows: GroupRow[] }>("groups");
      setRows(res.rows ?? []);
    } catch (err) {
      toast("destructive", tr("读取群组列表失败", "Failed to load groups"), err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [call, toast, tr]);

  useEffect(() => {
    void fetchGroups();
  }, [fetchGroups]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) =>
      `${r.group_id} ${r.app} ${r.bot_id ?? ""} ${r.effective_mode}`.toLowerCase().includes(q),
    );
  }, [query, rows]);

  const updateMode = (row: GroupRow, nextMode: IdentityMode) => {
    if (!config || nextMode === row.override_mode) return;
    confirm({
      title: tr(`更改群 ${row.group_id} 身份策略`, `Update policy for group ${row.group_id}`),
      description: tr(
        `将该群的绑定策略调整为「${modeLabel(nextMode, locale)}」。保存前将自动备份原配置并立即热生效。`,
        `Sets group policy to "${modeLabel(nextMode, locale)}". Backed up and applied live immediately.`,
      ),
      confirmLabel: tr("保存策略", "Save policy"),
      onConfirm: async () => {
        const res = await call<ConfigSaveResponse>("group_mode_set", {
          confirm: true,
          revision: config.revision,
          app: row.app,
          group_id: row.group_id,
          mode: nextMode,
        });
        if (res.error) {
          toast("destructive", tr("保存失败", "Save failed"), res.error);
          return;
        }
        applyConfigResponse(res);
        toast("success", tr("群策略已保存并即时生效", "Policy saved & applied live"));
        void fetchGroups();
      },
    });
  };

  const modeTone = (m: string) =>
    m === "required" ? "warning" : m === "disabled" ? "neutral" : "brand";

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={tr("群组", "Groups")}
        description={tr(
          "查看群号映射、近期活跃度、成员数并配置群级身份绑定策略",
          "Inspect mapped group IDs, activity metrics and per-group identity overrides",
        )}
        actions={
          <Button variant="secondary" size="sm" iconStart={<RefreshCw />} onClick={() => void fetchGroups()}>
            {tr("刷新", "Refresh")}
          </Button>
        }
      />

      <Panel>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-3.5">
          <div className="relative w-full sm:max-w-sm">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tr("搜索群 ID、Bot 或 AppID…", "Search group ID, bot or AppID…")}
              className="h-9 w-full rounded-lg border border-input bg-background ps-9 pe-3 text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus:border-brand focus:ring-2 focus:ring-ring"
            />
          </div>
          <span className="text-xs text-muted-foreground">
            {tr(`共 ${filtered.length} 个群组`, `${filtered.length} groups`)}
          </span>
        </div>

        <PanelBody flush>
          {loading && !rows.length ? (
            <div className="flex flex-col gap-2 p-4">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-14 w-full" />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <EmptyBlock
              icon={<UsersRound />}
              title={tr("暂无群组映射记录", "No mapped groups yet")}
              description={tr(
                "Bot 在群聊内收到事件后，Kasane 会自动分配稳定的 OneBot 群号。",
                "Kasane automatically allocates persistent OneBot group IDs when group events arrive.",
              )}
            />
          ) : (
            <div className="grid grid-cols-1 gap-3 p-4 lg:grid-cols-2">
              {filtered.map((row) => (
                <div
                  key={`${row.app}:${row.group_id}`}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-muted/30 p-3.5 transition-colors hover:border-border-strong"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-semibold text-foreground">
                          {row.group_id}
                        </span>
                        <Badge tone={modeTone(row.effective_mode)} size="xs" dot>
                          {modeLabel(row.effective_mode, locale)}
                        </Badge>
                        {row.override_mode !== "inherit" && (
                          <Badge variant="outline" size="xs">
                            {tr("群级覆写", "Override")}
                          </Badge>
                        )}
                      </div>
                      <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                        {row.bot_id ? `${row.bot_id} · ` : ""}AppID {row.app}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      <Users className="size-3.5" />
                      {row.member_count} {tr("成员记录", "members")}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <MessageSquare className="size-3.5" />
                      {row.msg_count} {tr("消息", "msgs")}
                    </span>
                    <span className="inline-flex items-center gap-1" title={formatTimestamp(row.seen)}>
                      <Clock className="size-3.5" />
                      {formatRelative(row.seen, locale)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-3 border-t border-border pt-2.5">
                    <span className="text-xs text-muted-foreground">
                      {tr("群级身份策略", "Group policy")}
                    </span>
                    <Select
                      size="sm"
                      disabled={!config || !row.bot_id}
                      value={row.override_mode}
                      onChange={(v) => updateMode(row, v as IdentityMode)}
                      className="w-40"
                      options={[
                        { value: "inherit", label: tr("继承 Bot / 全局", "Inherit") },
                        { value: "optional", label: tr("可选绑定", "Optional") },
                        { value: "required", label: tr("强制绑定", "Required") },
                        { value: "disabled", label: tr("禁用绑定", "Disabled") },
                      ]}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </PanelBody>
        <PanelFooter>
          <span>{tr("最多显示最近活跃的 500 个群组", "Showing up to 500 most active groups")}</span>
          <span>{tr("修改群策略保存后即时生效", "Policy overrides apply live immediately")}</span>
        </PanelFooter>
      </Panel>
    </div>
  );
}
