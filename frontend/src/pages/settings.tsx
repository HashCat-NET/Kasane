// 系统配置编辑页面（13 个分区）。
//
// 对接后端乐观锁 config_read / config_save 接口，提供表单校验、脏状态追踪、
// 单字段/整组恢复默认、只写式密钥更新与未保存浮动保存栏。
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Cable,
  CheckCircle2,
  Database,
  HardDrive,
  Image as ImageIcon,
  Info,
  LogOut,
  Mail,
  MessageCircle,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Save,
  ScrollText,
  Shield,
  SlidersHorizontal,
  Terminal,
  Users,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import {
  NumberInput,
  PasswordInput,
  SegmentedControl,
  Select,
  Switch,
  TagListEditor,
  Textarea,
  TextInput,
} from "@/components/ui/controls";
import {
  Badge,
  Button,
  DefinitionList,
  InlineError,
  Notice,
  PageHeader,
  Panel,
  PanelBody,
  PanelHeader,
  Skeleton,
} from "@/components/ui/primitives";
import { cn, formatBytes } from "@/lib/format";
import { backendTypeLabel, modeLabel } from "@/lib/i18n";
import { useApp } from "@/lib/store";
import type { ConfigMeta, ConfigSaveResponse, ThemeMode } from "@/lib/types";

type SectionId =
  | "general"
  | "bots"
  | "backends"
  | "identity"
  | "commands"
  | "replies"
  | "message"
  | "media"
  | "mail"
  | "security"
  | "logging"
  | "database"
  | "about";

interface SectionDef {
  id: SectionId;
  zh: string;
  en: string;
  icon: typeof SlidersHorizontal;
}

const SECTIONS: SectionDef[] = [
  { id: "general", zh: "通用设置", en: "General", icon: SlidersHorizontal },
  { id: "bots", zh: "Bot", en: "Bots", icon: Bot },
  { id: "backends", zh: "后端连接", en: "Backends", icon: Cable },
  { id: "identity", zh: "身份与绑定", en: "Identity", icon: Users },
  { id: "commands", zh: "用户命令", en: "Commands", icon: Terminal },
  { id: "replies", zh: "提示文案", en: "Reply Texts", icon: MessageCircle },
  { id: "message", zh: "消息协议", en: "Messages", icon: MessageSquare },
  { id: "media", zh: "媒体处理", en: "Media", icon: ImageIcon },
  { id: "mail", zh: "邮件认证", en: "Email & OTP", icon: Mail },
  { id: "security", zh: "安全", en: "Security", icon: Shield },
  { id: "logging", zh: "日志", en: "Logging", icon: ScrollText },
  { id: "database", zh: "数据库与备份", en: "Database", icon: Database },
  { id: "about", zh: "关于", en: "About", icon: Info },
];

interface ReplyFieldDef {
  key: string;
  zh: string;
  en: string;
  descZh?: string;
  descEn?: string;
  placeholders?: string[];
  required?: string[];
  singleLine?: boolean;
  maxLen?: number;
}

const REPLY_GROUPS: Array<{
  id: string;
  zh: string;
  en: string;
  descZh: string;
  descEn: string;
  icon: typeof MessageCircle;
  fields: ReplyFieldDef[];
}> = [
  {
    id: "binding",
    zh: "绑定与验证回复",
    en: "Binding & verification replies",
    descZh: "用户私聊或群聊执行绑定、验证、关联、解绑等命令时返回的消息",
    descEn: "Replies sent to users during bind, verify, link, and unbind commands",
    icon: MessageCircle,
    fields: [
      {
        key: "code_sent",
        zh: "验证码已发送",
        en: "Verification code sent",
        placeholders: ["{email}", "{expires}", "{verify_cmd}"],
      },
      {
        key: "verify_success",
        zh: "验证成功",
        en: "Verification succeeded",
        placeholders: ["{link_cmd}", "{status_cmd}", "{vid}"],
      },
      {
        key: "link_token",
        zh: "群聊关联口令",
        en: "Group link token",
        descZh: "必须保留 {token}，否则用户无法获得一次性关联口令。",
        descEn: "Must include {token} so users receive the one-time link token.",
        placeholders: ["{link_cmd}", "{token}"],
        required: ["{token}"],
      },
      {
        key: "link_success",
        zh: "群聊身份已关联",
        en: "Group identity linked",
      },
      {
        key: "private_only",
        zh: "仅限私聊提示",
        en: "Private chat only",
      },
      {
        key: "status_text",
        zh: "绑定状态查询",
        en: "Binding status",
        placeholders: ["{vid}", "{qq}", "{method}"],
      },
      {
        key: "unbind_confirm",
        zh: "解绑确认提示",
        en: "Unbind confirmation",
        placeholders: ["{unbind_cmd}"],
      },
      {
        key: "unbind_success",
        zh: "解绑成功",
        en: "Unbound",
      },
      {
        key: "rebind_confirm",
        zh: "换绑确认提示",
        en: "Rebind confirmation",
        placeholders: ["{rebind_cmd}"],
      },
      {
        key: "help_text",
        zh: "帮助命令输出",
        en: "Help command output",
        placeholders: ["{bind_cmd}", "{verify_cmd}", "{status_cmd}", "{unbind_cmd}", "{rebind_cmd}", "{link_cmd}"],
      },
      {
        key: "binding_disabled",
        zh: "绑定功能已关闭",
        en: "Binding disabled",
      },
      {
        key: "bound_unverified",
        zh: "免认证绑定成功",
        en: "Bound without verification",
      },
      {
        key: "smtp_unconfigured",
        zh: "SMTP 未配置提示",
        en: "SMTP unconfigured",
      },
      {
        key: "admin_submitted",
        zh: "已提交人工审核",
        en: "Submitted for approval",
      },
      {
        key: "email_send_failed",
        zh: "邮件发送失败提示",
        en: "Email delivery failed",
      },
    ],
  },
  {
    id: "email",
    zh: "邮件验证码模板",
    en: "OTP email template",
    descZh: "通过 SMTP 发送至用户 QQ 邮箱的标题与正文（正文自动转义 HTML）",
    descEn: "Subject and body sent via SMTP to the user's QQ mailbox",
    icon: Mail,
    fields: [
      {
        key: "email_subject",
        zh: "邮件主题",
        en: "Email subject",
        descZh: "单行文本，不超过 200 字节。",
        descEn: "Single-line text, up to 200 bytes.",
        singleLine: true,
        maxLen: 200,
      },
      {
        key: "email_body",
        zh: "邮件正文",
        en: "Email body",
        descZh: "必须保留 {code}，否则用户无法收到验证码。",
        descEn: "Must include {code} so users receive their OTP code.",
        placeholders: ["{code}", "{expires}"],
        required: ["{code}"],
      },
    ],
  },
  {
    id: "errors",
    zh: "命令错误提示",
    en: "Command error messages",
    descZh: "仅影响私聊/群聊中直接回复给用户的绑定命令报错文案，不影响 OneBot API 返回码与日志",
    descEn: "Only affects chat replies when a binding command fails; API codes and logs remain unchanged",
    icon: AlertTriangle,
    fields: [
      {
        key: "err_invalid",
        zh: "参数或格式错误（1400）",
        en: "Invalid format or code (1400)",
        descZh: "QQ 号格式错误或验证码不匹配时回复。",
        descEn: "Shown on invalid QQ number or mismatched OTP code.",
      },
      {
        key: "err_missing",
        zh: "未找到身份或消息（1404）",
        en: "Not found (1404)",
      },
      {
        key: "err_conflict",
        zh: "身份冲突或状态不匹配（1409）",
        en: "Conflict or state mismatch (1409)",
      },
      {
        key: "err_denied",
        zh: "权限不足（1403）",
        en: "Permission denied (1403)",
      },
      {
        key: "err_expired",
        zh: "上下文失效或次数耗尽（1410）",
        en: "Expired or attempts exhausted (1410)",
      },
      {
        key: "err_rate",
        zh: "请求过于频繁（1429）",
        en: "Rate limited (1429)",
      },
      {
        key: "err_internal",
        zh: "内部处理失败（1500）",
        en: "Internal error (1500)",
      },
    ],
  },
];

type DraftMap = Record<string, Record<string, unknown>>;

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

function buildBaseline(meta: ConfigMeta): DraftMap {
  return {
    server: { log_level: meta.server.log_level, json: meta.server.json },
    database: { busy_timeout_ms: meta.database.busy_timeout_ms },
    identity: {
      mode: meta.identity.mode,
      verification: meta.identity.verification,
      allow_group_binding: meta.identity.allow_group_binding,
      virtual_id_length: meta.identity.virtual_id_length,
      group_id_length: meta.identity.group_id_length,
      protected_qq: [...meta.identity.protected_qq],
      reserved_ids: [...meta.identity.reserved_ids],
      whitelist: [...meta.identity.whitelist],
    },
    "identity.commands": { ...meta.identity.commands },
    "identity.prompt": { ...meta.identity.prompt },
    "identity.messages": { ...meta.identity.messages },
    message: { ...meta.message },
    media: { ...meta.media },
    verification: { ...meta.verification },
    smtp: {
      enabled: meta.smtp.enabled,
      host: meta.smtp.host,
      port: meta.smtp.port,
    },
  };
}

