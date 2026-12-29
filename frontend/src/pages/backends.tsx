// OneBot v11 后端连接管理页面。
//
// 按连接类型（反向 WS、正向 WS、HTTP API、HTTP POST）展示相关表单字段，
// 支持管理鉴权凭据、心跳/重连/重试参数、事件订阅、群/用户过滤、权限与安全策略。
import {
  Cable,
  Globe,
  KeyRound,
  Link2,
  Pencil,
  Plus,
  RadioTower,
  RefreshCw,
  Server,
  Shield,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
  NumberInput,
  PasswordInput,
  Select,
  Switch,
  TagListEditor,
  TextInput,
} from "@/components/ui/controls";
import { Drawer, Tabs } from "@/components/ui/overlays";
import {
  Badge,
  Button,
  EmptyBlock,
  IconButton,
  InlineError,
  Notice,
  PageHeader,
  Panel,
} from "@/components/ui/primitives";
import { backendTypeLabel } from "@/lib/i18n";
import { useApp } from "@/lib/store";
import type {
  BackendType,
  ConfigBackendMeta,
  ConfigSaveResponse,
  RunningBackend,
} from "@/lib/types";

type TabType = "all" | BackendType;

interface BackendDraft {
  id: string;
  enabled: boolean;
  type: BackendType;
  url: string;
  listen: string;
  path: string;
  heartbeat_interval_ms: string;
  reconnect_interval_ms: string;
  retries: string;
  allow_actions: boolean;
  allow_send: boolean;
  allow_manage: boolean;
  verified_only: boolean;
  events: string[];
  groups: string[];
  deny_groups: string[];
  users: string[];
  access_token: string;
  secret: string;
}

const EVENT_TYPES = ["message", "notice", "meta_event"];

function emptyDraft(type: BackendType = "ws_reverse"): BackendDraft {
  return {
    id: "",
    enabled: false,
    type,
    url: type === "http_post" ? "http://127.0.0.1:8081/" : "ws://127.0.0.1:8080/onebot/v11/ws",
    listen: type === "http" ? "127.0.0.1:7903" : "127.0.0.1:7902",
    path: type === "ws" ? "/ws" : "",
    heartbeat_interval_ms: "15000",
    reconnect_interval_ms: "3000",
    retries: "0",
    allow_actions: true,
    allow_send: true,
    allow_manage: false,
    verified_only: false,
    events: [],
    groups: [],
    deny_groups: [],
    users: [],
    access_token: "",
    secret: "",
  };
}

function fromMeta(b: ConfigBackendMeta): BackendDraft {
  return {
    id: b.id,
    enabled: b.enabled,
    type: b.type,
    url: b.url ?? "",
    listen: b.listen,
    path: b.path,
    heartbeat_interval_ms: String(b.heartbeat_interval_ms),
    reconnect_interval_ms: String(b.reconnect_interval_ms),
    retries: String(b.retries),
    allow_actions: b.allow_actions,
    allow_send: b.allow_send,
    allow_manage: b.allow_manage,
    verified_only: b.verified_only,
    events: [...b.events],
    groups: b.groups.map(String),
    deny_groups: b.deny_groups.map(String),
    users: b.users.map(String),
    access_token: "",
    secret: "",
  };
}

interface FlatBackend {
  botIndex: number;
  botId: string;
  meta: ConfigBackendMeta;
  run?: RunningBackend;
}

