// 全局应用状态与管理 API 上下文模块。
//
// 维护仅驻留内存的 CSRF 会话令牌、概览轮询（每 4 秒且页面可见时静默更新）、
// 配置快照、主题/语言偏好、未保存离开拦截、弹窗确认与全局通知队列。
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ApiError, apiCall } from "./api";
import { formatError, t } from "./i18n";
import { applyPrefsToDocument, loadPrefs, savePrefs } from "./prefs";
import { switchThemeWithReveal, type ThemeRevealOrigin } from "./theme-transition";
import type {
  ConfigReadResponse,
  ConfigSaveResponse,
  ConfirmOptions,
  Locale,
  OverviewPayload,
  PageId,
  Prefs,
  ThemeMode,
  ToastItem,
} from "./types";

interface AppContextValue {
  csrf: string;
  authenticated: boolean;
  page: PageId;
  prefs: Prefs;
  locale: Locale;
  dark: boolean;
  data: OverviewPayload | null;
  dataError: string;
  lastUpdated: number | null;
  refreshing: boolean;
  paused: boolean;
  config: ConfigReadResponse | null;
  configLoading: boolean;
  configError: string;
  configDirty: boolean;
  quickOpen: boolean;
  toasts: ToastItem[];
  confirmState: ConfirmOptions | null;
  confirmBusy: boolean;
  setPage: (next: PageId) => void;
  setQuickOpen: (open: boolean) => void;
  setPaused: (paused: boolean) => void;
  setConfigDirty: (dirty: boolean) => void;
  loginSuccess: (csrf: string) => void;
  logout: () => Promise<void>;
  refresh: (quiet?: boolean) => Promise<void>;
  loadConfig: (silent?: boolean) => Promise<ConfigReadResponse | null>;
  applyConfigResponse: (res: ConfigSaveResponse) => void;
  call: <T = Record<string, unknown>>(op: string, body?: Record<string, unknown>) => Promise<T>;
  updatePrefs: (patch: Partial<Prefs>) => void;
  toggleTheme: (origin: ThemeRevealOrigin) => void;
  setTheme: (theme: ThemeMode, origin?: ThemeRevealOrigin) => void;
  toggleLocale: () => void;
  toast: (tone: ToastItem["tone"], title: string, description?: string) => void;
  dismissToast: (id: number) => void;
  confirm: (opts: ConfirmOptions) => void;
  closeConfirm: () => void;
  runConfirm: () => Promise<void>;
  tr: (zh: string, en: string) => string;
  pendingNav: PageId | null;
  setPendingNav: (p: PageId | null) => void;
  forceNavigate: (p: PageId) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

/** 全局状态提供者；会话注销或收到 401 时统一清空内存态数据。 */
export function AppProvider({ children }: { children: ReactNode }) {
  const [csrf, setCsrf] = useState("");
  const [page, setPageRaw] = useState<PageId>("overview");
  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs());
  const [data, setData] = useState<OverviewPayload | null>(null);
  const [dataError, setDataError] = useState("");
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [paused, setPaused] = useState(false);
  const [config, setConfig] = useState<ConfigReadResponse | null>(null);
  const [configLoading, setConfigLoading] = useState(false);
  const [configError, setConfigError] = useState("");
  const [configDirty, setConfigDirty] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<ConfirmOptions | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [pendingNav, setPendingNav] = useState<PageId | null>(null);

  const toastSeq = useRef(1);
  const csrfRef = useRef(csrf);
  csrfRef.current = csrf;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const dirtyRef = useRef(configDirty);
  dirtyRef.current = configDirty;
  const inFlightRefresh = useRef(false);

  const locale = prefs.locale;
  const dark =
    prefs.theme === "dark" ||
    (prefs.theme === "system" &&
      typeof window !== "undefined" &&
      !window.matchMedia("(prefers-color-scheme: light)").matches);

  useEffect(() => {
    applyPrefsToDocument(prefs);
    savePrefs(prefs);
  }, [prefs]);

