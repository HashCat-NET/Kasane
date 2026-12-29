// WebUI HTTP API 客户端模块。
//
// 封装登录认证、带 X-CSRF-Token 保护的管理操作请求以及基于 ReadableStream 的 SSE 实时日志流。
import type { LogEntry } from "./types";

/** 携带 HTTP 状态码的 API 请求错误。 */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}

/**
 * 使用管理员密码登录并返回当前内存会话绑定的 CSRF 令牌。
 * 会话凭证本身由服务端通过 HttpOnly Cookie 下发。
 */
export async function loginRequest(password: string): Promise<string> {
  const res = await fetch("/login", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (res.status === 429) {
    throw new ApiError("RATE_LIMIT", 429);
  }
  if (res.status === 401) {
    throw new ApiError("UNAUTHORIZED", 401);
  }
  if (!res.ok) {
    throw new ApiError("LOGIN_FAILED", res.status);
  }
  const data = (await res.json()) as { csrf?: string };
  if (!data.csrf) {
    throw new ApiError("LOGIN_FAILED", res.status);
  }
  return data.csrf;
}

/**
 * 调用统一管理端点 `POST /api`，自动携带同源 Cookie 与 `X-CSRF-Token`。
 * 遇到 401 时抛出 `ApiError("SESSION_EXPIRED", 401)` 供上层统一清理会话。
 */
export async function apiCall<T = Record<string, unknown>>(
  csrf: string,
  op: string,
  body: Record<string, unknown> = {},
): Promise<T> {
  const res = await fetch("/api", {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      "X-CSRF-Token": csrf,
    },
    body: JSON.stringify({ op, ...body }),
  });
  if (res.status === 401) {
    throw new ApiError("SESSION_EXPIRED", 401);
  }
  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new ApiError(text, res.status);
    }
  }
  if (!res.ok) {
    const errMsg = typeof json.error === "string" ? json.error : `HTTP ${res.status}`;
    throw new ApiError(errMsg, res.status);
  }
  return json as T;
}

/**
 * 基于 fetch + ReadableStream 读取受 Cookie + X-CSRF-Token 保护的 SSE 实时日志流，
 * 令牌绝不出现在 URL 中。
 */
export async function streamLogs(
  csrf: string,
  signal: AbortSignal,
  handlers: {
    onEntry: (entry: LogEntry) => void;
    onLagged?: (count: number) => void;
    onUnauthorized?: () => void;
  },
): Promise<void> {
  const res = await fetch("/api/logs/stream", {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "X-CSRF-Token": csrf,
      Accept: "text/event-stream",
    },
    signal,
  });
  if (res.status === 401) {
    handlers.onUnauthorized?.();
    throw new ApiError("SESSION_EXPIRED", 401);
  }
  if (!res.ok || !res.body) {
    throw new ApiError(`HTTP ${res.status}`, res.status);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventName = "message";
  let dataLines: string[] = [];

  const flush = () => {
    if (!dataLines.length) {
      eventName = "message";
      return;
    }
    const raw = dataLines.join("\n");
    dataLines = [];
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (eventName === "lagged") {
        handlers.onLagged?.(Number(parsed.lagged ?? 0));
      } else if (typeof parsed.seq === "number") {
        handlers.onEntry(parsed as unknown as LogEntry);
      }
    } catch {
      // 忽略保活或格式异常帧
    }
    eventName = "message";
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf("\n");
    while (idx !== -1) {
      const line = buffer.slice(0, idx).replace(/\r$/, "");
      buffer = buffer.slice(idx + 1);
      if (line === "") {
        flush();
      } else if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
      idx = buffer.indexOf("\n");
    }
  }
}
