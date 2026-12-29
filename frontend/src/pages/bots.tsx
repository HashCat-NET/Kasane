// QQ 官方 Bot 实例管理页面。
//
// 以实例卡片与详情抽屉展示在线状态、官方资料头像、Token 剩余有效期与请求统计，
// 并提供刷新认证、重连、启停、新增、编辑与删除操作（保存后自动热重载）。
import {
  Activity,
  Bot,
  Cable,
  Clock,
  Copy,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Webhook,
  Wifi,
} from "lucide-react";
import { useMemo, useState } from "react";
import { BotAvatar } from "@/components/ui/bot-avatar";
import { NumberInput, PasswordInput, Select, Switch, TextInput } from "@/components/ui/controls";
import { Dialog, Drawer } from "@/components/ui/overlays";
import {
  Badge,
  Button,
  DefinitionList,
  EmptyBlock,
  IconButton,
  InlineError,
  Notice,
  PageHeader,
  Panel,
  PanelBody,
  PanelFooter,
} from "@/components/ui/primitives";
import { copyText, formatTtl } from "@/lib/format";
import { modeLabel } from "@/lib/i18n";
import { useApp } from "@/lib/store";
import type { ConfigBotMeta, ConfigSaveResponse, IdentityMode, RunningBot } from "@/lib/types";

interface BotDraft {
  id: string;
  enabled: boolean;
  app_id: string;
  self_id: string;
  transport: "webhook" | "ws";
  mode: IdentityMode;
  webhook_listen: string;
  webhook_path: string;
  app_secret: string;
}

const EMPTY_DRAFT: BotDraft = {
  id: "",
  enabled: false,
  app_id: "",
  self_id: "0",
  transport: "webhook",
  mode: "inherit",
  webhook_listen: "127.0.0.1:7901",
  webhook_path: "/qq/webhook/newbot",
  app_secret: "",
};

function draftFromMeta(bot: ConfigBotMeta): BotDraft {
  return {
    id: bot.id,
    enabled: bot.enabled,
    app_id: bot.app_id,
    self_id: String(bot.self_id || 0),
    transport: bot.transport,
    mode: bot.mode,
    webhook_listen: bot.webhook?.listen ?? "127.0.0.1:7901",
    webhook_path: bot.webhook?.path ?? `/qq/webhook/${bot.id}`,
    app_secret: "",
  };
}

