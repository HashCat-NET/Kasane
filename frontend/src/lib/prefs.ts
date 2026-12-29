// 浏览器本地界面偏好（主题、语言、侧栏状态与自动轮询）持久化与文档属性同步模块。
import type { Locale, Prefs, ThemeMode } from "./types";

const STORAGE_KEY = "kasane.webui.prefs.v1";

export const SIDEBAR_MIN_WIDTH = 216;
export const SIDEBAR_MAX_WIDTH = 340;
export const SIDEBAR_DEFAULT_WIDTH = 240;

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_DEFAULT_WIDTH;
  return Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)));
}

export const DEFAULT_PREFS: Prefs = {
  theme: "dark",
  locale: "zh",
  sidebarPinned: true,
  sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
  compact: false,
  autoRefresh: true,
};

export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<Prefs>;
    const theme: ThemeMode =
      parsed.theme === "light" || parsed.theme === "dark" || parsed.theme === "system"
        ? parsed.theme
        : "dark";
    const locale: Locale = parsed.locale === "en" ? "en" : "zh";
    return {
      theme,
      locale,
      sidebarPinned: typeof parsed.sidebarPinned === "boolean" ? parsed.sidebarPinned : true,
      sidebarWidth: clampSidebarWidth(parsed.sidebarWidth ?? SIDEBAR_DEFAULT_WIDTH),
      compact: Boolean(parsed.compact),
      autoRefresh: typeof parsed.autoRefresh === "boolean" ? parsed.autoRefresh : true,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(prefs: Prefs): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // 忽略受限环境下的存储错误
  }
}

export function resolvedTheme(prefs: Pick<Prefs, "theme">): "dark" | "light" {
  if (prefs.theme === "system") {
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  return prefs.theme;
}

export function applyPrefsToDocument(prefs: Prefs): void {
  const root = document.documentElement;
  const dark = resolvedTheme(prefs) === "dark";
  root.classList.toggle("dark", dark);
  root.lang = prefs.locale === "zh" ? "zh-CN" : "en";
  root.dataset.compact = prefs.compact ? "true" : "false";
}
