// WebUI 共享 TypeScript 数据模型定义，与 Rust 后端 `web.rs` 和 `settings.rs` 响应结构对应。
export type PageId =
  | "overview"
  | "bots"
  | "backends"
  | "identities"
  | "groups"
  | "messages"
  | "verification"
  | "logs"
  | "settings";

export type Locale = "zh" | "en";
export type ThemeMode = "dark" | "light" | "system";
export type IdentityMode = "disabled" | "optional" | "required" | "inherit";
export type BackendType = "ws_reverse" | "ws" | "http" | "http_post";

export interface RunningBot {
  bot: string;
  app_id: string;
  enabled: boolean;
  running: boolean;
  transport: "ws" | "webhook";
  self_id: number;
  online: boolean;
  token_ttl: number;
  mode: string;
  webhook_listen: string | null;
  webhook_path: string | null;
  events: number;
  requests: number;
  errors: number;
  avg_ms: number;
  backend_count: number;
  username?: string | null;
  qq_bot_id?: string | null;
  has_avatar?: boolean;
  avatar_rev?: string;
}

export interface RunningBackend {
  bot: string;
  backend: string;
  enabled: boolean;
  type: BackendType;
  url_preview: string;
  url_redacted: boolean;
  listen: string;
  path: string;
  connections: number;
  queue: number;
  errors: number;
  verified_only: boolean;
  allow_actions: boolean;
  allow_send: boolean;
  allow_manage: boolean;
  heartbeat_interval_ms: number;
  reconnect_interval_ms: number;
  retries: number;
  events: string[];
  groups: number[];
  deny_groups: number[];
  users: number[];
  token_configured: boolean;
  hmac_configured: boolean;
}

export interface OverviewMetrics {
  bound: number;
  virtual: number;
  total: number;
  messages_min: number;
  messages_in_total: number;
  messages_out_total: number;
  messages_deleted_total: number;
  groups_total: number;
  pending_count: number;
  uptime_s: number;
  db_size_bytes: number | null;
  total_requests: number;
  total_errors: number;
  avg_latency_ms: number;
  bots_online: number;
  bots_enabled: number;
  bots_configured: number;
  backends_connected: number;
  backends_enabled: number;
  restart_pending: boolean;
}

export interface ActivityBucket {
  minute: number;
  in: number;
  out: number;
}

export interface ServiceInfo {
  version: string;
  os: string;
  arch: string;
  identity_mode: string;
  verification: string;
  record_content: boolean;
  message_cache_ttl_seconds: number;
  smtp_enabled: boolean;
  webui_listen: string;
  log_level: string;
  log_json: boolean;
  restart_pending: boolean;
  config_file_name: string;
  db_size_bytes: number | null;
}

export interface VerificationSummary {
  pending: number;
  hourly_sends: number;
  smtp: boolean;
  smtp_host: string;
  smtp_port: number;
  smtp_username_configured: boolean;
  smtp_from_configured: boolean;
  smtp_password_configured: boolean;
  global_limit: number;
  verification_mode: string;
  identity_mode: string;
  code_length: number;
  expire_seconds: number;
  resend_interval_seconds: number;
  max_attempts: number;
  max_per_user_per_hour: number;
  max_per_email_per_hour: number;
}

export interface PendingRow {
  id: number;
  app: string;
  virtual: number;
  qq: string | null;
  op: string;
  expires: number;
  tries: number;
  ready: boolean;
}

export interface AuditEntry {
  time: number;
  action: string;
  id: number;
}

export interface OverviewPayload {
  Bots: RunningBot[];
  Backends: RunningBackend[];
  Identities: IdentityRow[];
  Pending: PendingRow[];
  Activity: ActivityBucket[];
  Settings: Array<{
    version: string;
    mode: string;
    verification: string;
    record_content: boolean;
    ttl: number;
  }>;
  Service: ServiceInfo;
  Overview: OverviewMetrics[];
  Messages: MessageRow[];
  Verification: VerificationSummary[];
  Groups: GroupSummaryRow[];
  Logs: AuditEntry[];
  risk: boolean;
}

export interface IdentityRow {
  id: number;
  app: string;
  virtual: number;
  qq: string | null;
  method: string;
  verified: boolean;
  created?: number;
  updated?: number;
  pending: string | null;
  expires: number | null;
  pending_op?: string | null;
  ext_count?: number;
  nickname?: string;
}

export interface IdentityDetail extends IdentityRow {
  tries: number | null;
  ready: number | null;
  msg_count: number;
  profiles: Array<{ name: string; role: string; group_id: number | null }>;
  verification: string;
}

export interface IdentitiesResponse {
  rows: IdentityRow[];
  total: number;
  offset: number;
  limit: number;
  verification: string;
}