  useEffect(() => {
    if (prefs.theme !== "system") return;
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const listener = () => applyPrefsToDocument(prefsRef.current);
    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
  }, [prefs.theme]);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current && csrfRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((list) => list.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback(
    (tone: ToastItem["tone"], title: string, description?: string) => {
      const id = toastSeq.current++;
      setToasts((list) => [...list.slice(-2), { id, tone, title, description }]);
      window.setTimeout(() => dismissToast(id), tone === "destructive" ? 5200 : 3400);
    },
    [dismissToast],
  );

  const handleUnauthorized = useCallback(() => {
    setCsrf("");
    setData(null);
    setConfig(null);
    setConfigDirty(false);
    setQuickOpen(false);
    setConfirmState(null);
    toast(
      "warning",
      t(prefsRef.current.locale, "会话已过期", "Session expired"),
      t(prefsRef.current.locale, "请重新输入管理密码登录。", "Please sign in again."),
    );
  }, [toast]);

  const call = useCallback(
    async <T = Record<string, unknown>,>(
      op: string,
      body: Record<string, unknown> = {},
    ): Promise<T> => {
      const token = csrfRef.current;
      if (!token) throw new ApiError("SESSION_EXPIRED", 401);
      try {
        return await apiCall<T>(token, op, body);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
        }
        throw err;
      }
    },
    [handleUnauthorized],
  );

  const refresh = useCallback(
    async (quiet = false) => {
      if (!csrfRef.current || inFlightRefresh.current) return;
      inFlightRefresh.current = true;
      if (!quiet) setRefreshing(true);
      try {
        const res = await call<OverviewPayload>("read");
        setData(res);
        setDataError("");
        setLastUpdated(Date.now());
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setDataError(formatError(msg, prefsRef.current.locale));
      } finally {
        inFlightRefresh.current = false;
        if (!quiet) setRefreshing(false);
      }
    },
    [call],
  );

  const loadConfig = useCallback(
    async (silent = false): Promise<ConfigReadResponse | null> => {
      if (!csrfRef.current) return null;
      if (!silent) setConfigLoading(true);
      setConfigError("");
      try {
        const res = await call<ConfigReadResponse>("config_read");
        setConfig(res);
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setConfigError(formatError(msg, prefsRef.current.locale));
        return null;
      } finally {
        if (!silent) setConfigLoading(false);
      }
    },
    [call],
  );

  const applyConfigResponse = useCallback((res: ConfigSaveResponse) => {
    if (res.revision && res.groups && res.meta) {
      setConfig({
        revision: res.revision,
        groups: res.groups,
        meta: res.meta,
        restart_pending: Boolean(res.restart_pending),
      });
    }
  }, []);

  const loginSuccess = useCallback((token: string) => {
    setCsrf(token);
    setPageRaw("overview");
    setDataError("");
    setConfigError("");
    setConfigDirty(false);
  }, []);

  const logout = useCallback(async () => {
    const token = csrfRef.current;
    if (token) {
      try {
        await apiCall(token, "logout");
      } catch {
        // 即使网络中断也清除本地会话态
      }
    }
    setCsrf("");
    setData(null);
    setConfig(null);
    setConfigDirty(false);
    setPageRaw("overview");
    setQuickOpen(false);
    setConfirmState(null);
  }, []);

  useEffect(() => {
    if (!csrf) return;
    void refresh(false);
    void loadConfig(true);
  }, [csrf, refresh, loadConfig]);

