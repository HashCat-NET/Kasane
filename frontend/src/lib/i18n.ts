// 中英文界面文案、导航元数据与枚举显示名称映射模块。
import type { Locale, PageId } from "./types";

export const PAGE_ORDER: PageId[] = [
  "overview",
  "bots",
  "backends",
  "identities",
  "groups",
  "messages",
  "verification",
  "logs",
  "settings",
];

export interface NavMeta {
  zh: string;
  en: string;
  group: "core" | "data" | "system";
  descZh: string;
  descEn: string;
}

export const NAV_META: Record<PageId, NavMeta> = {
  overview: {
    zh: "概览",
    en: "Overview",
    group: "core",
    descZh: "服务运行指标、消息吞吐与连接状态",
    descEn: "Runtime metrics, throughput and connection health",
  },
  bots: {
    zh: "Bot",
    en: "Bots",
    group: "core",
    descZh: "QQ 官方 Bot 实例管理、状态与凭据健康度",
    descEn: "QQ official bot instances, status and auth health",
  },
  backends: {
    zh: "后端连接",
    en: "Backends",
    group: "core",
    descZh: "OneBot v11 四种传输连接、订阅与权限策略",
    descEn: "OneBot v11 transports, subscriptions and permissions",
  },
  identities: {
    zh: "身份管理",
    en: "Identities",
    group: "data",
    descZh: "持久化虚拟身份、绑定审批与虚拟号迁移",
    descEn: "Persistent virtual identities, approvals and migrations",
  },
  groups: {
    zh: "群组",
    en: "Groups",
    group: "data",
    descZh: "群组映射、活跃度与群级身份策略",
    descEn: "Group mappings, activity and per-group identity modes",
  },
  messages: {
    zh: "消息",
    en: "Messages",
    group: "data",
    descZh: "入站与出站消息转换记录与投递状态",
    descEn: "Inbound and outbound message conversion records",
  },
  verification: {
    zh: "认证",
    en: "Verification",
    group: "system",
    descZh: "绑定验证策略、SMTP 发信状态与待审批队列",
    descEn: "Verification policy, SMTP status and pending approvals",
  },
  logs: {
    zh: "日志",
    en: "Logs",
    group: "system",
    descZh: "实时 tracing 运行日志与管理操作审计",
    descEn: "Live tracing runtime logs and admin audit trail",
  },
  settings: {
    zh: "设置",
    en: "Settings",
    group: "system",
    descZh: "完整配置文件编辑、校验、备份与即时热更新",
    descEn: "Full configuration editor with validation, backup and live reload",
  },
};

export function pageLabel(page: PageId, locale: Locale): string {
  return NAV_META[page][locale];
}

export function t(locale: Locale, zh: string, en: string): string {
  return locale === "zh" ? zh : en;
}

export function modeLabel(mode: string, locale: Locale): string {
  switch (mode) {
    case "disabled":
      return locale === "zh" ? "禁用绑定" : "Disabled";
    case "optional":
      return locale === "zh" ? "可选绑定" : "Optional";
    case "required":
      return locale === "zh" ? "强制绑定" : "Required";
    case "inherit":
      return locale === "zh" ? "继承默认" : "Inherit";
    default:
      return mode;
  }
}

export function verificationLabel(v: string, locale: Locale): string {
  switch (v) {
    case "none":
      return locale === "zh" ? "免认证（高风险）" : "None (Risk)";
    case "qq_email":
      return locale === "zh" ? "QQ 邮箱验证码" : "QQ Email OTP";
    case "admin":
      return locale === "zh" ? "管理员审批" : "Admin Approval";
    default:
      return v;
  }
}

export function backendTypeLabel(type: string, locale: Locale): string {
  switch (type) {
    case "ws_reverse":
      return locale === "zh" ? "反向 WebSocket" : "Reverse WS";
    case "ws":
      return locale === "zh" ? "正向 WebSocket" : "Forward WS";
    case "http":
      return "HTTP API";
    case "http_post":
      return locale === "zh" ? "HTTP POST 上报" : "HTTP POST";
    default:
      return type;
  }
}

export function methodLabel(method: string, locale: Locale): string {
  switch (method) {
    case "qq_email":
      return locale === "zh" ? "邮箱验证" : "QQ Email";
    case "admin":
      return locale === "zh" ? "管理员" : "Admin";
    case "none":
      return locale === "zh" ? "未绑定" : "Unbound";
    default:
      return method;
  }
}

export function formatError(err: string, locale: Locale): string {
  switch (err) {
    case "RATE_LIMIT":
      return locale === "zh"
        ? "尝试过于频繁，请等待一分钟后再试。"
        : "Too many login attempts. Please wait a minute.";
    case "UNAUTHORIZED":
      return locale === "zh" ? "管理密码不正确。" : "Incorrect admin password.";
    case "SESSION_EXPIRED":
      return locale === "zh" ? "会话已过期，请重新登录。" : "Session expired. Please sign in again.";
    case "LOGIN_FAILED":
      return locale === "zh" ? "登录失败，请检查服务状态。" : "Sign in failed. Check service status.";
    default:
      return err;
  }
}

export function auditActionLabel(action: string, locale: Locale): string {
  const map: Record<string, [string, string]> = {
    "web:approve": ["批准绑定", "Approve binding"],
    "web:unbind": ["解绑身份", "Unbind identity"],
    "web:migrate": ["重分虚拟号", "Migrate virtual ID"],
    "web:backup": ["数据库快照备份", "Database backup"],
    "web:smtp": ["SMTP 测试发信", "SMTP test email"],
    "web:reconnect": ["触发重连 / 刷新认证", "Reconnect / refresh auth"],
    "web:config_save_requested": ["请求保存配置", "Config save requested"],
    "web:config_saved": ["配置已保存", "Config saved"],
    "web:bot_create": ["新增 Bot", "Bot created"],
    "web:bot_update": ["更新 Bot", "Bot updated"],
    "web:bot_delete": ["删除 Bot", "Bot deleted"],
    "web:backend_create": ["新增后端连接", "Backend created"],
    "web:backend_update": ["更新后端连接", "Backend updated"],
    "web:backend_delete": ["删除后端连接", "Backend deleted"],
    "web:group_mode_set": ["更新群组策略", "Group policy updated"],
    migrate: ["迁移虚拟号", "Migrate virtual ID"],
    bind: ["绑定 QQ", "Bind QQ"],
    unbind: ["解绑 QQ", "Unbind QQ"],
    approve: ["批准绑定", "Approve binding"],
  };
  const found = map[action];
  return found ? (locale === "zh" ? found[0] : found[1]) : action;
}