export interface MessageRow {
  id: number;
  app: string;
  group_id: number;
  direction: "in" | "out";
  seq: number;
  deleted: number | boolean;
  time: number;
  official: string;
  deliveries?: number;
  has_body?: boolean;
  body_preview?: string | null;
}

export interface MessagesResponse {
  rows: MessageRow[];
  total: number;
  offset: number;
  limit: number;
  record_content: boolean;
}

export interface GroupSummaryRow {
  app: string;
  group_id: number;
  seen: number;
}

export interface GroupRow {
  app: string;
  bot_id: string | null;
  group_id: number;
  seen: number;
  msg_count: number;
  member_count: number;
  override_mode: IdentityMode;
  effective_mode: string;
}

export interface LogEntry {
  seq: number;
  ts: number;
  level: string;
  target: string;
  message: string;
  fields?: Record<string, unknown>;
}

export interface LogsResponse {
  entries: LogEntry[];
  latest_seq: number;
  dropped: number;
  capacity: number;
  targets: string[];
}

export interface ConfigBackendMeta {
  index: number;
  id: string;
  enabled: boolean;
  type: BackendType;
  url: string | null;
  url_preview: string;
  url_redacted: boolean;
  listen: string;
  path: string;
  heartbeat_interval_ms: number;
  reconnect_interval_ms: number;
  retries: number;
  allow_actions: boolean;
  allow_send: boolean;
  allow_manage: boolean;
  verified_only: boolean;
  events: string[];
  groups: number[];
  deny_groups: number[];
  users: number[];
  token_configured: boolean;
  token_env_present: boolean;
  hmac_configured: boolean;
  hmac_env_present: boolean;
  headers_count: number;
}

export interface ConfigBotMeta {
  index: number;
  id: string;
  enabled: boolean;
  app_id: string;
  self_id: number;
  transport: "ws" | "webhook";
  mode: IdentityMode;
  credential_configured: boolean;
  credential_env_present: boolean;
  webhook: { listen: string; path: string } | null;
  group_modes: Record<string, string>;
  groups: Record<string, number>;
  backends: ConfigBackendMeta[];
}

export interface ConfigMeta {
  server: { log_level: string; json: boolean; log_dir_configured: boolean };
  database: { path_name: string; busy_timeout_ms: number };
  identity: {
    mode: "disabled" | "optional" | "required";
    verification: "none" | "qq_email" | "admin";
    allow_group_binding: boolean;
    virtual_id_length: number;
    group_id_length: number;
    protected_qq: number[];
    reserved_ids: number[];
    whitelist: number[];
    commands: {
      bind: string;
      verify: string;
      unbind: string;
      rebind: string;
      status: string;
      help: string;
      link: string;
    };
    prompt: {
      enabled: boolean;
      cooldown_seconds: number;
      message: string;
    };
    messages: Record<string, string>;
  };
  verification: {
    code_length: number;
    expire_seconds: number;
    resend_interval_seconds: number;
    max_attempts: number;
    max_per_user_per_hour: number;
    max_per_email_per_hour: number;
    global_per_hour: number;
  };
  smtp: {
    enabled: boolean;
    host: string;
    port: number;
    username_configured: boolean;
    from_configured: boolean;
    password_configured: boolean;
    password_env_present: boolean;
  };
  message: {
    format: "array" | "string";
    mention: "strip" | "keep" | "at";
    unsupported: "reject" | "ignore" | "fallback_text";
    context_ttl_seconds: number;
    max_replies: number;
    message_cache_ttl_seconds: number;
    record_content: boolean;
  };
  media: {
    max_download_bytes: number;
    download_timeout_seconds: number;
    compress_enabled: boolean;
    compress_threshold_bytes: number;
    compress_level: number;
  };
  webui: {
    enabled: boolean;
    listen: string;
    password_env_present: boolean;
  };
  bots: ConfigBotMeta[];
  defaults: Record<string, Record<string, unknown>>;
}

export type ConfigGroups = Record<
  string,
  { title: string; values: Record<string, unknown> }
>;

export interface ConfigReadResponse {
  revision: string;
  groups: ConfigGroups;
  meta: ConfigMeta;
  restart_pending: boolean;
}

export interface ConfigSaveResponse {
  revision?: string;
  groups?: ConfigGroups;
  meta?: ConfigMeta;
  restart?: boolean;
  restart_pending?: boolean;
  reload_errors?: string[];
  password_updated?: boolean;
  error?: string;
}

export interface Prefs {
  theme: ThemeMode;
  locale: Locale;
  sidebarPinned: boolean;
  sidebarWidth: number;
  compact: boolean;
  autoRefresh: boolean;
}

export interface ToastItem {
  id: number;
  tone: "info" | "success" | "warning" | "destructive";
  title: string;
  description?: string;
}

export interface ConfirmOptions {
  title: string;
  description: string;
  details?: string[];
  tone?: "brand" | "warning" | "destructive";
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => Promise<void> | void;
}