function FieldFrame({
  label,
  description,
  dirty,
  live,
  defaultValue,
  onResetDefault,
  resetLabel,
  restartLabel,
  children,
}: {
  label: ReactNode;
  description?: ReactNode;
  dirty?: boolean;
  live?: boolean;
  defaultValue?: unknown;
  onResetDefault?: () => void;
  resetLabel: string;
  liveLabel?: string;
  restartLabel: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-2 rounded-xl border p-3.5 transition-colors duration-150",
        dirty ? "border-warning/45 bg-warning-soft/25" : "border-border bg-muted/25",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {dirty && <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" />}
          <span className="text-[13px] font-medium text-foreground">{label}</span>
          {!live && (
            <Badge tone="neutral" size="xs" variant="outline">
              {restartLabel}
            </Badge>
          )}
        </div>
        {onResetDefault && defaultValue !== undefined && (
          <button
            type="button"
            onClick={onResetDefault}
            className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            title={`${resetLabel}: ${JSON.stringify(defaultValue)}`}
          >
            <RotateCcw className="size-3" />
            {resetLabel}
          </button>
        )}
      </div>
      {children}
      {description && <p className="text-xs leading-4.5 text-muted-foreground">{description}</p>}
    </div>
  );
}

export function SettingsPage() {
  const {
    config,
    configLoading,
    configError,
    loadConfig,
    applyConfigResponse,
    call,
    refresh,
    confirm,
    toast,
    setPage,
    setConfigDirty,
    prefs,
    updatePrefs,
    setTheme,
    locale,
    data,
    logout,
    tr,
  } = useApp();

  const reduce = useReducedMotion();
  const [section, setSection] = useState<SectionId>("identity");
  const [draft, setDraft] = useState<DraftMap>({});
  const [writeOnly, setWriteOnly] = useState({
    smtp_username: "",
    smtp_from: "",
    smtp_password: "",
    webui_password: "",
    log_dir: "",
    clear_log_dir: false,
  });
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState("");

  const meta = config?.meta ?? null;
  const baseline = useMemo(() => (meta ? buildBaseline(meta) : {}), [meta]);

  useEffect(() => {
    if (!config && !configLoading) void loadConfig();
  }, [config, configLoading, loadConfig]);

  useEffect(() => {
    if (meta) {
      setDraft(buildBaseline(meta));
      setWriteOnly({ smtp_username: "", smtp_from: "", smtp_password: "", webui_password: "", log_dir: "", clear_log_dir: false });
      setSaveErr("");
    }
  }, [meta]);

  const changes = useMemo(() => {
    const out: Record<string, Record<string, unknown>> = {};
    for (const [group, fields] of Object.entries(draft)) {
      const baseGroup = baseline[group] ?? {};
      for (const [k, v] of Object.entries(fields)) {
        if (!deepEqual(v, baseGroup[k])) {
          if (!out[group]) out[group] = {};
          out[group][k] = v;
        }
      }
    }
    if (writeOnly.smtp_username.trim()) {
      out.smtp = { ...(out.smtp ?? {}), username: writeOnly.smtp_username.trim() };
    }
    if (writeOnly.smtp_from.trim()) {
      out.smtp = { ...(out.smtp ?? {}), from: writeOnly.smtp_from.trim() };
    }
    if (writeOnly.smtp_password.trim()) {
      out.smtp = { ...(out.smtp ?? {}), password: writeOnly.smtp_password.trim() };
    }
    if (writeOnly.webui_password.trim()) {
      out.webui = { ...(out.webui ?? {}), password: writeOnly.webui_password.trim() };
    }
    if (writeOnly.log_dir.trim()) {
      out.server = { ...(out.server ?? {}), log_dir: writeOnly.log_dir.trim() };
    } else if (writeOnly.clear_log_dir) {
      out.server = { ...(out.server ?? {}), clear_log_dir: true };
    }
    return out;
  }, [baseline, draft, writeOnly]);

  const changeList = useMemo(() => {
    const list: string[] = [];
    for (const [g, fields] of Object.entries(changes)) {
      for (const k of Object.keys(fields)) list.push(`${g}.${k}`);
    }
    return list;
  }, [changes]);

  const dirty = changeList.length > 0;
  const needsRestart = changeList.some(
    (p) =>
      p.startsWith("database.") ||
      p === "server.json" ||
      p === "server.log_dir" ||
      p === "server.clear_log_dir" ||
      p === "webui.listen" ||
      p === "webui.enabled",
  );

  useEffect(() => {
    setConfigDirty(dirty);
    return () => setConfigDirty(false);
  }, [dirty, setConfigDirty]);

  const getVal = <T,>(group: string, key: string, fallback: T): T => {
    const v = draft[group]?.[key];
    return v === undefined ? fallback : (v as T);
  };

  const setVal = (group: string, key: string, value: unknown) => {
    setSaveErr("");
    setDraft((prev) => ({
      ...prev,
      [group]: { ...(prev[group] ?? {}), [key]: value },
    }));
  };

  const isDirty = (group: string, key: string) =>
    Boolean(changes[group] && Object.prototype.hasOwnProperty.call(changes[group], key));

  const getDefault = (group: string, key: string) => meta?.defaults?.[group]?.[key];

  const resetField = (group: string, key: string) => {
    const def = getDefault(group, key);
    if (def !== undefined) setVal(group, key, Array.isArray(def) ? [...def] : def);
  };

  const discardAll = () => {
    if (!meta) return;
    confirm({
      title: tr("放弃所有未保存修改", "Discard all changes"),
      description: tr(
        `将丢弃 ${changeList.length} 项未保存修改并恢复为磁盘当前配置。`,
        `Reverts ${changeList.length} unsaved change(s) back to the last saved configuration.`,
      ),
      tone: "warning",
      confirmLabel: tr("放弃修改", "Discard"),
      onConfirm: () => {
        setDraft(buildBaseline(meta));
        setWriteOnly({ smtp_username: "", smtp_from: "", smtp_password: "", webui_password: "", log_dir: "", clear_log_dir: false });
        setSaveErr("");
      },
    });
  };

  const executeSave = async () => {
    if (!config || !dirty || saving) return;
    setSaving(true);
    setSaveErr("");
    try {
      const res = await call<ConfigSaveResponse>("config_save", {
        confirm: true,
        revision: config.revision,
        changes,
      });
      if (res.error) {
        setSaveErr(res.error);
        toast("destructive", tr("配置未保存", "Save rejected"), res.error);
        return;
      }
      applyConfigResponse(res);
      if (res.reload_errors && res.reload_errors.length > 0) {
        toast(
          "warning",
          tr("已保存，但部分项目热重载失败", "Saved with reload warnings"),
          res.reload_errors.join("；"),
        );
      } else if (res.password_updated) {
        toast(
          "success",
          tr("配置已保存 · 管理台密码已即时更新", "Saved · Admin password updated live"),
          tr("当前会话将失效，请使用新密码重新登录。", "Please sign in again with the new password."),
        );
      } else if (res.restart) {
        toast("success", tr("配置已保存 · 重启 Kasane 后生效", "Saved · Restart Kasane to apply"));
      } else {
        toast("success", tr("配置已保存 · 已即时热重载生效", "Saved · Applied live"));
      }
      void refresh(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setSaveErr(msg);
      toast("destructive", tr("保存失败", "Save failed"), msg);
    } finally {
      setSaving(false);
    }
  };

  const requestSave = () => {
    if (!dirty) return;
    confirm({
      title: tr("确认写入配置文件", "Save configuration changes"),
      description: needsRestart
        ? tr(
            "将在同目录创建权限为 0600 的配置备份，校验通过后原子替换 config.toml。此次包含需重启项（数据库 / 日志格式或目录）。",
            "Creates a 0600 backup, validates all fields, and atomically replaces config.toml. Contains restart-only settings.",
          )
        : tr(
            "将在同目录创建权限为 0600 的配置备份，校验通过后原子替换 config.toml，并立即热重载生效，无需重启。",
            "Creates a 0600 backup, validates, writes config.toml, and hot-reloads immediately without restart.",
          ),
      details: changeList,
      confirmLabel: tr("确认保存", "Save changes"),
      onConfirm: executeSave,
    });
  };

  const liveLbl = tr("即时生效", "Live");
  const rstLbl = tr("需重启", "Restart");
  const defLbl = tr("恢复默认", "Default");

  const cmdValues = draft["identity.commands"] ?? {};
  const cmdConflict = useMemo(() => {
    const vals = Object.values(cmdValues).map((v) => String(v ?? "").trim());
    const nonEmpty = vals.filter(Boolean);
    return new Set(nonEmpty).size !== nonEmpty.length;
  }, [cmdValues]);

  const replyFieldError = (f: ReplyFieldDef): string | undefined => {
    const raw = getVal("identity.messages", f.key, "");
    if (!raw.trim()) {
      return tr("文案不能为空", "Message cannot be empty");
    }
    if (f.singleLine && /[\r\n]/.test(raw)) {
      return tr("邮件主题不能换行", "Subject must be a single line");
    }
    const maxLen = f.maxLen ?? 2048;
    if (new TextEncoder().encode(raw).length > maxLen) {
      return tr(`长度超过 ${maxLen} 字节限制`, `Exceeds ${maxLen}-byte limit`);
    }
    for (const token of f.required ?? []) {
      if (!raw.includes(token)) {
        return tr(`必须包含 ${token} 占位符`, `Must include ${token}`);
      }
    }
    return undefined;
  };

  const replyInvalid = useMemo(() => {
    if (!draft["identity.messages"]) return false;
    return REPLY_GROUPS.some((g) => g.fields.some((f) => Boolean(replyFieldError(f))));
  }, [draft, locale]);

  const handleBackup = () => {
    confirm({
      title: tr("创建数据库快照备份", "Create database backup"),
      description: tr(
        "在数据库同目录写入权限为 0600 的 SQLite 快照备份。",
        "Creates a 0600 SQLite snapshot beside the active database.",
      ),
      confirmLabel: tr("立即备份", "Backup now"),
      onConfirm: async () => {
        await call("backup", { confirm: true });
        toast("success", tr("快照备份已创建", "Backup created"));
      },
    });
  };

  const renderSection = () => {
    if (section === "general") {
      return (
        <Panel>
          <PanelHeader
            title={tr("通用设置", "General preferences")}
            description={tr("仅保存在当前浏览器，不影响服务端配置", "Stored locally in this browser")}
            icon={<SlidersHorizontal />}
          />
          <PanelBody className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/25 p-3.5">
              <div>
                <p className="text-[13px] font-medium text-foreground">{tr("界面主题", "Theme")}</p>
                <p className="text-xs text-muted-foreground">
                  {tr("默认使用 Inverted-World 暗色配色", "Defaults to Inverted-World dark palette")}
                </p>
              </div>
              <SegmentedControl
                value={prefs.theme}
                onChange={(v) => setTheme(v as ThemeMode)}
                options={[
                  { value: "dark", label: tr("暗色", "Dark") },
                  { value: "light", label: tr("亮色", "Light") },
                  { value: "system", label: tr("跟随系统", "System") },
                ]}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/25 p-3.5">
              <div>
                <p className="text-[13px] font-medium text-foreground">{tr("界面语言", "Language")}</p>
                <p className="text-xs text-muted-foreground">
                  {tr("切换中英文管理界面", "Switch between Chinese and English")}
                </p>
              </div>
              <SegmentedControl
                value={prefs.locale}
                onChange={(v) => updatePrefs({ locale: v })}
                options={[
                  { value: "zh", label: "简体中文" },
                  { value: "en", label: "English" },
                ]}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-border bg-muted/25 p-3.5">
                <Switch
                  size="sm"
                  checked={prefs.autoRefresh}
                  onChange={(v) => updatePrefs({ autoRefresh: v })}
                  label={tr("自动轮询运行指标", "Auto-refresh metrics")}
                  description={tr("每 4 秒静默同步概览状态，不重置滚动或输入框", "Polls every 4s without resetting focus")}
                />
              </div>
              <div className="rounded-xl border border-border bg-muted/25 p-3.5">
                <Switch
                  size="sm"
                  checked={prefs.sidebarPinned}
                  onChange={(v) => updatePrefs({ sidebarPinned: v })}
                  label={tr("固定展开侧边栏", "Pin sidebar open")}
                  description={tr("关闭后悬停侧栏自动展开", "Hover to expand when unpinned")}
                />
              </div>
            </div>
          </PanelBody>
        </Panel>
      );
    }

    if (!meta) {
      if (configError) {
        return (
          <Notice
            tone="destructive"
            actions={
              <Button size="xs" variant="secondary" iconStart={<RefreshCw />} onClick={() => void loadConfig()}>
                {tr("重试", "Retry")}
              </Button>
            }
          >
            {configError}
          </Notice>
        );
      }
      return (
        <Panel>
          <PanelBody className="flex flex-col gap-3">
            <Skeleton className="h-6 w-40" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </PanelBody>
        </Panel>
      );
    }

    switch (section) {
      case "bots":
        return (
          <Panel>
            <PanelHeader
              title={tr("Bot 实例", "Bot instances")}
              description={tr("配置文件中的全部 QQ 官方 Bot 摘要", "Overview of configured bots")}
              icon={<Bot />}
              actions={
                <Button variant="primary" size="xs" iconEnd={<ArrowRight />} onClick={() => setPage("bots")}>
                  {tr("管理 / 新增 Bot", "Manage bots")}
                </Button>
              }
            />
            <PanelBody className="flex flex-col gap-2.5">
              {meta.bots.length === 0 ? (
                <p className="text-xs text-muted-foreground">{tr("尚未配置 Bot。", "No bots configured.")}</p>
              ) : (
                meta.bots.map((b) => (
                  <div
                    key={b.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3.5 py-2.5"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-semibold text-foreground">{b.id}</span>
                        <Badge tone={b.enabled ? "success" : "neutral"} size="xs" dot>
                          {b.enabled ? tr("已启用", "Enabled") : tr("已禁用", "Disabled")}
                        </Badge>
                        <Badge variant="outline" size="xs">{b.transport}</Badge>
                      </div>
                      <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                        AppID {b.app_id} · {modeLabel(b.mode, locale)} · {b.backends.length} {tr("后端", "backends")}
                      </p>
                    </div>
                    <Button variant="ghost" size="xs" onClick={() => setPage("bots")}>
                      {tr("编辑", "Edit")}
                    </Button>
                  </div>
                ))
              )}
            </PanelBody>
          </Panel>
        );

      case "backends":
        return (
          <Panel>
            <PanelHeader
              title={tr("后端连接", "Backend connections")}
              description={tr("各 Bot 关联的 OneBot v11 传输路由", "Configured OneBot v11 backend routes")}
              icon={<Cable />}
              actions={
                <Button variant="primary" size="xs" iconEnd={<ArrowRight />} onClick={() => setPage("backends")}>
                  {tr("管理 / 新建连接", "Manage backends")}
                </Button>
              }
            />
            <PanelBody className="flex flex-col gap-2.5">
              {meta.bots.flatMap((b) => b.backends.map((be) => ({ bot: b.id, be }))).map(({ bot, be }) => (
                <div
                  key={`${bot}:${be.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-semibold text-foreground">
                        {bot} / {be.id}
                      </span>
                      <Badge tone={be.enabled ? "success" : "neutral"} size="xs" dot>
                        {be.enabled ? tr("启用", "On") : tr("停用", "Off")}
                      </Badge>
                      <Badge variant="outline" size="xs">{backendTypeLabel(be.type, locale)}</Badge>
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                      {be.url_preview || `${be.listen}${be.path}` || "—"}
                    </p>
                  </div>
                  <Button variant="ghost" size="xs" onClick={() => setPage("backends")}>
                    {tr("编辑", "Edit")}
                  </Button>
                </div>
              ))}
            </PanelBody>
          </Panel>
        );

      case "identity":
        return (
          <div className="flex flex-col gap-4">
            <Panel>
              <PanelHeader
                title={tr("身份与绑定策略", "Identity & binding")}
                description={tr("控制虚拟 ID 长度、绑定模式与受保护/白名单号码", "Virtual ID sizing, binding rules and ID lists")}
                icon={<Users />}
              />
              <PanelBody className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <FieldFrame
                  label={tr("全局绑定模式", "Binding mode")}
                  live
                  dirty={isDirty("identity", "mode")}
                  defaultValue={getDefault("identity", "mode")}
                  onResetDefault={() => resetField("identity", "mode")}
                  resetLabel={defLbl}
                  liveLabel={liveLbl}
                  restartLabel={rstLbl}
                  description={tr("强制绑定模式下若使用邮箱认证，必须先启用 SMTP。", "Required mode with qq_email requires SMTP enabled.")}
                >
                  <Select
                    value={getVal("identity", "mode", "optional")}
                    onChange={(v) => setVal("identity", "mode", v)}
                    options={[
                      { value: "disabled", label: tr("禁用绑定（仅虚拟号）", "Disabled") },
                      { value: "optional", label: tr("可选绑定", "Optional") },
                      { value: "required", label: tr("强制绑定", "Required") },
                    ]}
                  />
                </FieldFrame>

                <FieldFrame
                  label={tr("认证方式", "Verification method")}
                  live
                  dirty={isDirty("identity", "verification")}
                  defaultValue={getDefault("identity", "verification")}
                  onResetDefault={() => resetField("identity", "verification")}
                  resetLabel={defLbl}
                  liveLabel={liveLbl}
                  restartLabel={rstLbl}
                >
                  <Select
                    value={getVal("identity", "verification", "qq_email")}
                    onChange={(v) => setVal("identity", "verification", v)}
                    options={[
                      { value: "qq_email", label: tr("QQ 邮箱验证码（推荐）", "QQ Email OTP") },
                      { value: "admin", label: tr("管理员人工审批", "Admin approval") },
                      { value: "none", label: tr("免认证（高风险）", "None (Risk)") },
                    ]}
                  />
                </FieldFrame>

                <div className="md:col-span-2">
                  <FieldFrame
                    label={tr("允许群聊绑定", "Allow group binding")}
                    live
                    dirty={isDirty("identity", "allow_group_binding")}
                    defaultValue={getDefault("identity", "allow_group_binding")}
                    onResetDefault={() => resetField("identity", "allow_group_binding")}
                    resetLabel={defLbl}
                    restartLabel={rstLbl}
                    description={tr(
                      "开启后群聊内可执行全部绑定命令（含 /bind、/bindcode、/unbind、/rebind、/mybind、/bindhelp 与生成 /link 口令）。注意真实 QQ 号、验证码与关联口令会留在群记录中。邮箱认证模式下，新场景验证通过且目标 QQ 已被另一已认证身份绑定时会自动合并。",
                      "Allows all binding commands in group chats (including generating /link tokens). QQ numbers, OTP codes, and link tokens will be visible in group history. In qq_email mode, verifying an already-verified QQ from an unbound scene auto-merges it.",
                    )}
                  >
                    <Switch
                      size="sm"
                      name="identity.allow_group_binding"
                      checked={getVal("identity", "allow_group_binding", true)}
                      onChange={(v) => setVal("identity", "allow_group_binding", v)}
                      label={tr("允许在群聊内使用全部绑定命令", "Enable all binding commands in groups")}
                    />
                  </FieldFrame>
                </div>

                <FieldFrame
                  label={tr("虚拟用户 ID 长度", "Virtual ID length")}
                  live
                  dirty={isDirty("identity", "virtual_id_length")}
                  defaultValue={getDefault("identity", "virtual_id_length")}
                  onResetDefault={() => resetField("identity", "virtual_id_length")}
                  resetLabel={defLbl}
                  liveLabel={liveLbl}
                  restartLabel={rstLbl}
                  description={tr("范围 8–12 位数字；变更仅影响新分配身份。", "8–12 digits; applies to newly allocated users.")}
                >
                  <NumberInput
                    name="identity.virtual_id_length"
                    min={8}
                    max={12}
                    value={getVal("identity", "virtual_id_length", 12)}
                    onChange={(v) => setVal("identity", "virtual_id_length", Number(v))}
                  />
                </FieldFrame>

                <FieldFrame
                  label={tr("虚拟群 ID 长度", "Group ID length")}
                  live
                  dirty={isDirty("identity", "group_id_length")}
                  defaultValue={getDefault("identity", "group_id_length")}
                  onResetDefault={() => resetField("identity", "group_id_length")}
                  resetLabel={defLbl}
                  liveLabel={liveLbl}
                  restartLabel={rstLbl}
                  description={tr("范围 8–12 位数字。", "8–12 digits.")}
                >
                  <NumberInput
                    min={8}
                    max={12}
                    value={getVal("identity", "group_id_length", 12)}
                    onChange={(v) => setVal("identity", "group_id_length", Number(v))}
                  />
                </FieldFrame>

                <div className="md:col-span-2 grid grid-cols-1 gap-3">
                  <FieldFrame
                    label={tr("受保护 QQ 号列表", "Protected QQ numbers")}
                    live
                    dirty={isDirty("identity", "protected_qq")}
                    defaultValue={getDefault("identity", "protected_qq")}
                    onResetDefault={() => resetField("identity", "protected_qq")}
                    resetLabel={defLbl}
                    liveLabel={liveLbl}
                    restartLabel={rstLbl}
                    description={tr("禁止普通自助流程占用或免认证绑定的 QQ 号。", "Numbers blocked from self-service unverified binding.")}
                  >
                    <TagListEditor
                      numeric
                      values={getVal<number[]>("identity", "protected_qq", []).map(String)}
                      placeholder="10001"
                      addLabel={tr("添加", "Add")}
                      emptyHint={tr("暂无受保护 QQ", "Empty")}
                      onChange={(arr) => setVal("identity", "protected_qq", arr.map(Number))}
                    />
                  </FieldFrame>
                  <FieldFrame
                    label={tr("保留虚拟号段", "Reserved virtual IDs")}
                    live
                    dirty={isDirty("identity", "reserved_ids")}
                    defaultValue={getDefault("identity", "reserved_ids")}
                    onResetDefault={() => resetField("identity", "reserved_ids")}
                    resetLabel={defLbl}
                    liveLabel={liveLbl}
                    restartLabel={rstLbl}
                  >
                    <TagListEditor
                      numeric
                      values={getVal<number[]>("identity", "reserved_ids", []).map(String)}
                      placeholder="99999999"
                      addLabel={tr("添加", "Add")}
                      emptyHint={tr("暂无保留号", "Empty")}
                      onChange={(arr) => setVal("identity", "reserved_ids", arr.map(Number))}
                    />
                  </FieldFrame>
                  <FieldFrame
                    label={tr("免强制绑定白名单（虚拟 ID）", "Bypass whitelist (virtual IDs)")}
                    live
                    dirty={isDirty("identity", "whitelist")}
                    defaultValue={getDefault("identity", "whitelist")}
                    onResetDefault={() => resetField("identity", "whitelist")}
                    resetLabel={defLbl}
                    liveLabel={liveLbl}
                    restartLabel={rstLbl}
                  >
                    <TagListEditor
                      numeric
                      values={getVal<number[]>("identity", "whitelist", []).map(String)}
                      placeholder="100000000001"
                      addLabel={tr("添加", "Add")}
                      emptyHint={tr("无白名单用户", "Empty")}
                      onChange={(arr) => setVal("identity", "whitelist", arr.map(Number))}
                    />
                  </FieldFrame>
                </div>
              </PanelBody>
            </Panel>

            <Panel>
              <PanelHeader
                title={tr("绑定提示消息", "Binding prompt")}
                description={tr("未绑定用户在强制绑定模式下触发的自动提示", "Sent to unbound users in required mode")}
                icon={<CheckCircle2 />}
                actions={
                  <Button variant="ghost" size="xs" iconEnd={<ArrowRight />} onClick={() => setSection("replies")}>
                    {tr("自定义全部提示文案", "Edit all reply texts")}
                  </Button>
                }
              />
              <PanelBody className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <FieldFrame
                  label={tr("启用绑定提示", "Prompt enabled")}
                  live
                  dirty={isDirty("identity.prompt", "enabled")}
                  defaultValue={getDefault("identity.prompt", "enabled")}
                  onResetDefault={() => resetField("identity.prompt", "enabled")}
                  resetLabel={defLbl}
                  liveLabel={liveLbl}
                  restartLabel={rstLbl}
                >
                  <Switch
                    size="sm"
                    checked={getVal("identity.prompt", "enabled", true)}
                    onChange={(v) => setVal("identity.prompt", "enabled", v)}
                    label={tr("未绑定时自动发送提示", "Reply with binding instructions")}
                  />
                </FieldFrame>

                <FieldFrame
                  label={tr("提示冷却时间", "Cooldown seconds")}
                  live
                  dirty={isDirty("identity.prompt", "cooldown_seconds")}
                  defaultValue={getDefault("identity.prompt", "cooldown_seconds")}
                  onResetDefault={() => resetField("identity.prompt", "cooldown_seconds")}
                  resetLabel={defLbl}
                  liveLabel={liveLbl}
                  restartLabel={rstLbl}
                >
                  <NumberInput
                    name="identity.prompt.cooldown_seconds"
                    min={0}
                    suffix="s"
                    value={getVal("identity.prompt", "cooldown_seconds", 60)}
                    onChange={(v) => setVal("identity.prompt", "cooldown_seconds", Number(v))}
                  />
                </FieldFrame>

                <div className="md:col-span-2">
                  <FieldFrame
                    label={tr("提示文案", "Prompt message")}
                    live
                    dirty={isDirty("identity.prompt", "message")}
                    defaultValue={getDefault("identity.prompt", "message")}
                    onResetDefault={() => resetField("identity.prompt", "message")}
                    resetLabel={defLbl}
                    liveLabel={liveLbl}
                    restartLabel={rstLbl}
                  >
                    <Textarea
                      rows={3}
                      value={getVal("identity.prompt", "message", "")}
                      onChange={(v) => setVal("identity.prompt", "message", v)}
                    />
                  </FieldFrame>
                </div>
              </PanelBody>
            </Panel>
          </div>
        );

      case "commands":
        return (
          <Panel>
            <PanelHeader
              title={tr("用户绑定命令", "User commands")}
              description={tr("自定义私聊/群聊触发指令，不得包含空格且不可重复", "Unique non-whitespace command prefixes")}
              icon={<Terminal />}
            />
            <PanelBody className="flex flex-col gap-3">
              {cmdConflict && (
                <Notice tone="destructive">
                  {tr("存在重复的命令名称，请修改后再保存。", "Duplicate command names detected.")}
                </Notice>
              )}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {([
                  ["bind", tr("发起绑定", "Bind command")],
                  ["verify", tr("提交验证码", "Verify OTP")],
                  ["unbind", tr("解除绑定", "Unbind command")],
                  ["rebind", tr("更换绑定", "Rebind command")],
                  ["status", tr("查询状态", "Status command")],
                  ["help", tr("帮助说明", "Help command")],
                  ["link", tr("群聊关联", "Group link")],
                ] as const).map(([key, label]) => (
                  <FieldFrame
                    key={key}
                    label={label}
                    live
                    dirty={isDirty("identity.commands", key)}
                    defaultValue={getDefault("identity.commands", key)}
                    onResetDefault={() => resetField("identity.commands", key)}
                    resetLabel={defLbl}
                    liveLabel={liveLbl}
                    restartLabel={rstLbl}
                  >
                    <TextInput
                      mono
                      value={getVal("identity.commands", key, "")}
                      onChange={(v) => setVal("identity.commands", key, v)}
                    />
                  </FieldFrame>
                ))}
              </div>
            </PanelBody>
          </Panel>
        );

      case "replies":
        return (
          <div className="flex flex-col gap-4">
            <Notice tone="info">
              {tr(
                "可使用下方占位符按钮插入动态字段。所有修改保存后热重载生效；类似「机器人 API 未成功，retcode=1400」这类文案由下游 OneBot 后端生成，不在此处控制。",
                "Click placeholder chips to insert dynamic values. Changes hot-reload immediately. Messages like 'API failed, retcode=1400' are formatted by the downstream OneBot backend.",
              )}
            </Notice>
            {REPLY_GROUPS.map((group) => {
              const Icon = group.icon;
              const resetGroup = () => {
                setSaveErr("");
                setDraft((prev) => {
                  const next = { ...(prev["identity.messages"] ?? {}) };
                  for (const f of group.fields) {
                    const def = getDefault("identity.messages", f.key);
                    if (def !== undefined) next[f.key] = def;
                  }
                  return { ...prev, "identity.messages": next };
                });
              };
              return (
                <Panel key={group.id}>
                  <PanelHeader
                    title={locale === "zh" ? group.zh : group.en}
                    description={locale === "zh" ? group.descZh : group.descEn}
                    icon={<Icon />}
                    actions={
                      <Button variant="ghost" size="xs" iconStart={<RotateCcw />} onClick={resetGroup}>
                        {tr("本组恢复默认", "Reset group")}
                      </Button>
                    }
                  />
                  <PanelBody className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {group.fields.map((f) => {
                      const err = replyFieldError(f);
                      const val = getVal("identity.messages", f.key, "");
                      const wide = !f.singleLine && (f.placeholders?.length ?? 0) > 0;
                      return (
                        <div key={f.key} className={wide ? "md:col-span-2" : undefined}>
                          <FieldFrame
                            label={locale === "zh" ? f.zh : f.en}
                            description={locale === "zh" ? f.descZh : f.descEn}
                            live
                            dirty={isDirty("identity.messages", f.key)}
                            defaultValue={getDefault("identity.messages", f.key)}
                            onResetDefault={() => resetField("identity.messages", f.key)}
                            resetLabel={defLbl}
                            restartLabel={rstLbl}
                          >
                            {f.singleLine ? (
                              <TextInput
                                name={`identity.messages.${f.key}`}
                                value={val}
                                error={err}
                                onChange={(v) => setVal("identity.messages", f.key, v)}
                              />
                            ) : (
                              <Textarea
                                name={`identity.messages.${f.key}`}
                                rows={2}
                                value={val}
                                error={err}
                                onChange={(v) => setVal("identity.messages", f.key, v)}
                              />
                            )}
                            {f.placeholders && f.placeholders.length > 0 && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[11px] text-muted-foreground">
                                  {tr("插入变量：", "Variables:")}
                                </span>
                                {f.placeholders.map((ph) => {
                                  const used = val.includes(ph);
                                  const req = f.required?.includes(ph);
                                  return (
                                    <button
                                      key={ph}
                                      type="button"
                                      onClick={() => setVal("identity.messages", f.key, `${val}${ph}`)}
                                      className={cn(
                                        "cursor-pointer rounded-md border px-1.5 py-0.5 font-mono text-[11px] transition-colors",
                                        req && !used
                                          ? "border-destructive/50 bg-destructive-soft text-destructive-strong"
                                          : used
                                            ? "border-brand/30 bg-brand-soft text-brand-strong"
                                            : "border-border bg-background text-muted-foreground hover:border-border-strong hover:text-foreground",
                                      )}
                                    >
                                      {ph}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </FieldFrame>
                        </div>
                      );
                    })}
                  </PanelBody>
                </Panel>
              );
            })}
          </div>
        );

      case "message":
        return (
          <Panel>
            <PanelHeader
              title={tr("消息与协议转换", "Message & protocol")}
              description={tr("控制 OneBot 消息段格式、提及转换、回复上下文及隐私策略", "Format, mention handling, reply limits and caching")}
              icon={<MessageSquare />}
            />
            <PanelBody className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <FieldFrame
                label={tr("消息段格式", "Message format")}
                live
                dirty={isDirty("message", "format")}
                defaultValue={getDefault("message", "format")}
                onResetDefault={() => resetField("message", "format")}
                resetLabel={defLbl}
                liveLabel={liveLbl}
                restartLabel={rstLbl}
              >
                <Select
                  value={getVal("message", "format", "array")}
                  onChange={(v) => setVal("message", "format", v)}
                  options={[
                    { value: "array", label: tr("数组段（array，推荐）", "Segment array") },
                    { value: "string", label: tr("CQ 字符串（string）", "CQ string") },
                  ]}
                />
              </FieldFrame>

              <FieldFrame
                label={tr("Bot @提及处理", "Self mention mode")}
                live
                dirty={isDirty("message", "mention")}
                defaultValue={getDefault("message", "mention")}
                onResetDefault={() => resetField("message", "mention")}
                resetLabel={defLbl}
                liveLabel={liveLbl}
                restartLabel={rstLbl}
              >
                <Select
                  value={getVal("message", "mention", "strip")}
                  onChange={(v) => setVal("message", "mention", v)}
                  options={[
                    { value: "strip", label: tr("剥离前缀（strip）", "Strip") },
                    { value: "keep", label: tr("保留并转换（keep）", "Keep") },
                    { value: "at", label: tr("始终保留为 AT 段（at）", "Always AT") },
                  ]}
                />
              </FieldFrame>

              <FieldFrame
                label={tr("不支持的消息元素策略", "Unsupported elements")}
                live
                dirty={isDirty("message", "unsupported")}
                defaultValue={getDefault("message", "unsupported")}
                onResetDefault={() => resetField("message", "unsupported")}
                resetLabel={defLbl}
                liveLabel={liveLbl}
                restartLabel={rstLbl}
              >
                <Select
                  value={getVal("message", "unsupported", "reject")}
                  onChange={(v) => setVal("message", "unsupported", v)}
                  options={[
                    { value: "reject", label: tr("拒绝发送（reject）", "Reject") },
                    { value: "ignore", label: tr("忽略元素（ignore）", "Ignore") },
                    { value: "fallback_text", label: tr("降级为文本（fallback_text）", "Fallback text") },
                  ]}
                />
              </FieldFrame>

              <FieldFrame
                label={tr("单条被动回复上限", "Max replies per msg")}
                live
                dirty={isDirty("message", "max_replies")}
                defaultValue={getDefault("message", "max_replies")}
                onResetDefault={() => resetField("message", "max_replies")}
                resetLabel={defLbl}
                liveLabel={liveLbl}
                restartLabel={rstLbl}
              >
                <NumberInput
                  min={1}
                  value={getVal("message", "max_replies", 5)}
                  onChange={(v) => setVal("message", "max_replies", Number(v))}
                />
              </FieldFrame>

              <FieldFrame
                label={tr("可回复上下文有效期", "Context TTL")}
                live
                dirty={isDirty("message", "context_ttl_seconds")}
                defaultValue={getDefault("message", "context_ttl_seconds")}
                onResetDefault={() => resetField("message", "context_ttl_seconds")}
                resetLabel={defLbl}
                liveLabel={liveLbl}
                restartLabel={rstLbl}
              >
                <NumberInput
                  min={1}
                  max={86400}
                  suffix="s"
                  value={getVal("message", "context_ttl_seconds", 300)}
                  onChange={(v) => setVal("message", "context_ttl_seconds", Number(v))}
                />
              </FieldFrame>

              <FieldFrame
                label={tr("消息元数据保留时间", "Message cache TTL")}
                live
                dirty={isDirty("message", "message_cache_ttl_seconds")}
                defaultValue={getDefault("message", "message_cache_ttl_seconds")}
                onResetDefault={() => resetField("message", "message_cache_ttl_seconds")}
                resetLabel={defLbl}
                liveLabel={liveLbl}
                restartLabel={rstLbl}
                description={tr("须大于或等于上下文有效期。", "Must be >= context TTL.")}
              >
                <NumberInput
                  min={1}
                  suffix="s"
                  value={getVal("message", "message_cache_ttl_seconds", 86400)}
                  onChange={(v) => setVal("message", "message_cache_ttl_seconds", Number(v))}
                />
              </FieldFrame>

              <div className="md:col-span-2">
                <FieldFrame
                  label={tr("记录消息正文", "Record message body")}
                  live
                  dirty={isDirty("message", "record_content")}
                  defaultValue={getDefault("message", "record_content")}
                  onResetDefault={() => resetField("message", "record_content")}
                  resetLabel={defLbl}
                  liveLabel={liveLbl}
                  restartLabel={rstLbl}
                  description={tr("默认关闭以保护用户隐私。开启后将支持 get_msg 返回历史正文。", "Disabled by default for privacy.")}
                >
                  <Switch
                    size="sm"
                    checked={getVal("message", "record_content", false)}
                    onChange={(v) => setVal("message", "record_content", v)}
                    label={tr("在 SQLite 中保存消息正文", "Persist message content in SQLite")}
                  />
                </FieldFrame>
              </div>
            </PanelBody>
          </Panel>
        );

      case "media":
        return (
          <div className="flex flex-col gap-4">
            <Panel>
              <PanelHeader
                title={tr("媒体处理", "Media handling")}
                description={tr("控制外部图片/文件下载体积与超时时间", "Download byte cap and timeout guardrails")}
                icon={<ImageIcon />}
              />
              <PanelBody className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <FieldFrame
                  label={tr("最大下载体积", "Max download size")}
                  live
                  dirty={isDirty("media", "max_download_bytes")}
                  defaultValue={getDefault("media", "max_download_bytes")}
                  onResetDefault={() => resetField("media", "max_download_bytes")}
                  resetLabel={defLbl}
                  liveLabel={liveLbl}
                  restartLabel={rstLbl}
                  description={`${tr("当前约", "Approx.")} ${formatBytes(getVal("media", "max_download_bytes", 5000000))} · ${tr("下载上限 20 MB（QQ 直接上传仍限 5 MB，可配合下方压缩）", "max 20 MB (QQ direct upload limit is 5 MB)")}`}
                >
                  <NumberInput
                    name="media.max_download_bytes"
                    min={1}
                    max={20000000}
                    suffix="B"
                    value={getVal("media", "max_download_bytes", 5000000)}
                    onChange={(v) => setVal("media", "max_download_bytes", Number(v))}
                  />
                </FieldFrame>

                <FieldFrame
                  label={tr("下载超时时间", "Download timeout")}
                  live
                  dirty={isDirty("media", "download_timeout_seconds")}
                  defaultValue={getDefault("media", "download_timeout_seconds")}
                  onResetDefault={() => resetField("media", "download_timeout_seconds")}
                  resetLabel={defLbl}
                  liveLabel={liveLbl}
                  restartLabel={rstLbl}
                  description={tr("范围 1–120 秒。", "1–120 seconds.")}
                >
                  <NumberInput
                    min={1}
                    max={120}
                    suffix="s"
                    value={getVal("media", "download_timeout_seconds", 30)}
                    onChange={(v) => setVal("media", "download_timeout_seconds", Number(v))}
                  />
                </FieldFrame>
              </PanelBody>
            </Panel>

            <Panel>
              <PanelHeader
                title={tr("PNG 图片压缩（oxipng）", "PNG compression (oxipng)")}
                description={tr("对超过预设体积的 PNG 图片进行无损压缩后再上传（仅作用于 PNG）", "Losslessly optimizes PNG images above the threshold before upload")}
                icon={<ImageIcon />}
              />
              <PanelBody className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="md:col-span-2">
                  <FieldFrame
                    label={tr("启用图片压缩", "Enable PNG compression")}
                    live
                    dirty={isDirty("media", "compress_enabled")}
                    defaultValue={getDefault("media", "compress_enabled")}
                    onResetDefault={() => resetField("media", "compress_enabled")}
                    resetLabel={defLbl}
                    restartLabel={rstLbl}
                    description={tr("在独立阻塞线程运行 oxipng；若压缩后未变小或失败则自动回退原图。建议搭配上方「最大下载体积」调至 10–20 MB 使用。", "Runs oxipng on a blocking thread and falls back to original bytes if larger or on error.")}
                  >
                    <Switch
                      size="sm"
                      checked={getVal("media", "compress_enabled", false)}
                      onChange={(v) => setVal("media", "compress_enabled", v)}
                      label={tr("超过阈值时使用 oxipng 压缩 PNG", "Compress PNG with oxipng when over threshold")}
                    />
                  </FieldFrame>
                </div>

                <FieldFrame
                  label={tr("压缩触发阈值", "Compression threshold")}
                  live
                  dirty={isDirty("media", "compress_threshold_bytes")}
                  defaultValue={getDefault("media", "compress_threshold_bytes")}
                  onResetDefault={() => resetField("media", "compress_threshold_bytes")}
                  resetLabel={defLbl}
                  restartLabel={rstLbl}
                  description={`${tr("当前约", "Approx.")} ${formatBytes(getVal("media", "compress_threshold_bytes", 2000000))} · ${tr("默认 2 MB（2000000 B）", "Default 2 MB (2,000,000 B)")}`}
                >
                  <NumberInput
                    name="media.compress_threshold_bytes"
                    min={1}
                    max={20000000}
                    suffix="B"
                    disabled={!getVal("media", "compress_enabled", false)}
                    value={getVal("media", "compress_threshold_bytes", 2000000)}
                    onChange={(v) => setVal("media", "compress_threshold_bytes", Number(v))}
                  />
                </FieldFrame>

                <FieldFrame
                  label={tr("压缩等级（preset）", "Compression preset")}
                  live
                  dirty={isDirty("media", "compress_level")}
                  defaultValue={getDefault("media", "compress_level")}
                  onResetDefault={() => resetField("media", "compress_level")}
                  resetLabel={defLbl}
                  restartLabel={rstLbl}
                  description={tr("等级越高压缩越狠，CPU 耗时越长；推荐 2。", "Higher levels save more bytes at higher CPU cost; 2 is recommended.")}
                >
                  <Select
                    disabled={!getVal("media", "compress_enabled", false)}
                    value={String(getVal("media", "compress_level", 2))}
                    onChange={(v) => setVal("media", "compress_level", Number(v))}
                    options={[
                      { value: "0", label: tr("0 · 最快", "0 · Fastest") },
                      { value: "1", label: tr("1 · 较快", "1 · Fast") },
                      { value: "2", label: tr("2 · 均衡（默认）", "2 · Balanced (default)") },
                      { value: "3", label: tr("3 · 稍强", "3 · Strong") },
                      { value: "4", label: tr("4 · 较强", "4 · Stronger") },
                      { value: "5", label: tr("5 · 很高", "5 · Very strong") },
                      { value: "6", label: tr("6 · 极限（最慢）", "6 · Max (slowest)") },
                    ]}
                  />
                </FieldFrame>
              </PanelBody>
            </Panel>
          </div>
        );

      case "mail":
        return (
          <div className="flex flex-col gap-4">
            <Panel>
              <PanelHeader
                title={tr("SMTP 邮件服务器", "SMTP configuration")}
                description={tr("账号、发件地址与密码均直接写入 config.toml（只写不回显）", "Credentials are stored in config.toml as write-only fields")}
                icon={<Mail />}
                actions={
                  <Button variant="secondary" size="xs" onClick={() => setPage("verification")}>
                    {tr("前往测试发信", "Test SMTP")}
                  </Button>
                }
              />
              <PanelBody className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="md:col-span-2">
                  <FieldFrame
                    label={tr("启用 SMTP 邮件发送", "Enable SMTP")}
                    live
                    dirty={isDirty("smtp", "enabled")}
                    defaultValue={getDefault("smtp", "enabled")}
                    onResetDefault={() => resetField("smtp", "enabled")}
                    resetLabel={defLbl}
                    liveLabel={liveLbl}
                    restartLabel={rstLbl}
                  >
                    <Switch
                      size="sm"
                      checked={getVal("smtp", "enabled", false)}
                      onChange={(v) => setVal("smtp", "enabled", v)}
                      label={tr("允许发送 QQ 邮箱验证码", "Allow OTP email delivery")}
                    />
                  </FieldFrame>
                </div>

                <FieldFrame
                  label={tr("SMTP 主机", "SMTP host")}
                  live
                  dirty={isDirty("smtp", "host")}
                  defaultValue={getDefault("smtp", "host")}
                  onResetDefault={() => resetField("smtp", "host")}
                  resetLabel={defLbl}
                  liveLabel={liveLbl}
                  restartLabel={rstLbl}
                >
                  <TextInput
                    mono
                    value={getVal("smtp", "host", "smtp.qq.com")}
                    onChange={(v) => setVal("smtp", "host", v)}
                  />
                </FieldFrame>

                <FieldFrame
                  label={tr("SMTP 端口", "SMTP port")}
                  live
                  dirty={isDirty("smtp", "port")}
                  defaultValue={getDefault("smtp", "port")}
                  onResetDefault={() => resetField("smtp", "port")}
                  resetLabel={defLbl}
                  liveLabel={liveLbl}
                  restartLabel={rstLbl}
                >
                  <NumberInput
                    min={1}
                    max={65535}
                    value={getVal("smtp", "port", 465)}
                    onChange={(v) => setVal("smtp", "port", Number(v))}
                  />
                </FieldFrame>

                <FieldFrame
                  label={tr("SMTP 账号（只写）", "Username (write-only)")}
                  live
                  dirty={Boolean(writeOnly.smtp_username.trim())}
                  resetLabel={defLbl}
                  liveLabel={liveLbl}
                  restartLabel={rstLbl}
                  description={
                    meta.smtp.username_configured
                      ? tr("当前已配置（出于安全不回显）。留空保持原值。", "Configured (hidden). Leave blank to keep.")
                      : tr("尚未配置。", "Not configured.")
                  }
                >
                  <TextInput
                    mono
                    placeholder={tr("留空保留原值", "Leave blank to keep")}
                    value={writeOnly.smtp_username}
                    onChange={(v) => setWriteOnly((w) => ({ ...w, smtp_username: v }))}
                  />
                </FieldFrame>

                <FieldFrame
                  label={tr("发件人邮箱 From（只写）", "Sender From (write-only)")}
                  live
                  dirty={Boolean(writeOnly.smtp_from.trim())}
                  resetLabel={defLbl}
                  liveLabel={liveLbl}
                  restartLabel={rstLbl}
                  description={
                    meta.smtp.from_configured
                      ? tr("当前已配置（出于安全不回显）。留空保持原值。", "Configured (hidden). Leave blank to keep.")
                      : tr("尚未配置。", "Not configured.")
                  }
                >
                  <TextInput
                    mono
                    placeholder="Kasane <bot@example.com>"
                    value={writeOnly.smtp_from}
                    onChange={(v) => setWriteOnly((w) => ({ ...w, smtp_from: v }))}
                  />
                </FieldFrame>

                <div className="md:col-span-2">
                  <FieldFrame
                    label={tr("SMTP 授权码 / 密码（只写）", "SMTP password (write-only)")}
                    live
                    dirty={Boolean(writeOnly.smtp_password.trim())}
                    resetLabel={defLbl}
                    liveLabel={liveLbl}
                    restartLabel={rstLbl}
                    description={
                      meta.smtp.password_env_present
                        ? tr("当前已配置（出于安全不回显）。留空保持原值。", "Configured (hidden). Leave blank to keep.")
                        : tr("尚未配置。直接写入 config.toml（0600 权限）。", "Not configured. Saved directly in config.toml (0600).")
                    }
                  >
                    <PasswordInput
                      autoComplete="new-password"
                      placeholder={tr("留空保留原值", "Leave blank to keep")}
                      value={writeOnly.smtp_password}
                      onChange={(v) => setWriteOnly((w) => ({ ...w, smtp_password: v }))}
                    />
                  </FieldFrame>
                </div>
              </PanelBody>
            </Panel>

            <Panel>
              <PanelHeader
                title={tr("验证码与频控参数", "OTP & rate limits")}
                icon={<Shield />}
              />
              <PanelBody className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {([
                  ["code_length", tr("验证码长度", "Code length"), 6, 10, "digits"],
                  ["expire_seconds", tr("有效期", "TTL"), 30, 3600, "s"],
                  ["resend_interval_seconds", tr("重发冷却", "Resend cooldown"), 0, 3600, "s"],
                  ["max_attempts", tr("最大尝试次数", "Max attempts"), 1, 50, ""],
                  ["max_per_user_per_hour", tr("单用户/小时", "Per user / hr"), 1, 500, ""],
                  ["max_per_email_per_hour", tr("单邮箱/小时", "Per email / hr"), 1, 500, ""],
                  ["global_per_hour", tr("全局/小时", "Global / hr"), 1, 10000, ""],
                ] as const).map(([k, lbl, min, max, suffix]) => (
                  <FieldFrame
                    key={k}
                    label={lbl}
                    live
                    dirty={isDirty("verification", k)}
                    defaultValue={getDefault("verification", k)}
                    onResetDefault={() => resetField("verification", k)}
                    resetLabel={defLbl}
                    liveLabel={liveLbl}
                    restartLabel={rstLbl}
                  >
                    <NumberInput
                      min={min}
                      max={max}
                      suffix={suffix || undefined}
                      value={getVal("verification", k, min)}
                      onChange={(v) => setVal("verification", k, Number(v))}
                    />
                  </FieldFrame>
                ))}
              </PanelBody>
            </Panel>
          </div>
        );

      case "security":
        return (
          <Panel>
            <PanelHeader
              title={tr("安全与访问控制", "Security posture")}
              description={tr("敏感凭据与监听地址仅展示脱敏状态", "Read-only summary of active security protections")}
              icon={<Shield />}
            />
            <PanelBody className="flex flex-col gap-4">
              {meta.identity.verification === "none" && (
                <Notice tone="warning" icon={<AlertTriangle className="size-4 shrink-0 text-warning-strong" />}>
                  {tr(
                    "警告：当前免认证绑定已开启，建议尽快切换至 qq_email 或 admin。",
                    "Warning: verification mode is none. Consider qq_email or admin.",
                  )}
                </Notice>
              )}
              <DefinitionList
                items={[
                  [tr("WebUI 状态", "WebUI"), meta.webui.enabled ? tr("已启用", "Enabled") : tr("已禁用", "Disabled")],
                  [tr("管理台监听地址", "Listen address"), <span className="font-mono">{meta.webui.listen}</span>],
                  [
                    tr("管理台密码", "Admin password"),
                    meta.webui.password_env_present ? (
                      <Badge tone="success" size="xs" dot>{tr("已在 config.toml 配置", "Configured in config.toml")}</Badge>
                    ) : (
                      <Badge tone="brand" size="xs" dot>{tr("使用数据库 Argon2 摘要", "Stored Argon2 hash")}</Badge>
                    ),
                  ],
                  [tr("会话机制", "Session"), "HttpOnly · SameSite=Strict · X-CSRF-Token"],
                  [tr("登录限流", "Rate limit"), tr("每分钟最多 6 次", "6 attempts / minute")],
                  [tr("配置写入保护", "Config safety"), tr("乐观锁 revision · 0600 备份 · 原子替换", "Revision lock · 0600 backup · atomic rename")],
                ]}
              />
              <FieldFrame
                label={tr("更新管理台密码（只写，至少 12 位）", "Update WebUI password (write-only, min 12 chars)")}
                live
                dirty={Boolean(writeOnly.webui_password.trim())}
                resetLabel={defLbl}
                liveLabel={liveLbl}
                restartLabel={rstLbl}
                description={tr(
                  "直接写入 config.toml 的 [webui].password 并立即刷新 Argon2 摘要（旧会话随即失效）；留空保持原值。",
                  "Saved to [webui].password and applied immediately (existing sessions expire). Leave blank to keep.",
                )}
              >
                <PasswordInput
                  autoComplete="new-password"
                  placeholder={tr("留空保留原值（至少 12 字符）", "Leave blank to keep (min 12 chars)")}
                  value={writeOnly.webui_password}
                  onChange={(v) => setWriteOnly((w) => ({ ...w, webui_password: v }))}
                />
              </FieldFrame>
              <Notice tone="info">
                {tr(
                  "所有配置均直接保存在 config.toml（权限 0600），不再读取 .env 文件。若手动使用 *_env 字段，仅读取 shell 环境变量。监听地址及自定义请求头部仍需在本地编辑。",
                  "All configuration lives in config.toml (0600). .env files are no longer loaded; explicit *_env fields read shell environment variables only.",
                )}
              </Notice>
            </PanelBody>
          </Panel>
        );

      case "logging":
        return (
          <Panel>
            <PanelHeader
              title={tr("日志输出", "Logging")}
              description={tr("控制 tracing 级别、JSON 格式及文件落盘目录", "Tracing filter, format and log directory")}
              icon={<ScrollText />}
              actions={
                <Button variant="secondary" size="xs" onClick={() => setPage("logs")}>
                  {tr("打开实时日志", "Live logs")}
                </Button>
              }
            />
            <PanelBody className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <FieldFrame
                label={tr("日志级别过滤器", "Log level filter")}
                live
                dirty={isDirty("server", "log_level")}
                defaultValue={getDefault("server", "log_level")}
                onResetDefault={() => resetField("server", "log_level")}
                resetLabel={defLbl}
                liveLabel={liveLbl}
                restartLabel={rstLbl}
                description={tr("例如 info、debug、warn、kasane=debug", "e.g. info, debug, warn, kasane=debug")}
              >
                <TextInput
                  mono
                  value={getVal("server", "log_level", "info")}
                  onChange={(v) => setVal("server", "log_level", v)}
                />
              </FieldFrame>

              <FieldFrame
                label={tr("JSON 结构化日志", "JSON format")}
                dirty={isDirty("server", "json")}
                defaultValue={getDefault("server", "json")}
                onResetDefault={() => resetField("server", "json")}
                resetLabel={defLbl}
                liveLabel={liveLbl}
                restartLabel={rstLbl}
              >
                <Switch
                  size="sm"
                  checked={getVal("server", "json", false)}
                  onChange={(v) => setVal("server", "json", v)}
                  label={tr("以 JSON 行格式输出", "Emit structured JSON lines")}
                />
              </FieldFrame>

              <div className="md:col-span-2">
                <FieldFrame
                  label={tr("日志文件目录（只写）", "Log directory (write-only)")}
                  dirty={Boolean(writeOnly.log_dir.trim() || writeOnly.clear_log_dir)}
                  resetLabel={defLbl}
                  liveLabel={liveLbl}
                  restartLabel={rstLbl}
                  description={
                    meta.server.log_dir_configured
                      ? tr("当前已配置滚动日志目录（按日切割保留 14 份）。留空保持原路径。", "Configured (daily rotation, keeps 14). Leave blank to keep.")
                      : tr("当前仅输出到控制台与内存实时缓冲。", "Console & in-memory ring buffer only.")
                  }
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <TextInput
                      className="flex-1"
                      mono
                      disabled={writeOnly.clear_log_dir}
                      placeholder="data/logs"
                      value={writeOnly.log_dir}
                      onChange={(v) => setWriteOnly((w) => ({ ...w, log_dir: v }))}
                    />
                    {meta.server.log_dir_configured && (
                      <Switch
                        size="sm"
                        checked={writeOnly.clear_log_dir}
                        onChange={(v) => setWriteOnly((w) => ({ ...w, clear_log_dir: v, log_dir: v ? "" : w.log_dir }))}
                        label={tr("清除目录", "Clear")}
                      />
                    )}
                  </div>
                </FieldFrame>
              </div>
            </PanelBody>
          </Panel>
        );

      case "database":
        return (
          <Panel>
            <PanelHeader
              title={tr("数据库与备份", "Database & backups")}
              description={tr("SQLite WAL 运行参数与即时快照备份", "SQLite busy timeout and snapshot backup")}
              icon={<Database />}
            />
            <PanelBody className="flex flex-col gap-4">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="flex flex-col justify-center gap-1 rounded-xl border border-border bg-muted/25 p-3.5">
                  <span className="text-xs text-muted-foreground">{tr("数据库文件", "Database file")}</span>
                  <span className="font-mono text-sm font-medium text-foreground">{meta.database.path_name}</span>
                  <span className="text-xs text-muted-foreground">
                    {tr("体积", "Size")}: {formatBytes(data?.Service?.db_size_bytes)}
                  </span>
                </div>
                <FieldFrame
                  label={tr("锁等待超时", "Busy timeout")}
                  dirty={isDirty("database", "busy_timeout_ms")}
                  defaultValue={getDefault("database", "busy_timeout_ms")}
                  onResetDefault={() => resetField("database", "busy_timeout_ms")}
                  resetLabel={defLbl}
                  liveLabel={liveLbl}
                  restartLabel={rstLbl}
                  description={tr("范围 1–120000 毫秒。", "1–120000 ms.")}
                >
                  <NumberInput
                    min={1}
                    max={120000}
                    suffix="ms"
                    value={getVal("database", "busy_timeout_ms", 5000)}
                    onChange={(v) => setVal("database", "busy_timeout_ms", Number(v))}
                  />
                </FieldFrame>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted/35 p-4">
                <div className="flex items-center gap-3">
                  <HardDrive className="size-5 text-brand-strong" />
                  <div>
                    <p className="text-[13px] font-medium text-foreground">{tr("立即创建快照备份", "Snapshot backup")}</p>
                    <p className="text-xs text-muted-foreground">
                      {tr("调用 SQLite VACUUM INTO 在同目录写入只读权限 (0600) 备份。", "Writes a 0600 VACUUM INTO snapshot beside the database.")}
                    </p>
                  </div>
                </div>
                <Button variant="primary" size="sm" onClick={handleBackup}>
                  {tr("立即备份", "Backup now")}
                </Button>
              </div>
            </PanelBody>
          </Panel>
        );

      case "about":
        return (
          <Panel>
            <PanelHeader title={tr("关于 Kasane", "About Kasane")} icon={<Info />} />
            <PanelBody className="flex flex-col gap-4">
              <DefinitionList
                items={[
                  [tr("版本", "Version"), <span className="font-mono">v{data?.Service?.version ?? "0.1.0"}</span>],
                  [tr("平台", "Platform"), <span className="font-mono">{data?.Service ? `${data.Service.os} / ${data.Service.arch}` : "—"}</span>],
                  [tr("配置文件", "Config file"), <span className="font-mono">{data?.Service?.config_file_name ?? "config.toml"}</span>],
                  [tr("配置版本摘要", "Revision digest"), <span className="font-mono text-xs">{config?.revision.slice(0, 16) ?? "—"}…</span>],
                  [tr("协议标准", "Protocol"), "OneBot v11 (ws_reverse / ws / http / http_post)"],
                  [tr("部署形态", "Runtime"), tr("单一自包含 Rust 二进制，内嵌 WebUI", "Single self-contained Rust binary with embedded WebUI")],
                ]}
              />
              <div className="border-t border-border pt-4">
                <Button
                  variant="danger"
                  size="sm"
                  iconStart={<LogOut />}
                  onClick={() =>
                    confirm({
                      title: tr("退出管理后台", "Sign out"),
                      description: tr("将清除当前会话并回到登录页面。", "Clears the current session."),
                      tone: "warning",
                      confirmLabel: tr("退出登录", "Sign out"),
                      onConfirm: logout,
                    })
                  }
                >
                  {tr("退出登录", "Sign out")}
                </Button>
              </div>
            </PanelBody>
          </Panel>
        );
    }
  };

  return (
    <div className={cn("flex flex-col gap-4", dirty ? "pb-24" : "pb-4")}>
      <PageHeader
        title={tr("设置", "Settings")}
        description={tr(
          "完整可视化编辑 Kasane 配置文件，自动备份、校验并保留注释",
          "Visual configuration editor with backup, validation and comment preservation",
        )}
        actions={
          <Button
            variant="secondary"
            size="sm"
            iconStart={<RefreshCw />}
            disabled={configLoading}
            onClick={() => {
              if (dirty) {
                confirm({
                  title: tr("重载并放弃未保存修改", "Reload and discard changes"),
                  description: tr("当前草稿将被磁盘最新配置覆盖。", "Replaces unsaved edits with disk config."),
                  tone: "warning",
                  confirmLabel: tr("重载配置", "Reload"),
                  onConfirm: async () => {
                    await loadConfig();
                  },
                });
              } else {
                void loadConfig();
              }
            }}
          >
            {tr("重载配置", "Reload")}
          </Button>
        }
      />

      {saveErr && <InlineError>{saveErr}</InlineError>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[224px_minmax(0,1fr)]">
        {/* 桌面左侧分区导航 / 移动横向滚动 */}
        <nav
          aria-label={tr("设置分区", "Settings sections")}
          className="flex gap-1 overflow-x-auto rounded-xl border border-border bg-card p-1.5 lg:sticky lg:top-5 lg:flex-col lg:self-start"
        >
          {SECTIONS.map((s) => {
            const Icon = s.icon;
            const active = section === s.id;
            const sectionChanged = changeList.some((p) => {
              if (s.id === "identity") {
                return (
                  (p.startsWith("identity.") &&
                    !p.startsWith("identity.commands.") &&
                    !p.startsWith("identity.messages.")) ||
                  p.startsWith("identity.prompt.")
                );
              }
              if (s.id === "commands") return p.startsWith("identity.commands.");
              if (s.id === "replies") return p.startsWith("identity.messages.");
              if (s.id === "mail") return p.startsWith("smtp.") || p.startsWith("verification.");
              if (s.id === "security") return p.startsWith("webui.");
              if (s.id === "logging") return p.startsWith("server.");
              if (s.id === "database") return p.startsWith("database.");
              return p.startsWith(`${s.id}.`);
            });
            return (
              <button
                key={s.id}
                type="button"
                ref={
                  active
                    ? (el) => {
                        if (el && window.innerWidth < 1024) {
                          el.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
                        }
                      }
                    : undefined
                }
                onClick={() => setSection(s.id)}
                className={cn(
                  "relative flex shrink-0 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium whitespace-nowrap transition-colors duration-150",
                  active ? "text-brand-strong" : "text-secondary-foreground hover:bg-accent-hover/70 hover:text-foreground",
                )}
              >
                {active && (
                  <motion.span
                    layoutId="settings-section-pill"
                    transition={
                      reduce ? { duration: 0 } : { type: "spring", stiffness: 460, damping: 36 }
                    }
                    className="absolute inset-0 rounded-lg border border-brand/20 bg-brand-soft"
                  />
                )}
                <Icon className="relative z-10 size-4 shrink-0" />
                <span className="relative z-10 flex-1 text-left">
                  {locale === "zh" ? s.zh : s.en}
                </span>
                {sectionChanged && (
                  <span className="relative z-10 size-1.5 rounded-full bg-warning" />
                )}
              </button>
            );
          })}
        </nav>

        {/* 分区表单主体 */}
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={section}
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 5 }}
            animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -3, transition: { duration: 0.08 } }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            className="min-w-0"
          >
            {renderSection()}
          </motion.div>
        </AnimatePresence>
      </div>

      {/* 未保存更改浮动保存栏 */}
      <AnimatePresence>
        {dirty && (
          <motion.div
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 20 }}
            animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: 16 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="fixed inset-x-4 bottom-4 z-40 mx-auto max-w-3xl"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border-strong bg-popover px-4 py-3 shadow-xl">
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                <Badge tone="warning" dot>
                  {tr(`${changeList.length} 项未保存修改`, `${changeList.length} unsaved`)}
                </Badge>
                <span className="text-xs text-muted-foreground">
                  {needsRestart
                    ? tr("保存后需重启 Kasane 生效", "Restart required after save")
                    : tr("保存后即时热更新生效", "Applies live without restart")}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" disabled={saving} onClick={discardAll}>
                  {tr("放弃修改", "Discard")}
                </Button>
                <Button
                  id="save-settings-btn"
                  variant="primary"
                  size="sm"
                  loading={saving}
                  disabled={cmdConflict || replyInvalid}
                  iconStart={<Save />}
                  onClick={requestSave}
                >
                  {tr("保存配置", "Save changes")}
                </Button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
