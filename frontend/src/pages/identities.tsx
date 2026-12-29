// 虚拟身份与绑定管理页面。
//
// 支持服务端搜索、状态筛选、分页与详情抽屉查看，并提供审批绑定、解绑和虚拟 ID 迁移操作
// （危险操作统一通过 ConfirmDialog 二次确认）。
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  RefreshCw,
  Search,
  Shuffle,
  Unlink,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { SegmentedControl } from "@/components/ui/controls";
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
import { copyText, formatTimestamp } from "@/lib/format";
import { methodLabel } from "@/lib/i18n";
import { useApp } from "@/lib/store";
import type { IdentitiesResponse, IdentityDetail, IdentityRow } from "@/lib/types";

type StatusFilter = "all" | "bound" | "virtual" | "verified" | "pending";
const PAGE_SIZE = 30;

export function IdentitiesPage() {
  const { call, confirm, toast, refresh, locale, tr } = useApp();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [resp, setResp] = useState<IdentitiesResponse | null>(null);
  const [detail, setDetail] = useState<IdentityDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const fetchList = useCallback(
    async (opts?: { q?: string; s?: StatusFilter; off?: number }) => {
      setLoading(true);
      try {
        const res = await call<IdentitiesResponse>("identities", {
          q: opts?.q ?? query,
          status: opts?.s ?? status,
          offset: opts?.off ?? offset,
          limit: PAGE_SIZE,
        });
        setResp(res);
      } catch (err) {
        toast("destructive", tr("读取身份列表失败", "Failed to load identities"), err instanceof Error ? err.message : undefined);
      } finally {
        setLoading(false);
      }
    },
    [call, offset, query, status, toast, tr],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchList({ q: query, s: status, off: offset });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [fetchList, offset, query, status]);

  const openDetail = async (row: IdentityRow) => {
    setDrawerOpen(true);
    setDetail(null);
    setDetailLoading(true);
    try {
      const res = await call<IdentityDetail>("identity_detail", { id: row.id });
      setDetail(res);
    } catch (err) {
      toast("destructive", tr("无法获取用户详情", "Failed to load detail"), err instanceof Error ? err.message : undefined);
    } finally {
      setDetailLoading(false);
    }
  };

  const act = (op: "approve" | "unbind" | "migrate", row: IdentityRow) => {
    const meta = {
      approve: {
        title: tr(`批准绑定 #${row.id}`, `Approve binding #${row.id}`),
        desc: tr(
          `将把待审批的脱敏 QQ ${row.pending ?? "—"} 正式绑定至该用户。`,
          `Binds pending QQ ${row.pending ?? "—"} to this identity.`,
        ),
        label: tr("确认批准", "Approve"),
        tone: "brand" as const,
        done: tr("已批准绑定", "Binding approved"),
      },
      unbind: {
        title: tr(`解绑身份 #${row.id}`, `Unbind identity #${row.id}`),
        desc: tr(
          `移除 ${row.qq ?? "—"} 与虚拟号 ${row.virtual} 的关联，后续事件将回退到原虚拟号。`,
          `Detaches ${row.qq ?? "—"} from virtual ID ${row.virtual}. Future events revert to the virtual ID.`,
        ),
        label: tr("确认解绑", "Unbind"),
        tone: "destructive" as const,
        done: tr("已解绑", "Identity unbound"),
      },
      migrate: {
        title: tr(`迁移虚拟号 #${row.id}`, `Migrate virtual ID #${row.id}`),
        desc: tr(
          `为该用户重新分配全新的虚拟 ID，旧号码 ${row.virtual} 将永久作废不再复用。此操作不可逆。`,
          `Assigns a new virtual ID. Old ID ${row.virtual} is permanently retired and never reused.`,
        ),
        label: tr("确认迁移", "Migrate"),
        tone: "warning" as const,
        done: tr("虚拟号已迁移", "Virtual ID migrated"),
      },
    }[op];

    confirm({
      title: meta.title,
      description: meta.desc,
      tone: meta.tone,
      confirmLabel: meta.label,
      onConfirm: async () => {
        await call(op, { confirm: true, id: row.id });
        toast("success", meta.done);
        void fetchList();
        void refresh(true);
        if (detail?.id === row.id) {
          const updated = await call<IdentityDetail>("identity_detail", { id: row.id });
          setDetail(updated);
        }
      },
    });
  };

  const rows = resp?.rows ?? [];
  const total = resp?.total ?? 0;
  const verificationMode = resp?.verification ?? "qq_email";

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={tr("身份管理", "Identities")}
        description={tr(
          "管理持久化虚拟 ID、脱敏 QQ 绑定、审批待办与虚拟号迁移",
          "Search persistent virtual identities, review bindings and migrate IDs",
        )}
        actions={
          <Button variant="secondary" size="sm" iconStart={<RefreshCw />} onClick={() => void fetchList()}>
            {tr("刷新", "Refresh")}
          </Button>
        }
      />

      {/* 筛选工具栏 */}
      <Panel>
        <div className="flex flex-col gap-3 p-3.5 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative flex-1 lg:max-w-sm">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setOffset(0);
              }}
              placeholder={tr("搜索虚拟号、昵称、AppID 或脱敏 QQ…", "Search virtual ID, nickname, AppID…")}
              className="h-9 w-full rounded-lg border border-input bg-background ps-9 pe-3 text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus:border-brand focus:ring-2 focus:ring-ring"
            />
          </div>
          <div className="overflow-x-auto">
            <SegmentedControl
              value={status}
              onChange={(v) => {
                setStatus(v);
                setOffset(0);
              }}
              options={[
                { value: "all", label: tr("全部", "All") },
                { value: "bound", label: tr("已绑定", "Bound") },
                { value: "virtual", label: tr("仅虚拟号", "Virtual") },
                { value: "verified", label: tr("已认证", "Verified") },
                { value: "pending", label: tr("待处理", "Pending") },
              ]}
            />
          </div>
        </div>

        {/* 列表 */}
        <PanelBody flush className="border-t border-border">
          {loading && !resp ? (
            <div className="flex flex-col gap-2 p-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : rows.length === 0 ? (
            <EmptyBlock
              icon={<Users />}
              title={tr("没有符合条件的身份记录", "No matching identities")}
              description={tr("当 Bot 收到消息或产生绑定请求时，身份映射会自动写入数据库。", "Identities appear automatically when users interact with your bots.")}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[740px] border-collapse text-left text-[13px]">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground">
                    <th className="px-4 py-2.5">{tr("虚拟 ID", "Virtual ID")}</th>
                    <th className="px-4 py-2.5">{tr("脱敏 QQ", "Masked QQ")}</th>
                    <th className="px-4 py-2.5">{tr("状态", "Status")}</th>
                    <th className="px-4 py-2.5">{tr("绑定方式", "Method")}</th>
                    <th className="px-4 py-2.5">AppID</th>
                    <th className="px-4 py-2.5 text-right">{tr("操作", "Actions")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((row) => {
                    const isPendingActive =
                      Boolean(row.pending) &&
                      (row.expires ?? 0) > Math.floor(Date.now() / 1000);
                    return (
                      <tr
                        key={row.id}
                        onClick={() => void openDetail(row)}
                        className="cursor-pointer transition-colors hover:bg-muted/40"
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-medium text-foreground">
                              {row.virtual}
                            </span>
                            {row.nickname && (
                              <span className="max-w-[140px] truncate text-xs text-muted-foreground">
                                {row.nickname}
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[10.5px] text-muted-foreground">
                            #{row.id}
                          </div>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-foreground">
                          {row.qq ?? <span className="text-muted-foreground">—</span>}
                          {isPendingActive && (
                            <div className="mt-0.5 text-[10.5px] text-warning-strong">
                              {tr("待审", "Pending")}: {row.pending}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-1">
                            {row.verified ? (
                              <Badge tone="success" size="xs" dot>
                                {tr("已认证", "Verified")}
                              </Badge>
                            ) : row.qq ? (
                              <Badge tone="warning" size="xs" dot>
                                {tr("未认证", "Unverified")}
                              </Badge>
                            ) : (
                              <Badge tone="neutral" size="xs" dot>
                                {tr("虚拟身份", "Virtual")}
                              </Badge>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs text-secondary-foreground">
                          {methodLabel(row.method, locale)}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-muted-foreground">
                          {row.app}
                        </td>
                        <td
                          className="px-4 py-3 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1">
                            {isPendingActive && verificationMode === "admin" && (
                              <Button
                                size="xs"
                                variant="primary"
                                iconStart={<CheckCircle2 />}
                                onClick={() => act("approve", row)}
                              >
                                {tr("批准", "Approve")}
                              </Button>
                            )}
                            {row.qq && (
                              <Button
                                size="xs"
                                variant="danger"
                                iconStart={<Unlink />}
                                onClick={() => act("unbind", row)}
                              >
                                {tr("解绑", "Unbind")}
                              </Button>
                            )}
                            <Button
                              size="xs"
                              variant="secondary"
                              iconStart={<Shuffle />}
                              onClick={() => act("migrate", row)}
                            >
                              {tr("迁移", "Migrate")}
                            </Button>
                          </div>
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
            {tr(`共 ${total} 条记录`, `${total} identities`)}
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

      {/* 用户详情抽屉 */}
      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={detail ? `${tr("身份详情", "Identity")} #${detail.id}` : tr("身份详情", "Identity")}
        subtitle={detail ? `Virtual ID ${detail.virtual}` : undefined}
        footer={
          detail && (
            <>
              {detail.pending &&
                (detail.expires ?? 0) > Math.floor(Date.now() / 1000) &&
                verificationMode === "admin" && (
                  <Button
                    variant="primary"
                    size="sm"
                    iconStart={<CheckCircle2 />}
                    onClick={() => act("approve", detail)}
                  >
                    {tr("批准绑定", "Approve")}
                  </Button>
                )}
              {detail.qq && (
                <Button
                  variant="danger"
                  size="sm"
                  iconStart={<Unlink />}
                  onClick={() => act("unbind", detail)}
                >
                  {tr("解绑 QQ", "Unbind")}
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                iconStart={<Shuffle />}
                onClick={() => act("migrate", detail)}
              >
                {tr("迁移虚拟号", "Migrate ID")}
              </Button>
            </>
          )
        }
      >
        {detailLoading || !detail ? (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <Panel>
              <PanelBody>
                <DefinitionList
                  items={[
                    [tr("内部编号", "Internal ID"), <span className="font-mono">#{detail.id}</span>],
                    ["AppID", <span className="font-mono">{detail.app}</span>],
                    [
                      tr("虚拟 ID", "Virtual ID"),
                      <span className="inline-flex items-center gap-1.5 font-mono">
                        {detail.virtual}
                        <button
                          type="button"
                          onClick={() => void copyText(String(detail.virtual)).then(() => toast("success", tr("已复制虚拟号", "Copied")))}
                          className="cursor-pointer text-muted-foreground hover:text-foreground"
                        >
                          <Copy className="size-3" />
                        </button>
                      </span>,
                    ],
                    [tr("脱敏 QQ", "Masked QQ"), <span className="font-mono">{detail.qq ?? "—"}</span>],
                    [tr("绑定方式", "Method"), methodLabel(detail.method, locale)],
                    [
                      tr("认证状态", "Verification"),
                      detail.verified ? (
                        <Badge tone="success" size="xs" dot>{tr("已认证", "Verified")}</Badge>
                      ) : (
                        <Badge tone="neutral" size="xs" dot>{tr("未认证", "Unverified")}</Badge>
                      ),
                    ],
                    [tr("外部标识数", "External links"), String(detail.ext_count ?? 0)],
                    [tr("关联消息数", "Messages"), String(detail.msg_count)],
                    [tr("创建时间", "Created"), <span className="font-mono text-xs">{formatTimestamp(detail.created)}</span>],
                    [tr("更新时间", "Updated"), <span className="font-mono text-xs">{formatTimestamp(detail.updated)}</span>],
                  ]}
                />
              </PanelBody>
            </Panel>

            {detail.pending && (
              <Notice tone="warning">
                {tr("存在待处理绑定：", "Pending binding: ")}
                <span className="font-mono">{detail.pending}</span> ·{" "}
                {tr("尝试次数", "Tries")} {detail.tries ?? 0} ·{" "}
                {tr("到期", "Expires")} {formatTimestamp(detail.expires)}
              </Notice>
            )}

            <div className="flex flex-col gap-2">
              <h3 className="text-[13px] font-semibold text-foreground">
                {tr("群昵称与角色", "Group profiles")} ({detail.profiles.length})
              </h3>
              {detail.profiles.length === 0 ? (
                <p className="rounded-lg border border-border bg-muted/35 p-3 text-xs text-muted-foreground">
                  {tr("暂无群资料缓存。", "No cached group profiles.")}
                </p>
              ) : (
                <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
                  {detail.profiles.map((p, i) => (
                    <li key={i} className="flex items-center justify-between bg-card px-3.5 py-2.5 text-xs">
                      <div className="min-w-0">
                        <span className="font-medium text-foreground">{p.name || "—"}</span>
                        <span className="ms-2 font-mono text-muted-foreground">
                          {p.group_id ? `Group ${p.group_id}` : tr("私聊", "Private")}
                        </span>
                      </div>
                      <Badge variant="outline" size="xs">
                        {p.role}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