  useEffect(() => {
    if (!csrf || paused || !prefs.autoRefresh) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh(true);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [csrf, paused, prefs.autoRefresh, refresh]);

  const updatePrefs = useCallback((patch: Partial<Prefs>) => {
    setPrefs((prev) => ({ ...prev, ...patch }));
  }, []);

  const setTheme = useCallback((theme: ThemeMode, origin: ThemeRevealOrigin = null) => {
    const currentDark =
      prefsRef.current.theme === "dark" ||
      (prefsRef.current.theme === "system" &&
        !window.matchMedia("(prefers-color-scheme: light)").matches);
    const nextDark =
      theme === "dark" ||
      (theme === "system" && !window.matchMedia("(prefers-color-scheme: light)").matches);
    if (currentDark === nextDark) {
      setPrefs((prev) => ({ ...prev, theme }));
      return;
    }
    switchThemeWithReveal(origin, () => {
      setPrefs((prev) => ({ ...prev, theme }));
    });
  }, []);

  const toggleTheme = useCallback((origin: ThemeRevealOrigin, durationMs?: number) => {
    const isCurrentlyDark =
      prefsRef.current.theme === "dark" ||
      (prefsRef.current.theme === "system" &&
        !window.matchMedia("(prefers-color-scheme: light)").matches);
    const nextTheme: ThemeMode = isCurrentlyDark ? "light" : "dark";
    switchThemeWithReveal(
      origin,
      () => {
        setPrefs((prev) => ({ ...prev, theme: nextTheme }));
      },
      (d) => toggleTheme(origin, d),
      durationMs,
    );
  }, []);

  const toggleLocale = useCallback(() => {
    setPrefs((prev) => ({ ...prev, locale: prev.locale === "zh" ? "en" : "zh" }));
  }, []);

  const forceNavigate = useCallback((next: PageId) => {
    setConfigDirty(false);
    setPendingNav(null);
    setPageRaw(next);
  }, []);

  const setPage = useCallback(
    (next: PageId) => {
      if (next === page) return;
      if (page === "settings" && dirtyRef.current) {
        setPendingNav(next);
        return;
      }
      setPageRaw(next);
    },
    [page],
  );

  const confirm = useCallback((opts: ConfirmOptions) => {
    setConfirmState(opts);
  }, []);

  const closeConfirm = useCallback(() => {
    if (confirmBusy) return;
    setConfirmState(null);
  }, [confirmBusy]);

  const runConfirm = useCallback(async () => {
    if (!confirmState || confirmBusy) return;
    setConfirmBusy(true);
    try {
      await confirmState.onConfirm();
      setConfirmState(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast("destructive", formatError(msg, prefsRef.current.locale));
    } finally {
      setConfirmBusy(false);
    }
  }, [confirmBusy, confirmState, toast]);

  const tr = useCallback((zh: string, en: string) => t(locale, zh, en), [locale]);

  const value = useMemo<AppContextValue>(
    () => ({
      csrf,
      authenticated: Boolean(csrf),
      page,
      prefs,
      locale,
      dark,
      data,
      dataError,
      lastUpdated,
      refreshing,
      paused,
      config,
      configLoading,
      configError,
      configDirty,
      quickOpen,
      toasts,
      confirmState,
      confirmBusy,
      setPage,
      setQuickOpen,
      setPaused,
      setConfigDirty,
      loginSuccess,
      logout,
      refresh,
      loadConfig,
      applyConfigResponse,
      call,
      updatePrefs,
      toggleTheme,
      setTheme,
      toggleLocale,
      toast,
      dismissToast,
      confirm,
      closeConfirm,
      runConfirm,
      tr,
      pendingNav,
      setPendingNav,
      forceNavigate,
    }),
    [
      csrf,
      page,
      prefs,
      locale,
      dark,
      data,
      dataError,
      lastUpdated,
      refreshing,
      paused,
      config,
      configLoading,
      configError,
      configDirty,
      quickOpen,
      toasts,
      confirmState,
      confirmBusy,
      setPage,
      loginSuccess,
      logout,
      refresh,
      loadConfig,
      applyConfigResponse,
      call,
      updatePrefs,
      toggleTheme,
      setTheme,
      toggleLocale,
      toast,
      dismissToast,
      confirm,
      closeConfirm,
      runConfirm,
      tr,
      pendingNav,
      forceNavigate,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

/** 读取应用全局上下文；必须在 `AppProvider` 内部调用。 */
export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used inside AppProvider");
  return ctx;
}
