// 主控制台布局框架组件。
//
// 包含可折叠/悬停展开/拖拽调整宽度的桌面侧栏、移动端抽屉导航、顶部工具栏
// （快速跳转触发、在线状态、备份、暂停轮询、刷新、语言及主题切换）和内容区域切换过渡。
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  Activity,
  Bot,
  Cable,
  ChevronRight,
  DatabaseBackup,
  Languages,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  Pause,
  Pin,
  PinOff,
  Play,
  RefreshCw,
  ScrollText,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  Users,
  UsersRound,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { NAV_META, pageLabel } from "@/lib/i18n";
import {
  clampSidebarWidth,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from "@/lib/prefs";
import { useApp } from "@/lib/store";
import { cn, formatTimestamp } from "@/lib/format";
import type { PageId } from "@/lib/types";
import { KasaneMark } from "./ui/brand";
import { Badge, IconButton, Kbd } from "./ui/primitives";

export const PAGE_ICONS: Record<PageId, typeof LayoutDashboard> = {
  overview: LayoutDashboard,
  bots: Bot,
  backends: Cable,
  identities: Users,
  groups: UsersRound,
  messages: MessageSquare,
  verification: ShieldCheck,
  logs: ScrollText,
  settings: Settings,
};

const NAV_GROUPS: Array<{
  id: "core" | "data" | "system";
  zh: string;
  en: string;
  items: PageId[];
}> = [
  { id: "core", zh: "运行", en: "Runtime", items: ["overview", "bots", "backends"] },
  { id: "data", zh: "身份与消息", en: "Directory", items: ["identities", "groups", "messages"] },
  { id: "system", zh: "系统", en: "System", items: ["verification", "logs", "settings"] },
];

/** 管理控制台外壳布局，负责导航、工具栏快捷操作及页面过渡容器。 */
export function AppShell({ children }: { children: ReactNode }) {
  const {
    page,
    setPage,
    prefs,
    updatePrefs,
    locale,
    dark,
    toggleTheme,
    toggleLocale,
    data,
    lastUpdated,
    refreshing,
    refresh,
    paused,
    setPaused,
    setQuickOpen,
    logout,
    confirm,
    toast,
    call,
    configDirty,
    tr,
  } = useApp();

  const reduce = useReducedMotion();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [hoverExpand, setHoverExpand] = useState(false);
  const [resizing, setResizing] = useState(false);
  const asideRef = useRef<HTMLElement>(null);
  const hoverTimer = useRef<number | null>(null);

  const expanded = prefs.sidebarPinned || hoverExpand;
  const ov = data?.Overview?.[0];
  const onlineBots = ov?.bots_online ?? 0;
  const enabledBots = ov?.bots_enabled ?? 0;
  const restartPending = Boolean(ov?.restart_pending || data?.Service?.restart_pending);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setQuickOpen(true);
      } else if (e.key === "Escape" && mobileOpen) {
        setMobileOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileOpen, setQuickOpen]);

  const handleNav = (target: PageId) => {
    setPage(target);
    setMobileOpen(false);
  };

  const handleBackup = () => {
    confirm({
      title: tr("创建数据库快照备份", "Create database backup"),
      description: tr(
        "将使用 SQLite VACUUM INTO 在数据库同目录写入只读权限 (0600) 的快照备份，不会影响正在运行的服务。",
        "Creates a 0600 snapshot copy beside the active database using SQLite VACUUM INTO without stopping the service.",
      ),
      confirmLabel: tr("立即备份", "Backup now"),
      onConfirm: async () => {
        await call("backup", { confirm: true });
        toast("success", tr("快照备份已创建", "Backup created"));
        void refresh(true);
      },
    });
  };

  const handleLogout = () => {
    confirm({
      title: tr("退出管理后台", "Sign out"),
      description: tr(
        "将销毁当前服务端会话并清除浏览器会话 Cookie。下次操作需重新输入管理密码。",
        "Destroys the server session and clears the session cookie. You will need to sign in again.",
      ),
      tone: "warning",
      confirmLabel: tr("退出登录", "Sign out"),
      onConfirm: async () => {
        await logout();
      },
    });
  };

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!prefs.sidebarPinned) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = prefs.sidebarWidth;
    setResizing(true);
    let current = startW;
    const onMove = (ev: PointerEvent) => {
      current = clampSidebarWidth(startW + (ev.clientX - startX));
      if (asideRef.current) {
        asideRef.current.style.width = `${current}px`;
      }
    };
    const onUp = () => {
      setResizing(false);
      updatePrefs({ sidebarWidth: current });
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const renderNavItems = (isExpanded: boolean, layoutScope: string) => (
    <nav aria-label={tr("主导航", "Main navigation")} className="flex flex-1 flex-col gap-3 overflow-y-auto px-2.5 py-3">
      {NAV_GROUPS.map((group) => (
        <div key={group.id} className="flex flex-col gap-0.5">
          {isExpanded ? (
            <p className="px-2.5 pb-1 text-[10.5px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
              {locale === "zh" ? group.zh : group.en}
            </p>
          ) : (
            <div className="mx-2 my-1 h-px bg-border" aria-hidden="true" />
          )}
          {group.items.map((id) => {
            const Icon = PAGE_ICONS[id];
            const active = page === id;
            const showDirty = id === "settings" && configDirty;
            return (
              <button
                key={id}
                type="button"
                data-nav={id}
                title={isExpanded ? undefined : pageLabel(id, locale)}
                aria-current={active ? "page" : undefined}
                onClick={() => handleNav(id)}
                className={cn(
                  "group relative flex h-9 w-full cursor-pointer items-center rounded-lg text-[13px] font-medium select-none",
                  "transition-colors duration-150",
                  isExpanded ? "gap-2.5 px-2.5" : "justify-center px-0",
                  active
                    ? "text-brand-strong"
                    : "text-secondary-foreground hover:bg-accent-hover/70 hover:text-foreground",
                )}
              >
                {active && (
                  <motion.span
                    layoutId={`nav-pill-${layoutScope}`}
                    transition={
                      reduce ? { duration: 0 } : { type: "spring", stiffness: 460, damping: 36 }
                    }
                    className="absolute inset-0 rounded-lg border border-brand/20 bg-brand-soft"
                  />
                )}
                <Icon
                  aria-hidden="true"
                  className={cn(
                    "relative z-10 size-[17px] shrink-0 transition-transform duration-150",
                    active ? "text-brand-strong" : "text-muted-foreground group-hover:text-foreground",
                  )}
                />
                {isExpanded && (
                  <span className="relative z-10 min-w-0 flex-1 truncate text-left">
                    {pageLabel(id, locale)}
                  </span>
                )}
                {isExpanded && showDirty && (
                  <span
                    aria-label={tr("有未保存修改", "Unsaved changes")}
                    className="relative z-10 size-2 rounded-full bg-warning"
                  />
                )}
                {isExpanded && id === "verification" && (ov?.pending_count ?? 0) > 0 && (
                  <span className="relative z-10 rounded-full bg-warning-soft px-1.5 py-0.5 font-mono text-[10.5px] leading-3 text-warning-strong tabular-nums">
                    {ov?.pending_count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );

  const statusTone =
    enabledBots === 0
      ? "neutral"
      : onlineBots === enabledBots
        ? "success"
        : onlineBots > 0
          ? "warning"
          : "destructive";
  const statusText =
    enabledBots === 0
      ? tr("仅管理台", "Admin only")
      : onlineBots === enabledBots
        ? tr(`${onlineBots}/${enabledBots} 在线`, `${onlineBots}/${enabledBots} online`)
        : tr(`${onlineBots}/${enabledBots} 在线`, `${onlineBots}/${enabledBots} online`);

  return (
    <div className="flex h-dvh min-h-0 overflow-hidden bg-background">
      {/* 桌面端可折叠侧栏 */}
      <aside
        ref={asideRef}
        style={{ width: expanded ? prefs.sidebarWidth : 64 }}
        onMouseEnter={() => {
          if (prefs.sidebarPinned) return;
          if (hoverTimer.current) window.clearTimeout(hoverTimer.current);
          hoverTimer.current = window.setTimeout(() => setHoverExpand(true), 80);
        }}
        onMouseLeave={() => {
          if (hoverTimer.current) window.clearTimeout(hoverTimer.current);
          setHoverExpand(false);
        }}
        className={cn(
          "relative hidden h-dvh shrink-0 flex-col border-e border-border bg-rail md:flex",
          !resizing && "transition-[width] duration-200 ease-settle",
        )}
      >
        {/* 品牌头 */}
        <div
          className={cn(
            "flex h-14 shrink-0 items-center border-b border-border px-3",
            expanded ? "justify-between" : "justify-center",
          )}
        >
          <button
            type="button"
            onClick={() => handleNav("overview")}
            className="flex min-w-0 cursor-pointer items-center gap-2.5 text-left"
          >
            <KasaneMark className="size-7 text-brand" />
            {expanded && (
              <div className="min-w-0">
                <div className="truncate text-sm leading-4 font-semibold tracking-[-0.015em] text-foreground">
                  Kasane
                </div>
                <div className="truncate font-mono text-[10.5px] leading-3.5 text-muted-foreground">
                  重ね · v{data?.Service?.version ?? "0.1.0"}
                </div>
              </div>
            )}
          </button>
          {expanded && (
            <IconButton
              aria-label={prefs.sidebarPinned ? tr("取消固定侧栏", "Unpin sidebar") : tr("固定侧栏", "Pin sidebar")}
              size="sm"
              onClick={() => updatePrefs({ sidebarPinned: !prefs.sidebarPinned })}
              className="size-7 text-muted-foreground"
            >
              {prefs.sidebarPinned ? <Pin className="size-3.5" /> : <PinOff className="size-3.5" />}
            </IconButton>
          )}
        </div>

        {renderNavItems(expanded, "desktop")}

        {/* 底部操作区 */}
        <div className="mt-auto border-t border-border p-2.5">
          {expanded ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card/70 px-2.5 py-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <Activity className="size-3.5 text-brand-strong" />
                    <span className="truncate">{tr("管理会话", "Session")}</span>
                  </div>
                  <p className="truncate font-mono text-[10.5px] text-muted-foreground">
                    {lastUpdated
                      ? tr("更新 ", "Sync ") + formatTimestamp(lastUpdated, false)
                      : tr("等待同步…", "Syncing…")}
                  </p>
                </div>
                <div className="flex items-center gap-0.5">
                  <IconButton
                    aria-label={tr("切换主题", "Toggle theme")}
                    size="sm"
                    className="size-7"
                    onClick={(e) => toggleTheme(e.currentTarget)}
                  >
                    {dark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
                  </IconButton>
                  <IconButton
                    aria-label={tr("退出登录", "Sign out")}
                    size="sm"
                    className="size-7 hover:text-destructive-strong"
                    onClick={handleLogout}
                  >
                    <LogOut className="size-3.5" />
                  </IconButton>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-1">
              <IconButton
                aria-label={tr("切换主题", "Toggle theme")}
                size="sm"
                onClick={(e) => toggleTheme(e.currentTarget)}
              >
                {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
              </IconButton>
              <IconButton
                aria-label={tr("退出登录", "Sign out")}
                size="sm"
                onClick={handleLogout}
              >
                <LogOut className="size-4" />
              </IconButton>
            </div>
          )}
        </div>

        {/* 右侧拖拽调宽把手 */}
        {prefs.sidebarPinned && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={tr("调整侧栏宽度", "Resize sidebar")}
            onPointerDown={startResize}
            className="absolute inset-y-0 -right-1 w-2 cursor-col-resize bg-transparent transition-colors hover:bg-brand/30"
            title={`${SIDEBAR_MIN_WIDTH}–${SIDEBAR_MAX_WIDTH}px`}
          />
        )}
      </aside>

      {/* 移动端侧栏抽屉 */}
      <AnimatePresence>
        {mobileOpen && (
          <div className="fixed inset-0 z-50 flex md:hidden" role="dialog" aria-modal="true">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              onClick={() => setMobileOpen(false)}
              className="absolute inset-0 bg-[#0b0a14]/60 backdrop-blur-[2px]"
            />
            <motion.aside
              initial={reduce ? { opacity: 0 } : { x: "-100%" }}
              animate={reduce ? { opacity: 1 } : { x: 0 }}
              exit={reduce ? { opacity: 0 } : { x: "-100%" }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              className="relative z-10 flex h-full w-[264px] max-w-[84vw] flex-col border-e border-border-strong bg-rail shadow-xl"
            >
              <div className="flex h-14 shrink-0 items-center justify-between border-b border-border px-3.5">
                <div className="flex items-center gap-2.5">
                  <KasaneMark className="size-7 text-brand" />
                  <div>
                    <div className="text-sm font-semibold text-foreground">Kasane</div>
                    <div className="font-mono text-[10.5px] text-muted-foreground">
                      重ね · v{data?.Service?.version ?? "0.1.0"}
                    </div>
                  </div>
                </div>
                <IconButton
                  aria-label={tr("关闭导航", "Close menu")}
                  size="sm"
                  onClick={() => setMobileOpen(false)}
                >
                  <X />
                </IconButton>
              </div>
              {renderNavItems(true, "mobile")}
              <div className="mt-auto flex items-center justify-between border-t border-border p-3">
                <button
                  type="button"
                  onClick={handleBackup}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-secondary-foreground hover:bg-accent hover:text-foreground"
                >
                  <DatabaseBackup className="size-3.5" />
                  {tr("快照备份", "Backup")}
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-destructive-strong hover:bg-destructive-soft"
                >
                  <LogOut className="size-3.5" />
                  {tr("退出", "Sign out")}
                </button>
              </div>
            </motion.aside>
          </div>
        )}
      </AnimatePresence>

      {/* 右侧主区域 */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="z-30 flex h-14 shrink-0 items-center gap-2 border-b border-border bg-background/85 px-3 backdrop-blur-md sm:px-5">
          <IconButton
            aria-label={tr("打开导航", "Open menu")}
            size="sm"
            className="md:hidden"
            onClick={() => setMobileOpen(true)}
          >
            <Menu />
          </IconButton>

          {/* 面包屑 */}
          <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
            <button
              type="button"
              onClick={() => handleNav("overview")}
              className="hidden cursor-pointer text-muted-foreground transition-colors hover:text-foreground sm:inline"
            >
              Kasane
            </button>
            <ChevronRight aria-hidden="true" className="hidden size-3.5 text-muted-foreground/70 sm:inline" />
            <span className="truncate font-medium text-foreground">{pageLabel(page, locale)}</span>
            {restartPending && (
              <span className="ms-1 hidden lg:inline-flex">
                <Badge tone="warning" size="xs" dot>
                  {tr("待重启生效", "Restart pending")}
                </Badge>
              </span>
            )}
          </div>

          {/* 顶栏右侧工具 */}
          <div className="ms-auto flex min-w-0 items-center gap-1 sm:gap-1.5">
            <button
              type="button"
              onClick={() => setQuickOpen(true)}
              className="hidden h-8 cursor-pointer items-center gap-2 rounded-lg border border-border bg-card px-2.5 text-xs text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground sm:inline-flex"
            >
              <Search className="size-3.5" aria-hidden="true" />
              <span className="hidden lg:inline">{tr("快速跳转…", "Jump to…")}</span>
              <Kbd className="ms-1 hidden md:inline-flex">⌘K</Kbd>
            </button>
            <span className="inline-flex sm:hidden">
              <IconButton
                aria-label={tr("快速跳转", "Quick jump")}
                size="sm"
                onClick={() => setQuickOpen(true)}
              >
                <Search className="size-4" />
              </IconButton>
            </span>

            <span className="hidden sm:inline-flex">
              <Badge tone={statusTone} dot pulse={enabledBots > 0 && onlineBots === enabledBots}>
                {statusText}
              </Badge>
            </span>

            <span className="hidden lg:inline-flex">
              <IconButton
                aria-label={tr("数据库备份", "Database backup")}
                size="sm"
                onClick={handleBackup}
              >
                <DatabaseBackup className="size-4" />
              </IconButton>
            </span>

            <span className="hidden sm:inline-flex">
              <IconButton
                aria-label={paused ? tr("恢复自动刷新", "Resume auto refresh") : tr("暂停自动刷新", "Pause auto refresh")}
                size="sm"
                onClick={() => setPaused(!paused)}
              >
                {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
              </IconButton>
            </span>

            <IconButton
              aria-label={tr("立即刷新", "Refresh now")}
              size="sm"
              onClick={() => void refresh(false)}
            >
              <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
            </IconButton>

            <button
              type="button"
              aria-label={tr("切换语言", "Toggle language")}
              onClick={toggleLocale}
              className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-transparent px-1.5 text-xs font-medium text-secondary-foreground transition-colors hover:bg-accent hover:text-foreground sm:px-2"
            >
              <Languages className="size-3.5" aria-hidden="true" />
              <span className="font-mono text-[11px]">{locale === "zh" ? "EN" : "中"}</span>
            </button>

            <IconButton
              aria-label={tr("切换深浅主题", "Toggle theme")}
              size="sm"
              onClick={(e) => toggleTheme(e.currentTarget)}
            >
              {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </IconButton>
          </div>
        </header>

        <main
          id="main"
          tabIndex={-1}
          className="min-h-0 flex-1 overflow-y-auto outline-none"
        >
          <div className="mx-auto w-full max-w-[1440px] px-4 py-5 sm:px-6 sm:py-6 lg:px-8">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={page}
                initial={reduce ? { opacity: 0 } : { opacity: 0, y: 7 }}
                animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0 }}
                exit={reduce ? { opacity: 0 } : { opacity: 0, y: -4, transition: { duration: 0.1 } }}
                transition={{ duration: 0.19, ease: [0.22, 1, 0.36, 1] }}
              >
                {children}
              </motion.div>
            </AnimatePresence>
          </div>
        </main>
        <span className="sr-only">{NAV_META[page].descEn}</span>
      </div>
    </div>
  );
}