export function BackendsPage() {
  const {
    data,
    config,
    loadConfig,
    applyConfigResponse,
    call,
    refresh,
    confirm,
    toast,
    locale,
    tr,
  } = useApp();

  const [activeTab, setActiveTab] = useState<TabType>("all");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [mode, setMode] = useState<"create" | "edit">("create");
  const [targetBotIndex, setTargetBotIndex] = useState(0);
  const [editing, setEditing] = useState<FlatBackend | null>(null);
  const [draft, setDraft] = useState<BackendDraft>(() => emptyDraft("ws_reverse"));
  const [saving, setSaving] = useState(false);
  const [formErr, setFormErr] = useState("");

  const bots = config?.meta?.bots ?? [];
  const runMap = useMemo(() => {
    const m = new Map<string, RunningBackend>();
    for (const r of data?.Backends ?? []) m.set(`${r.bot}:${r.backend}`, r);
    return m;
  }, [data?.Backends]);

  const allBackends = useMemo<FlatBackend[]>(() => {
    const list: FlatBackend[] = [];
    for (const b of bots) {
      for (const be of b.backends) {
        list.push({
          botIndex: b.index,
          botId: b.id,
          meta: be,
          run: runMap.get(`${b.id}:${be.id}`),
        });
      }
    }
    return list;
  }, [bots, runMap]);

  const filtered = useMemo(
    () => (activeTab === "all" ? allBackends : allBackends.filter((x) => x.meta.type === activeTab)),
    [activeTab, allBackends],
  );

  const counts = useMemo(() => {
    const c: Record<TabType, number> = {
      all: allBackends.length,
      ws_reverse: 0,
      ws: 0,
      http: 0,
      http_post: 0,
    };
    for (const item of allBackends) c[item.meta.type] += 1;
    return c;
  }, [allBackends]);

  const openCreate = () => {
    if (!bots.length) {
      toast("warning", tr("请先创建一个 Bot 实例", "Create a bot instance first"));
      return;
    }
    setMode("create");
    setEditing(null);
    setTargetBotIndex(bots[0].index);
    setDraft(emptyDraft(activeTab === "all" ? "ws_reverse" : activeTab));
    setFormErr("");
    setDrawerOpen(true);
  };

  const openEdit = (item: FlatBackend) => {
    setMode("edit");
    setEditing(item);
    setTargetBotIndex(item.botIndex);
    setDraft(fromMeta(item.meta));
    setFormErr("");
    setDrawerOpen(true);
  };

  const handleToggle = (item: FlatBackend) => {
    if (!config) return;
    const next = !item.meta.enabled;
    confirm({
      title: next
        ? tr(`启用后端 ${item.botId} / ${item.meta.id}`, `Enable ${item.botId} / ${item.meta.id}`)
        : tr(`停用后端 ${item.botId} / ${item.meta.id}`, `Disable ${item.botId} / ${item.meta.id}`),
      description: tr(
        "修改将备份原配置文件并立即热重载该后端路由（其他连接不断线）。",
        "Updates config.toml with a backup and hot-reloads this route without affecting others.",
      ),
      confirmLabel: next ? tr("启用", "Enable") : tr("停用", "Disable"),
      tone: next ? "brand" : "warning",
      onConfirm: async () => {
        const res = await call<ConfigSaveResponse>("backend_update", {
          confirm: true,
          revision: config.revision,
          bot_index: item.botIndex,
          backend_index: item.meta.index,
          backend_id: item.meta.id,
          backend: { enabled: next },
        });
        if (res.error) {
          toast("destructive", tr("更新失败", "Update failed"), res.error);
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

  const handleReconnect = (item: FlatBackend) => {
    confirm({
      title: tr(`重连 ${item.botId} / ${item.meta.id}`, `Reconnect ${item.botId} / ${item.meta.id}`),
      description: tr("立即通知该连接任务断开并重新建立连接。", "Forces this transport to disconnect and reconnect."),
      confirmLabel: tr("重连", "Reconnect"),
      onConfirm: async () => {
        await call("reconnect", {
          confirm: true,
          bot: item.botId,
          backend: item.meta.id,
        });
        toast("success", tr("已发送重连信号", "Reconnect triggered"));
      },
    });
  };

  const handleDelete = (item: FlatBackend) => {
    if (!config) return;
    confirm({
      title: tr(`删除后端 ${item.botId} / ${item.meta.id}`, `Delete ${item.botId} / ${item.meta.id}`),
      description: tr(
        "将从配置文件移除该后端连接并立即断开停止，操作前自动备份原配置。",
        "Removes this backend from config.toml after backup and stops it immediately.",
      ),
      tone: "destructive",
      confirmLabel: tr("确认删除", "Delete"),
      onConfirm: async () => {
        const res = await call<ConfigSaveResponse>("backend_delete", {
          confirm: true,
          revision: config.revision,
          bot_index: item.botIndex,
          backend_index: item.meta.index,
          backend_id: item.meta.id,
        });
        if (res.error) {
          toast("destructive", tr("删除失败", "Delete failed"), res.error);
          return;
        }
        applyConfigResponse(res);
        toast("success", tr("已删除后端并立即停止", "Backend deleted & stopped"));
        void refresh(true);
      },
    });
  };

  const toggleEvent = (ev: string) => {
    setDraft((d) => ({
      ...d,
      events: d.events.includes(ev) ? d.events.filter((x) => x !== ev) : [...d.events, ev],
    }));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config || saving) return;
    setFormErr("");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(draft.id.trim())) {
      setFormErr(tr("名称仅支持字母、数字、下划线与连字符", "ID must match [A-Za-z0-9_-]{1,64}"));
      return;
    }
    const payload: Record<string, unknown> = {
      id: draft.id.trim(),
      enabled: draft.enabled,
      allow_actions: draft.allow_actions,
      allow_send: draft.allow_send,
      allow_manage: draft.allow_manage,
      verified_only: draft.verified_only,
      events: draft.events,
      groups: draft.groups.map(Number),
      deny_groups: draft.deny_groups.map(Number),
      users: draft.users.map(Number),
    };
    if (mode === "create") payload.type = draft.type;
    if (draft.type === "ws_reverse" || draft.type === "http_post") {
      if (draft.url.trim()) payload.url = draft.url.trim();
    } else {
      payload.listen = draft.listen.trim();
      payload.path = draft.path.trim();
    }
    if (draft.type !== "http") {
      payload.heartbeat_interval_ms = Number(draft.heartbeat_interval_ms);
    }
    if (draft.type === "ws_reverse") {
      payload.reconnect_interval_ms = Number(draft.reconnect_interval_ms);
    }
    if (draft.type === "http_post") {
      payload.retries = Number(draft.retries);
    }
    if (draft.access_token.trim()) payload.access_token = draft.access_token.trim();
    if (draft.secret.trim()) payload.secret = draft.secret.trim();

    setSaving(true);
    try {
      const res =
        mode === "create"
          ? await call<ConfigSaveResponse>("backend_create", {
              confirm: true,
              revision: config.revision,
              bot_index: targetBotIndex,
              backend: payload,
            })
          : await call<ConfigSaveResponse>("backend_update", {
              confirm: true,
              revision: config.revision,
              bot_index: editing?.botIndex,
              backend_index: editing?.meta.index,
              backend_id: editing?.meta.id,
              backend: payload,
            });
      if (res.error) {
        setFormErr(res.error);
        return;
      }
      applyConfigResponse(res);
      setDrawerOpen(false);
      if (res.reload_errors?.length) {
        toast("warning", tr("已保存，但热重载存在警告", "Saved with reload warnings"), res.reload_errors.join("；"));
      } else {
        toast("success", tr("后端连接已保存并热重载生效", "Backend saved & applied live"));
      }
      void refresh(true);
    } catch (err) {
      setFormErr(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const typeIcon = (type: BackendType) => {
    switch (type) {
      case "ws_reverse":
        return <Link2 className="size-4" />;
      case "ws":
        return <RadioTower className="size-4" />;
      case "http":
        return <Server className="size-4" />;
      case "http_post":
        return <Globe className="size-4" />;
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={tr("后端连接", "Backends")}
        description={tr(
          "管理 OneBot v11 四种传输连接、鉴权状态、事件订阅、群/用户过滤与权限策略",
          "Configure OneBot v11 transports, authentication, event subscriptions, filters and permissions",
        )}
        actions={
          <>
            <Button variant="secondary" size="sm" iconStart={<RefreshCw />} onClick={() => void loadConfig()}>
              {tr("重载", "Reload")}
            </Button>
            <Button variant="primary" size="sm" iconStart={<Plus />} onClick={openCreate}>
              {tr("新建连接", "New backend")}
            </Button>
          </>
        }
      />

      <Tabs
        active={activeTab}
        onChange={setActiveTab}
        items={[
          { id: "all", label: tr("全部", "All"), count: counts.all, icon: <Cable /> },
          { id: "ws_reverse", label: tr("反向 WS", "Reverse WS"), count: counts.ws_reverse, icon: <Link2 /> },
          { id: "ws", label: tr("正向 WS", "Forward WS"), count: counts.ws, icon: <RadioTower /> },
          { id: "http", label: "HTTP API", count: counts.http, icon: <Server /> },
          { id: "http_post", label: "HTTP POST", count: counts.http_post, icon: <Globe /> },
        ]}
      />

      <Panel>
        {filtered.length === 0 ? (
          <EmptyBlock
            icon={<Cable />}
            title={tr("此类型下暂无后端连接", "No backends in this category")}
            description={tr("点击「新建连接」添加一个 OneBot v11 传输后端。", "Click New backend to add a OneBot v11 endpoint.")}
            actions={
              <Button variant="secondary" size="sm" iconStart={<Plus />} onClick={openCreate}>
                {tr("新建连接", "New backend")}
              </Button>
            }
          />
        ) : (
          <ul className="divide-y divide-border">
            {filtered.map((item) => {
              const { meta, run, botId } = item;
              const isClient = meta.type === "ws_reverse" || meta.type === "http_post";
              const addr = isClient
                ? meta.url_preview || "—"
                : `${meta.listen || "—"}${meta.path || ""}`;
              return (
                <li
                  key={`${botId}:${meta.id}`}
                  className="flex flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-muted/35 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <span
                      className={`mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl border ${
                        run && run.connections > 0
                          ? "border-success/30 bg-success-soft text-success-strong"
                          : meta.enabled
                            ? "border-brand/25 bg-brand-soft text-brand-strong"
                            : "border-border bg-muted text-muted-foreground"
                      }`}
                    >
                      {typeIcon(meta.type)}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[13.5px] font-semibold text-foreground">
                          {meta.id}
                        </span>
                        <Badge variant="outline" size="xs">
                          {botId}
                        </Badge>
                        <Badge variant="outline" size="xs" tone="brand">
                          {backendTypeLabel(meta.type, locale)}
                        </Badge>
                        {run ? (
                          <Badge tone={run.connections > 0 ? "success" : "warning"} size="xs" dot>
                            {run.connections > 0
                              ? `${run.connections} ${tr("已连接", "connected")}`
                              : tr("未连接", "waiting")}
                          </Badge>
                        ) : (
                          <Badge tone={meta.enabled ? "warning" : "neutral"} size="xs" dot>
                            {meta.enabled ? tr("待重启", "pending") : tr("已停用", "disabled")}
                          </Badge>
                        )}
                        {run && run.errors > 0 && (
                          <Badge tone="destructive" size="xs">
                            {run.errors} err
                          </Badge>
                        )}
                      </div>
                      <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
                        {addr}
                        {meta.url_redacted && (
                          <span className="ms-2 rounded bg-secondary px-1.5 py-0.5 font-sans text-[10.5px]">
                            {tr("地址已脱敏", "URL redacted")}
                          </span>
                        )}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-muted-foreground">
                        <span className="inline-flex items-center gap-1">
                          <KeyRound className="size-3" />
                          {meta.token_configured
                            ? meta.token_env_present
                              ? tr("Token 已配置", "Token ready")
                              : tr("Token 未就绪", "Token missing")
                            : tr("无 Token", "No token")}
                        </span>
                        {meta.type === "http_post" && (
                          <span>
                            {meta.hmac_configured
                              ? tr("HMAC 签名已配置", "HMAC configured")
                              : tr("无签名", "No HMAC")}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1">
                          <Shield className="size-3" />
                          {[
                            meta.allow_actions ? tr("动作", "Actions") : null,
                            meta.allow_send ? tr("发信", "Send") : null,
                            meta.allow_manage ? tr("管理", "Manage") : null,
                            meta.verified_only ? tr("仅已认证", "Verified") : null,
                          ]
                            .filter(Boolean)
                            .join(" / ") || tr("只读", "Read-only")}
                        </span>
                        {meta.type !== "http" && (
                          <span>{tr("心跳", "HB")} {meta.heartbeat_interval_ms} ms</span>
                        )}
                        {run && <span>{tr("队列", "Queue")} {run.queue}</span>}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1 self-end sm:self-center">
                    <Switch
                      size="sm"
                      checked={meta.enabled}
                      onChange={() => handleToggle(item)}
                      aria-label={meta.id}
                    />
                    <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
                    {run && (meta.type === "ws_reverse" || meta.type === "ws") && (
                      <IconButton
                        aria-label={tr("重新连接", "Reconnect")}
                        size="sm"
                        className="size-8"
                        onClick={() => handleReconnect(item)}
                      >
                        <RefreshCw className="size-3.5" />
                      </IconButton>
                    )}
                    <IconButton
                      aria-label={tr("编辑后端", "Edit backend")}
                      size="sm"
                      className="size-8"
                      onClick={() => openEdit(item)}
                    >
                      <Pencil className="size-3.5" />
                    </IconButton>
                    <IconButton
                      aria-label={tr("删除后端", "Delete backend")}
                      size="sm"
                      className="size-8 hover:text-destructive-strong"
                      onClick={() => handleDelete(item)}
                    >
                      <Trash2 className="size-3.5" />
                    </IconButton>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      {/* 可视化新建 / 编辑抽屉 */}
      <Drawer
        open={drawerOpen}
        onClose={() => !saving && setDrawerOpen(false)}
        title={
          mode === "create"
            ? tr("新建后端连接", "New backend connection")
            : tr(`编辑 · ${editing?.botId} / ${editing?.meta.id}`, `Edit · ${editing?.botId} / ${editing?.meta.id}`)
        }
        subtitle={backendTypeLabel(draft.type, locale)}
        footer={
          <>
            <Button variant="ghost" size="sm" disabled={saving} onClick={() => setDrawerOpen(false)}>
              {tr("取消", "Cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={saving}
              type="submit"
              form="backend-editor-form"
            >
              {mode === "create" ? tr("创建连接", "Create") : tr("保存修改", "Save changes")}
            </Button>
          </>
        }
      >
        <form id="backend-editor-form" onSubmit={submit} className="flex flex-col gap-5">
          {mode === "create" && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Select
                label={tr("所属 Bot", "Target bot")}
                value={String(targetBotIndex)}
                onChange={(v) => setTargetBotIndex(Number(v))}
                options={bots.map((b) => ({ value: String(b.index), label: b.id }))}
              />
              <Select
                label={tr("连接类型", "Transport type")}
                value={draft.type}
                onChange={(v) => {
                  const next = v as BackendType;
                  setDraft((d) => ({
                    ...d,
                    type: next,
                    url: next === "http_post" ? "http://127.0.0.1:8081/" : "ws://127.0.0.1:8080/onebot/v11/ws",
                    listen: next === "http" ? "127.0.0.1:7903" : "127.0.0.1:7902",
                    path: next === "ws" ? "/ws" : "",
                  }));
                }}
                options={[
                  { value: "ws_reverse", label: tr("反向 WebSocket", "Reverse WebSocket") },
                  { value: "ws", label: tr("正向 WebSocket", "Forward WebSocket") },
                  { value: "http", label: "HTTP API" },
                  { value: "http_post", label: tr("HTTP POST 上报", "HTTP POST") },
                ]}
              />
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <TextInput
              label={tr("连接名称", "Backend ID")}
              mono
              placeholder="nonebot"
              value={draft.id}
              onChange={(v) => setDraft((d) => ({ ...d, id: v }))}
            />
            <div className="flex items-end pb-1.5">
              <Switch
                size="sm"
                checked={draft.enabled}
                onChange={(v) => setDraft((d) => ({ ...d, enabled: v }))}
                label={tr("启用此连接", "Enable backend")}
              />
            </div>
          </div>

          {/* 根据类型只显示相关网络参数 */}
          {draft.type === "ws_reverse" || draft.type === "http_post" ? (
            <div className="flex flex-col gap-2">
              <TextInput
                label={tr("目标 URL", "Target URL")}
                mono
                placeholder={
                  draft.type === "http_post"
                    ? "http://127.0.0.1:8081/"
                    : "ws://127.0.0.1:8080/onebot/v11/ws"
                }
                value={draft.url}
                onChange={(v) => setDraft((d) => ({ ...d, url: v }))}
                description={
                  editing?.meta.url_redacted
                    ? tr(
                        "原地址含私有查询参数或自定义头部，已脱敏。留空则保持原地址。",
                        "Original URL is redacted. Leave empty to keep it unchanged.",
                      )
                    : tr(
                        "安全限制：为防凭据泄露，带凭据的已有连接禁止直接更改主机或协议。",
                        "Security: changing host/scheme on credentialed backends requires editing config.toml.",
                      )
                }
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <TextInput
                label={tr("监听地址", "Listen address")}
                mono
                placeholder="127.0.0.1:7902"
                value={draft.listen}
                onChange={(v) => setDraft((d) => ({ ...d, listen: v }))}
              />
              {draft.type === "ws" && (
                <TextInput
                  label={tr("路径前缀", "Path prefix")}
                  mono
                  placeholder="/ws"
                  value={draft.path}
                  onChange={(v) => setDraft((d) => ({ ...d, path: v }))}
                />
              )}
            </div>
          )}

          {/* 鉴权（只写，直接写入 config.toml） */}
          <div className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-muted/35 p-3.5 sm:grid-cols-2">
            <PasswordInput
              label={tr("Access Token（只写）", "Access token (write-only)")}
              autoComplete="new-password"
              placeholder={tr("留空保留原值", "Leave blank to keep")}
              value={draft.access_token}
              onChange={(v) => setDraft((d) => ({ ...d, access_token: v }))}
            />
            {draft.type === "http_post" && (
              <PasswordInput
                label={tr("HMAC 签名密钥（只写）", "HMAC secret (write-only)")}
                autoComplete="new-password"
                placeholder={tr("留空保留原值", "Leave blank to keep")}
                value={draft.secret}
                onChange={(v) => setDraft((d) => ({ ...d, secret: v }))}
              />
            )}
          </div>

          {/* 定时与重试（按类型按需显示） */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {draft.type !== "http" && (
              <NumberInput
                label={tr("心跳间隔", "Heartbeat")}
                suffix="ms"
                min={500}
                max={3600000}
                value={draft.heartbeat_interval_ms}
                onChange={(v) => setDraft((d) => ({ ...d, heartbeat_interval_ms: v }))}
              />
            )}
            {draft.type === "ws_reverse" && (
              <NumberInput
                label={tr("重连间隔", "Reconnect")}
                suffix="ms"
                min={100}
                max={60000}
                value={draft.reconnect_interval_ms}
                onChange={(v) => setDraft((d) => ({ ...d, reconnect_interval_ms: v }))}
              />
            )}
            {draft.type === "http_post" && (
              <NumberInput
                label={tr("重试次数", "Retries")}
                min={0}
                max={8}
                value={draft.retries}
                onChange={(v) => setDraft((d) => ({ ...d, retries: v }))}
              />
            )}
          </div>

          {/* 权限与身份暴露 */}
          <div className="flex flex-col gap-3 rounded-xl border border-border bg-muted/35 p-3.5">
            <h3 className="text-xs font-semibold tracking-[0.04em] text-muted-foreground uppercase">
              {tr("权限与身份暴露策略", "Permissions & Identity Policy")}
            </h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Switch
                size="sm"
                checked={draft.allow_actions}
                onChange={(v) => setDraft((d) => ({ ...d, allow_actions: v }))}
                label={tr("允许调用 Action", "Allow actions")}
              />
              <Switch
                size="sm"
                checked={draft.allow_send}
                onChange={(v) => setDraft((d) => ({ ...d, allow_send: v }))}
                label={tr("允许发送消息", "Allow send")}
              />
              <Switch
                size="sm"
                checked={draft.allow_manage}
                onChange={(v) => setDraft((d) => ({ ...d, allow_manage: v }))}
                label={tr("允许管理类操作", "Allow management")}
              />
              <Switch
                size="sm"
                checked={draft.verified_only}
                onChange={(v) => setDraft((d) => ({ ...d, verified_only: v }))}
                label={tr("仅暴露已认证 QQ", "Verified QQ only")}
                description={tr("未认证绑定时仅输出虚拟号", "Falls back to virtual ID if unverified")}
              />
            </div>
          </div>

          {/* 事件订阅 */}
          <div className="flex flex-col gap-2">
            <span className="text-[13px] font-medium text-foreground">
              {tr("事件订阅（留空订阅全部）", "Event subscriptions (empty = all)")}
            </span>
            <div className="flex flex-wrap gap-2">
              {EVENT_TYPES.map((ev) => {
                const on = draft.events.includes(ev);
                return (
                  <button
                    key={ev}
                    type="button"
                    onClick={() => toggleEvent(ev)}
                    className={`cursor-pointer rounded-lg border px-3 py-1.5 font-mono text-xs transition-colors ${
                      on
                        ? "border-brand/40 bg-brand-soft text-brand-strong"
                        : "border-border bg-secondary text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {ev}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 群与用户过滤 */}
          <div className="grid grid-cols-1 gap-4">
            <TagListEditor
              label={tr("允许群白名单（留空不限制）", "Allowed groups (empty = all)")}
              values={draft.groups}
              numeric
              placeholder="12345678"
              emptyHint={tr("未限制群聊范围", "All groups allowed")}
              addLabel={tr("添加", "Add")}
              onChange={(v) => setDraft((d) => ({ ...d, groups: v }))}
            />
            <TagListEditor
              label={tr("拒绝群黑名单", "Denied groups")}
              values={draft.deny_groups}
              numeric
              placeholder="12345678"
              emptyHint={tr("无黑名单群", "No denied groups")}
              addLabel={tr("添加", "Add")}
              onChange={(v) => setDraft((d) => ({ ...d, deny_groups: v }))}
            />
            <TagListEditor
              label={tr("允许用户白名单（留空不限制）", "Allowed users (empty = all)")}
              values={draft.users}
              numeric
              placeholder="100000000001"
              emptyHint={tr("未限制用户范围", "All users allowed")}
              addLabel={tr("添加", "Add")}
              onChange={(v) => setDraft((d) => ({ ...d, users: v }))}
            />
          </div>

          {formErr && <InlineError>{formErr}</InlineError>}

          <Notice tone="info">
            {tr(
              "自定义请求头部（headers）不在管理台回显，修改头部请直接编辑配置文件。",
              "Custom HTTP headers are redacted here. Edit config.toml directly to modify headers.",
            )}
          </Notice>
        </form>
      </Drawer>
    </div>
  );
}