export function BotsPage() {
  const {
    data,
    config,
    loadConfig,
    applyConfigResponse,
    call,
    refresh,
    confirm,
    toast,
    setPage,
    locale,
    tr,
  } = useApp();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editorMode, setEditorMode] = useState<"create" | "edit" | null>(null);
  const [editingBot, setEditingBot] = useState<ConfigBotMeta | null>(null);
  const [draft, setDraft] = useState<BotDraft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [formErr, setFormErr] = useState("");

  const runtimeMap = useMemo(() => {
    const map = new Map<string, RunningBot>();
    for (const b of data?.Bots ?? []) map.set(b.bot, b);
    return map;
  }, [data?.Bots]);

  const configuredBots = config?.meta?.bots ?? [];
  const selectedMeta = configuredBots.find((b) => b.id === selectedId) ?? null;
  const selectedRun = selectedId ? runtimeMap.get(selectedId) ?? null : null;

  const openCreate = () => {
    setEditingBot(null);
    setDraft(EMPTY_DRAFT);
    setFormErr("");
    setEditorMode("create");
  };

  const openEdit = (bot: ConfigBotMeta) => {
    setEditingBot(bot);
    setDraft(draftFromMeta(bot));
    setFormErr("");
    setEditorMode("edit");
  };

  const handleRefreshAuth = (botId: string) => {
    confirm({
      title: tr(`刷新 ${botId} 认证并重连`, `Refresh auth for ${botId}`),
      description: tr(
        "将丢弃当前 QQ AccessToken 缓存并触发网关重连。Webhook 模式仅刷新令牌缓存。",
        "Clears the cached QQ AccessToken and triggers a gateway reconnect.",
      ),
      confirmLabel: tr("刷新认证", "Refresh auth"),
      onConfirm: async () => {
        await call("reconnect", { confirm: true, bot: botId });
        toast("success", tr("已触发认证刷新", "Auth refresh triggered"), botId);
        void refresh(true);
      },
    });
  };

  const handleToggleEnabled = (bot: ConfigBotMeta) => {
    if (!config) return;
    const next = !bot.enabled;
    confirm({
      title: next
        ? tr(`启用 Bot ${bot.id}`, `Enable bot ${bot.id}`)
        : tr(`禁用 Bot ${bot.id}`, `Disable bot ${bot.id}`),
      description: tr(
        "将修改配置文件并创建 0600 备份，随后立即热重载生效。",
        "Updates config.toml with a 0600 backup and hot-reloads immediately.",
      ),
      confirmLabel: next ? tr("启用", "Enable") : tr("禁用", "Disable"),
      tone: next ? "brand" : "warning",
      onConfirm: async () => {
        const res = await call<ConfigSaveResponse>("bot_update", {
          confirm: true,
          revision: config.revision,
          bot_index: bot.index,
          bot_id: bot.id,
          bot: { enabled: next },
        });
        if (res.error) {
          toast("destructive", tr("修改失败", "Update failed"), res.error);
          return;
        }
        applyConfigResponse(res);
        if (res.reload_errors?.length) {
          toast("warning", tr("已保存，但热重载存在警告", "Saved with reload warnings"), res.reload_errors.join("；"));
        } else {
          toast("success", tr("已保存并即时生效", "Saved & applied live"));
        }
        void refresh(true);
      },
    });
  };

  const handleDelete = (bot: ConfigBotMeta) => {
    if (!config) return;
    confirm({
      title: tr(`删除 Bot ${bot.id}`, `Delete bot ${bot.id}`),
      description: tr(
        "将从配置文件移除该 Bot 及其下所有后端配置（不会删除数据库中的历史身份与消息），并立即停止该实例。",
        "Removes this bot and its backends from config.toml (database history is preserved) and stops it immediately.",
      ),
      tone: "destructive",
      confirmLabel: tr("确认删除", "Delete"),
      onConfirm: async () => {
        const res = await call<ConfigSaveResponse>("bot_delete", {
          confirm: true,
          revision: config.revision,
          bot_index: bot.index,
          bot_id: bot.id,
        });
        if (res.error) {
          toast("destructive", tr("删除失败", "Delete failed"), res.error);
          return;
        }
        applyConfigResponse(res);
        if (selectedId === bot.id) setSelectedId(null);
        toast("success", tr("Bot 已删除并停止", "Bot deleted & stopped"));
        void refresh(true);
      },
    });
  };

  const submitEditor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config || saving) return;
    setFormErr("");
    const id = draft.id.trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      setFormErr(tr("Bot ID 仅支持字母、数字、下划线与连字符", "Bot ID must match [A-Za-z0-9_-]{1,64}"));
      return;
    }
    if (!draft.app_id.trim()) {
      setFormErr(tr("请填写 AppID", "AppID is required"));
      return;
    }
    const selfIdNum = Number(draft.self_id || 0);
    if (!Number.isInteger(selfIdNum) || selfIdNum < 0) {
      setFormErr(tr("Self ID 必须是非负整数（0 表示自动派生）", "Self ID must be a non-negative integer"));
      return;
    }
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        id,
        enabled: draft.enabled,
        app_id: draft.app_id.trim(),
        self_id: selfIdNum,
        transport: draft.transport,
        mode: draft.mode,
      };
      if (draft.transport === "webhook") {
        payload.webhook_listen = draft.webhook_listen.trim();
        payload.webhook_path = draft.webhook_path.trim();
      }
      if (draft.app_secret.trim()) {
        payload.app_secret = draft.app_secret.trim();
      }
      const res =
        editorMode === "create"
          ? await call<ConfigSaveResponse>("bot_create", {
              confirm: true,
              revision: config.revision,
              bot: payload,
            })
          : await call<ConfigSaveResponse>("bot_update", {
              confirm: true,
              revision: config.revision,
              bot_index: editingBot?.index,
              bot_id: editingBot?.id,
              bot: payload,
            });
      if (res.error) {
        setFormErr(res.error);
        return;
      }
      applyConfigResponse(res);
      setEditorMode(null);
      if (res.reload_errors?.length) {
        toast("warning", tr("已保存，但热重载存在警告", "Saved with reload warnings"), res.reload_errors.join("；"));
      } else {
        toast(
          "success",
          editorMode === "create"
            ? tr("已新增 Bot 并热重载生效", "Bot created & applied live")
            : tr("Bot 配置已保存并热重载生效", "Bot updated & applied live"),
        );
      }
      void refresh(true);
    } catch (err) {
      setFormErr(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={tr("Bot", "Bots")}
        description={tr(
          "查看与管理 QQ 官方 Bot 实例、头像资料、凭据状态、接入方式及运行统计",
          "Inspect and manage QQ official bot instances, avatars, credential health and runtime metrics",
        )}
        actions={
          <>
            <Button variant="secondary" size="sm" iconStart={<RefreshCw />} onClick={() => void loadConfig()}>
              {tr("重载配置", "Reload")}
            </Button>
            <Button variant="primary" size="sm" iconStart={<Plus />} onClick={openCreate}>
              {tr("新增 Bot", "New bot")}
            </Button>
          </>
        }
      />

      {!config && (
        <Notice tone="info">
          {tr("正在同步配置文件中的 Bot 清单…", "Loading bot definitions from config.toml…")}
        </Notice>
      )}

      {configuredBots.length === 0 && config ? (
        <Panel>
          <EmptyBlock
            icon={<Bot />}
            title={tr("尚未配置任何 Bot", "No bots configured")}
            description={tr(
              "点击右上角「新增 Bot」创建第一个 QQ 官方 Bot 实例配置。",
              "Click New bot to create your first QQ official bot instance.",
            )}
            actions={
              <Button variant="primary" size="sm" iconStart={<Plus />} onClick={openCreate}>
                {tr("新增 Bot", "New bot")}
              </Button>
            }
          />
        </Panel>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {configuredBots.map((bot) => {
            const run = runtimeMap.get(bot.id);
            const isOnline = Boolean(run?.online);
            const isRunning = Boolean(run?.running);
            return (
              <Panel
                key={bot.id}
                className="transition-[border-color,box-shadow] duration-150 hover:border-border-strong"
              >
                <div className="flex items-start justify-between gap-3 p-4">
                  <div
                    className="flex min-w-0 cursor-pointer items-start gap-3"
                    onClick={() => setSelectedId(bot.id)}
                  >
                    <BotAvatar
                      botId={bot.id}
                      name={run?.username || bot.id}
                      hasAvatar={run?.has_avatar}
                      avatarRev={run?.avatar_rev}
                      online={isOnline}
                      enabled={bot.enabled}
                      size="md"
                    />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-[15px] font-semibold text-foreground">
                          {run?.username || bot.id}
                        </h3>
                        {run?.username && run.username !== bot.id && (
                          <Badge variant="outline" size="xs">
                            {bot.id}
                          </Badge>
                        )}
                        {isRunning ? (
                          <Badge tone={isOnline ? "success" : "destructive"} size="xs" dot pulse={isOnline}>
                            {isOnline ? tr("在线", "Online") : tr("离线", "Offline")}
                          </Badge>
                        ) : bot.enabled ? (
                          <Badge tone="warning" size="xs" dot>
                            {tr("待重启启动", "Pending restart")}
                          </Badge>
                        ) : (
                          <Badge tone="neutral" size="xs" dot>
                            {tr("已禁用", "Disabled")}
                          </Badge>
                        )}
                        <Badge variant="outline" size="xs">
                          {bot.transport === "webhook" ? "Webhook" : "WebSocket"}
                        </Badge>
                      </div>
                      <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
                        AppID {bot.app_id} · Self {run?.self_id ?? (bot.self_id || "auto")}
                      </p>
                    </div>
                  </div>
                  <Switch
                    size="sm"
                    checked={bot.enabled}
                    onChange={() => handleToggleEnabled(bot)}
                    aria-label={bot.id}
                  />
                </div>

                <div className="grid grid-cols-3 gap-2 border-t border-border bg-muted/30 px-4 py-3 text-xs">
                  <div>
                    <p className="text-muted-foreground">{tr("事件", "Events")}</p>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-foreground tabular-nums">
                      {run ? run.events : "—"}
                    </p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">{tr("API 请求", "Requests")}</p>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-foreground tabular-nums">
                      {run ? `${run.requests}` : "—"}
                      {run && run.errors > 0 && (
                        <span className="ms-1 text-xs font-normal text-destructive-strong">
                          ({run.errors} err)
                        </span>
                      )}
                    </p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">{tr("Token 余量", "Token TTL")}</p>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-foreground tabular-nums">
                      {run ? formatTtl(run.token_ttl) : "—"}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-2.5 text-[11.5px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <KeyRound className="size-3" />
                    {bot.credential_env_present
                      ? tr("AppSecret 已配置", "AppSecret ready")
                      : bot.credential_configured
                        ? tr("AppSecret 不可用", "AppSecret missing")
                        : tr("未配置 AppSecret", "No AppSecret")}
                  </span>
                  <span>·</span>
                  <span className="inline-flex items-center gap-1">
                    <Cable className="size-3" />
                    {bot.backends.length} {tr("个后端", "backends")}
                  </span>
                  <span>·</span>
                  <span>{modeLabel(bot.mode, locale)}</span>
                </div>

                <PanelFooter>
                  <Button variant="ghost" size="xs" onClick={() => setSelectedId(bot.id)}>
                    {tr("查看详情", "Details")}
                  </Button>
                  <div className="flex items-center gap-1">
                    {isRunning && (
                      <Button
                        variant="secondary"
                        size="xs"
                        iconStart={<RefreshCw />}
                        onClick={() => handleRefreshAuth(bot.id)}
                      >
                        {tr("刷新认证", "Refresh")}
                      </Button>
                    )}
                    <IconButton
                      aria-label={tr("编辑 Bot", "Edit bot")}
                      size="sm"
                      className="size-7"
                      onClick={() => openEdit(bot)}
                    >
                      <Pencil className="size-3.5" />
                    </IconButton>
                    <IconButton
                      aria-label={tr("删除 Bot", "Delete bot")}
                      size="sm"
                      variant="ghost"
                      className="size-7 hover:text-destructive-strong"
                      onClick={() => handleDelete(bot)}
                    >
                      <Trash2 className="size-3.5" />
                    </IconButton>
                  </div>
                </PanelFooter>
              </Panel>
            );
          })}
        </div>
      )}

      {/* Bot 详情抽屉 */}
      <Drawer
        open={Boolean(selectedMeta)}
        onClose={() => setSelectedId(null)}
        title={
          selectedMeta ? (
            <span className="inline-flex items-center gap-2.5">
              <BotAvatar
                botId={selectedMeta.id}
                name={selectedRun?.username || selectedMeta.id}
                hasAvatar={selectedRun?.has_avatar}
                avatarRev={selectedRun?.avatar_rev}
                online={Boolean(selectedRun?.online)}
                enabled={selectedMeta.enabled}
                size="sm"
              />
              <span>{selectedRun?.username || selectedMeta.id}</span>
            </span>
          ) : (
            ""
          )
        }
        subtitle={
          selectedMeta
            ? `${selectedMeta.id} · AppID ${selectedMeta.app_id} · ${selectedMeta.transport}`
            : undefined
        }
        footer={
          selectedMeta && (
            <>
              {selectedRun && (
                <Button
                  variant="secondary"
                  size="sm"
                  iconStart={<RefreshCw />}
                  onClick={() => handleRefreshAuth(selectedMeta.id)}
                >
                  {tr("刷新认证 / 重连", "Refresh & reconnect")}
                </Button>
              )}
              <Button
                variant="primary"
                size="sm"
                iconStart={<Pencil />}
                onClick={() => {
                  const target = selectedMeta;
                  setSelectedId(null);
                  openEdit(target);
                }}
              >
                {tr("编辑实例", "Edit instance")}
              </Button>
            </>
          )
        }
      >
        {selectedMeta && (
          <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center gap-2">
              {selectedRun ? (
                <Badge tone={selectedRun.online ? "success" : "destructive"} dot>
                  {selectedRun.online ? tr("运行中 · 在线", "Running · Online") : tr("运行中 · 离线", "Running · Offline")}
                </Badge>
              ) : (
                <Badge tone={selectedMeta.enabled ? "warning" : "neutral"} dot>
                  {selectedMeta.enabled ? tr("待重启启动", "Enabled (restart required)") : tr("已禁用", "Disabled")}
                </Badge>
              )}
              <Badge variant="outline">
                {selectedMeta.transport === "webhook" ? (
                  <span className="inline-flex items-center gap-1">
                    <Webhook className="size-3" /> Webhook
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1">
                    <Wifi className="size-3" /> WebSocket
                  </span>
                )}
              </Badge>
              <Badge tone={selectedMeta.credential_env_present ? "success" : "warning"}>
                <ShieldCheck className="size-3" />
                {selectedMeta.credential_env_present
                  ? tr("AppSecret 已配置", "AppSecret configured")
                  : tr("AppSecret 未配置", "AppSecret missing")}
              </Badge>
            </div>

            <Panel>
              <PanelBody>
                <DefinitionList
                  items={[
                    [tr("实例 ID", "Bot ID"), <span className="font-mono">{selectedMeta.id}</span>],
                    [
                      "AppID",
                      <span className="inline-flex items-center gap-1.5 font-mono">
                        {selectedMeta.app_id}
                        <button
                          type="button"
                          onClick={() => void copyText(selectedMeta.app_id).then(() => toast("success", tr("已复制 AppID", "Copied AppID")))}
                          className="cursor-pointer text-muted-foreground hover:text-foreground"
                        >
                          <Copy className="size-3" />
                        </button>
                      </span>,
                    ],
                    [
                      "Self ID",
                      <span className="font-mono">
                        {selectedRun?.self_id ?? (selectedMeta.self_id || tr("启动时派生", "Auto-derived"))}
                      </span>,
                    ],
                    [tr("身份模式", "Identity mode"), modeLabel(selectedMeta.mode, locale)],
                    ...(selectedMeta.transport === "webhook" && selectedMeta.webhook
                      ? ([
                          [tr("回调监听", "Webhook listen"), <span className="font-mono">{selectedMeta.webhook.listen}</span>],
                          [tr("回调路径", "Webhook path"), <span className="font-mono">{selectedMeta.webhook.path}</span>],
                        ] as Array<[string, React.ReactNode]>)
                      : []),
                    [
                      tr("群级覆写", "Group overrides"),
                      `${Object.keys(selectedMeta.group_modes).length}`,
                    ],
                  ]}
                />
              </PanelBody>
            </Panel>

            {selectedRun && (
              <Panel>
                <div className="grid grid-cols-2 gap-3 p-4 text-xs sm:grid-cols-4">
                  <div>
                    <div className="flex items-center gap-1 text-muted-foreground">
                      <Activity className="size-3" /> {tr("事件", "Events")}
                    </div>
                    <div className="mt-1 font-mono text-base font-semibold text-foreground tabular-nums">
                      {selectedRun.events}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{tr("请求总数", "Requests")}</div>
                    <div className="mt-1 font-mono text-base font-semibold text-foreground tabular-nums">
                      {selectedRun.requests}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{tr("平均延迟", "Avg latency")}</div>
                    <div className="mt-1 font-mono text-base font-semibold text-foreground tabular-nums">
                      {selectedRun.avg_ms} ms
                    </div>
                  </div>
                  <div>
                    <div className="flex items-center gap-1 text-muted-foreground">
                      <Clock className="size-3" /> TTL
                    </div>
                    <div className="mt-1 font-mono text-base font-semibold text-foreground tabular-nums">
                      {formatTtl(selectedRun.token_ttl)}
                    </div>
                  </div>
                </div>
              </Panel>
            )}

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <h3 className="text-[13px] font-semibold text-foreground">
                  {tr("关联后端连接", "Attached backends")} ({selectedMeta.backends.length})
                </h3>
                <Button variant="ghost" size="xs" onClick={() => setPage("backends")}>
                  {tr("前往管理", "Open Backends")}
                </Button>
              </div>
              {selectedMeta.backends.length === 0 ? (
                <p className="rounded-lg border border-border bg-muted/35 p-3 text-xs text-muted-foreground">
                  {tr("该 Bot 尚未绑定任何 OneBot 后端。", "No backends attached yet.")}
                </p>
              ) : (
                <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
                  {selectedMeta.backends.map((be) => (
                    <li
                      key={be.id}
                      className="flex items-center justify-between gap-3 bg-card px-3.5 py-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-medium text-foreground">{be.id}</span>
                          <Badge tone={be.enabled ? "success" : "neutral"} size="xs" dot>
                            {be.enabled ? tr("启用", "On") : tr("停用", "Off")}
                          </Badge>
                        </div>
                        <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                          {be.type} · {be.url_preview || be.listen || "—"}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </Drawer>

      {/* 新建 / 编辑 Bot 弹窗 */}
      <Dialog
        open={editorMode !== null}
        onClose={() => !saving && setEditorMode(null)}
        title={
          editorMode === "create"
            ? tr("新增 Bot 实例", "Create bot instance")
            : tr(`编辑 Bot · ${editingBot?.id}`, `Edit bot · ${editingBot?.id}`)
        }
        description={tr(
          "保存前会自动备份原配置文件，并立即热重载生效（未改动的实例不断线）。",
          "Creates a backup of config.toml and hot-reloads immediately without disconnecting unchanged bots.",
        )}
        footer={
          <>
            <Button variant="ghost" size="sm" disabled={saving} onClick={() => setEditorMode(null)}>
              {tr("取消", "Cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              type="submit"
              form="bot-editor-form"
            >
              {editorMode === "create" ? tr("创建并保存", "Create") : tr("保存配置", "Save")}
            </Button>
          </>
        }
      >
        <form id="bot-editor-form" onSubmit={submitEditor} className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <TextInput
              label={tr("实例 ID", "Bot ID")}
              placeholder="hashcat"
              mono
              value={draft.id}
              onChange={(v) => setDraft((d) => ({ ...d, id: v }))}
              description={tr("唯一标识，字母/数字/_/-", "Unique identifier")}
            />
            <TextInput
              label="AppID"
              placeholder="102030405"
              mono
              value={draft.app_id}
              onChange={(v) => setDraft((d) => ({ ...d, app_id: v }))}
              description={tr("QQ 开放平台 Bot 数字 ID", "Numeric QQ Bot AppID")}
            />
            <NumberInput
              label="Self ID"
              value={draft.self_id}
              min={0}
              onChange={(v) => setDraft((d) => ({ ...d, self_id: v }))}
              description={tr("0 表示启动时自动派生并持久化", "0 = derive persistently")}
            />
            <Select
              label={tr("身份模式", "Identity mode")}
              value={draft.mode}
              onChange={(v) => setDraft((d) => ({ ...d, mode: v as IdentityMode }))}
              options={[
                { value: "inherit", label: tr("继承全局设置", "Inherit global") },
                { value: "optional", label: tr("可选绑定", "Optional") },
                { value: "required", label: tr("强制绑定", "Required") },
                { value: "disabled", label: tr("禁用绑定", "Disabled") },
              ]}
            />
          </div>

          <Select
            label={tr("接入方式", "Transport")}
            value={draft.transport}
            onChange={(v) => setDraft((d) => ({ ...d, transport: v as "webhook" | "ws" }))}
            options={[
              {
                value: "webhook",
                label: tr("Webhook 回调（推荐）", "Webhook (recommended)"),
                description: tr("监听本地端口接收 QQ Ed25519 签名回调", "Receives Ed25519-signed callbacks"),
              },
              {
                value: "ws",
                label: tr("WebSocket 网关", "WebSocket gateway"),
                description: tr("主动连接 QQ 官方网关长连接", "Connects outbound to QQ gateway"),
              },
            ]}
          />

          {draft.transport === "webhook" && (
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-muted/40 p-3.5 sm:grid-cols-2">
              <TextInput
                label={tr("Webhook 监听地址", "Listen address")}
                mono
                placeholder="127.0.0.1:7901"
                value={draft.webhook_listen}
                onChange={(v) => setDraft((d) => ({ ...d, webhook_listen: v }))}
              />
              <TextInput
                label={tr("Webhook 路径", "Callback path")}
                mono
                placeholder="/qq/webhook/hashcat"
                value={draft.webhook_path}
                onChange={(v) => setDraft((d) => ({ ...d, webhook_path: v }))}
              />
            </div>
          )}

          <PasswordInput
            label={tr("AppSecret（只写，直接保存到 config.toml）", "AppSecret (write-only, saved in config.toml)")}
            autoComplete="new-password"
            placeholder={tr("留空保留原值", "Leave blank to keep current")}
            value={draft.app_secret}
            onChange={(v) => setDraft((d) => ({ ...d, app_secret: v }))}
            description={tr(
              "仅写入 config.toml（权限 0600），绝不回显明文；留空表示不修改现有密钥。",
              "Saved directly to config.toml (0600) and never echoed. Leave blank to preserve current secret.",
            )}
          />

          <Switch
            size="sm"
            checked={draft.enabled}
            onChange={(v) => setDraft((d) => ({ ...d, enabled: v }))}
            label={tr("启用该 Bot", "Enable this bot")}
            description={tr(
              "启用前请确保已填写正确的 AppID 与 AppSecret。",
              "Ensure AppID and AppSecret are configured before enabling.",
            )}
          />

          {formErr && <InlineError>{formErr}</InlineError>}
        </form>
      </Dialog>
    </div>
  );
}
