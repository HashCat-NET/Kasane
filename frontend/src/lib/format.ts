// 通用格式化、剪贴板、类名拼接与文本下载辅助函数。
import type { Locale } from "./types";

/** 将秒数格式化为 `HH:MM:SS` 或 `Nd HH:MM:SS`。 */
export function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const d = Math.floor(safe / 86400);
  const h = Math.floor((safe % 86400) / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const clock = [h, m, s].map((v) => String(v).padStart(2, "0")).join(":");
  return d > 0 ? `${d}d ${clock}` : clock;
}

/** 按 1024 进制将字节数格式化为易读单位字符串（无效值返回 `—`）。 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** 按当前浏览器区域设置格式化数字。 */
export function formatNumber(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toLocaleString();
}

/** 将 Unix 秒或毫秒时间戳格式化为本地日期时间字符串。 */
export function formatTimestamp(unixSeconds: number | null | undefined, withDate = true): string {
  if (!unixSeconds) return "—";
  const d = new Date(unixSeconds > 1e12 ? unixSeconds : unixSeconds * 1000);
  if (Number.isNaN(d.getTime())) return "—";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  if (!withDate) return `${hh}:${mm}:${ss}`;
  const yy = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  return `${yy}-${mo}-${da} ${hh}:${mm}:${ss}`;
}

/** 将 Unix 时间戳格式化为中英文相对时间描述。 */
export function formatRelative(unixSeconds: number | null | undefined, locale: Locale): string {
  if (!unixSeconds) return "—";
  const nowS = Math.floor(Date.now() / 1000);
  const diff = nowS - (unixSeconds > 1e12 ? Math.floor(unixSeconds / 1000) : unixSeconds);
  const abs = Math.abs(diff);
  if (abs < 10) return locale === "zh" ? "刚刚" : "just now";
  if (abs < 60) return locale === "zh" ? `${abs} 秒前` : `${abs}s ago`;
  if (abs < 3600) {
    const m = Math.floor(abs / 60);
    return locale === "zh" ? `${m} 分钟前` : `${m}m ago`;
  }
  if (abs < 86400) {
    const h = Math.floor(abs / 3600);
    return locale === "zh" ? `${h} 小时前` : `${h}h ago`;
  }
  const d = Math.floor(abs / 86400);
  return locale === "zh" ? `${d} 天前` : `${d}d ago`;
}

/** 将剩余有效秒数格式化为紧凑的 `Xh Ym` / `Xm Ys` / `Xs`。 */
export function formatTtl(seconds: number): string {
  if (seconds <= 0) return "0s";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

/** 复制文本到剪贴板，优先使用 Clipboard API，不支持时回退至隐藏 textarea。 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/** 过滤空值后以空格拼接 CSS 类名。 */
export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}

/** 触发浏览器下载指定文本文件并立即释放临时 Blob URL。 */
export function downloadTextFile(filename: string, content: string, mime = "text/plain;charset=utf-8"): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
