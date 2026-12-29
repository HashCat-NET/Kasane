// 全局快速跳转与命令面板组件（支持 Cmd/Ctrl + K 唤起及键盘上下键选择）。
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  Bot,
  Cable,
  DatabaseBackup,
  Languages,
  Moon,
  RefreshCw,
  Search,
  Sun,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { NAV_META, PAGE_ORDER, pageLabel } from "@/lib/i18n";
import { useApp } from "@/lib/store";
import { cn } from "@/lib/format";
import { PAGE_ICONS } from "./app-shell";
import { Kbd } from "./ui/primitives";

interface CmdItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keywords: string;
  icon: React.ReactNode;
  run: () => void;
}

/** 聚合页面导航、Bot/后端直达及快捷操作的可搜索命令面板。 */
export function CommandMenu() {
  const {
    quickOpen,
    setQuickOpen,
    setPage,
    locale,
    dark,
    toggleTheme,
    toggleLocale,
    refresh,
    confirm,
    call,
    toast,
    data,
    tr,
  } = useApp();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const reduce = useReducedMotion();

  const items = useMemo<CmdItem[]>(() => {
    const pages: CmdItem[] = PAGE_ORDER.map((id) => {
      const Icon = PAGE_ICONS[id];
      return {
        id: `page:${id}`,
        group: tr("页面导航", "Pages"),
        label: pageLabel(id, locale),
        hint: locale === "zh" ? NAV_META[id].descZh : NAV_META[id].descEn,
        keywords: `${id} ${NAV_META[id].zh} ${NAV_META[id].en} ${NAV_META[id].descZh} ${NAV_META[id].descEn}`,
        icon: <Icon className="size-4" />,
        run: () => setPage(id),
      };
    });

    const bots: CmdItem[] = (data?.Bots ?? []).map((b) => ({
      id: `bot:${b.bot}`,
      group: tr("Bot 实例", "Bots"),
      label: b.bot,
      hint: `${b.transport} · ${b.online ? tr("在线", "online") : tr("离线", "offline")}`,
      keywords: `bot ${b.bot} ${b.self_id} ${b.app_id}`,
      icon: <Bot className="size-4" />,
      run: () => setPage("bots"),
    }));

    const backends: CmdItem[] = (data?.Backends ?? []).map((be) => ({
      id: `be:${be.bot}:${be.backend}`,
      group: tr("后端连接", "Backends"),
      label: `${be.bot} / ${be.backend}`,
      hint: `${be.type} · ${be.connections} ${tr("连接", "conns")}`,
      keywords: `backend ${be.bot} ${be.backend} ${be.type}`,
      icon: <Cable className="size-4" />,
      run: () => setPage("backends"),
    }));

    const actions: CmdItem[] = [
      {
        id: "act:refresh",
        group: tr("快捷操作", "Actions"),
        label: tr("刷新运行状态", "Refresh runtime metrics"),
        keywords: "refresh reload sync 刷新",
        icon: <RefreshCw className="size-4" />,
        run: () => void refresh(false),
      },
      {
        id: "act:theme",
        group: tr("快捷操作", "Actions"),
        label: dark ? tr("切换到亮色主题", "Switch to light theme") : tr("切换到暗色主题", "Switch to dark theme"),
        keywords: "theme dark light 主题 深色 浅色",
        icon: dark ? <Sun className="size-4" /> : <Moon className="size-4" />,
        run: () => toggleTheme(null),
      },
      {
        id: "act:lang",
        group: tr("快捷操作", "Actions"),
        label: locale === "zh" ? "Switch to English" : "切换到中文",
        keywords: "language locale en zh 语言",
        icon: <Languages className="size-4" />,
        run: () => toggleLocale(),
      },
      {
        id: "act:backup",
        group: tr("快捷操作", "Actions"),
        label: tr("创建数据库快照备份", "Create database backup"),
        keywords: "backup snapshot db 备份 快照",
        icon: <DatabaseBackup className="size-4" />,
        run: () =>
          confirm({
            title: tr("创建数据库快照备份", "Create database backup"),
            description: tr(
              "在数据库同目录写入只读权限 (0600) 的快照副本。",
              "Write a 0600 snapshot copy beside the database file.",
            ),
            confirmLabel: tr("立即备份", "Backup now"),
            onConfirm: async () => {
              await call("backup", { confirm: true });
              toast("success", tr("快照备份已创建", "Backup created"));
            },
          }),
      },
    ];

    return [...pages, ...bots, ...backends, ...actions];
  }, [call, confirm, dark, data?.Backends, data?.Bots, locale, refresh, setPage, toast, toggleLocale, toggleTheme, tr]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    const tokens = q.split(/\s+/);
    return items.filter((item) => {
      const hay = `${item.label} ${item.hint ?? ""} ${item.keywords}`.toLowerCase();
      return tokens.every((tk) => hay.includes(tk));
    });
  }, [items, query]);

  useEffect(() => {
    if (quickOpen) {
      setQuery("");
      setIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [quickOpen]);

  useEffect(() => {
    setIndex(0);
  }, [query]);

  useEffect(() => {
    if (!quickOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setQuickOpen(false);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setIndex((i) => (filtered.length ? (i + 1) % filtered.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setIndex((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
      } else if (e.key === "Enter" && filtered[index]) {
        e.preventDefault();
        const target = filtered[index];
        setQuickOpen(false);
        target.run();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filtered, index, quickOpen, setQuickOpen]);

  const grouped = useMemo(() => {
    const map = new Map<string, Array<{ item: CmdItem; flatIndex: number }>>();
    filtered.forEach((item, flatIndex) => {
      const list = map.get(item.group) ?? [];
      list.push({ item, flatIndex });
      map.set(item.group, list);
    });
    return Array.from(map.entries());
  }, [filtered]);

  return (
    <AnimatePresence>
      {quickOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]"
          role="dialog"
          aria-modal="true"
          aria-label={tr("快速跳转", "Quick jump")}
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            onClick={() => setQuickOpen(false)}
            className="absolute inset-0 bg-[#0b0a14]/60 backdrop-blur-[2px]"
          />
          <motion.div
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.97 }}
            animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="relative z-10 w-full max-w-lg overflow-hidden rounded-2xl border border-border-strong bg-popover shadow-xl"
          >
            <div className="flex items-center gap-2.5 border-b border-border px-4 py-3">
              <Search className="size-4 shrink-0 text-muted-foreground" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={tr("搜索页面、Bot、后端或操作…", "Search pages, bots, backends or actions…")}
                className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
              />
              <button
                type="button"
                aria-label={tr("关闭", "Close")}
                onClick={() => setQuickOpen(false)}
                className="cursor-pointer rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </div>
            <div className="max-h-[360px] overflow-y-auto p-2">
              {grouped.length === 0 ? (
                <p className="py-10 text-center text-xs text-muted-foreground">
                  {tr("没有匹配的结果", "No matching commands")}
                </p>
              ) : (
                grouped.map(([group, rows]) => (
                  <div key={group} className="mb-2 last:mb-0">
                    <p className="px-2.5 pt-1.5 pb-1 text-[10.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
                      {group}
                    </p>
                    {rows.map(({ item, flatIndex }) => {
                      const active = flatIndex === index;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onMouseEnter={() => setIndex(flatIndex)}
                          onClick={() => {
                            setQuickOpen(false);
                            item.run();
                          }}
                          className={cn(
                            "flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors duration-100",
                            active
                              ? "bg-brand-soft text-brand-strong"
                              : "text-foreground hover:bg-accent-hover/70",
                          )}
                        >
                          <span className="shrink-0 opacity-80">{item.icon}</span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px] font-medium">{item.label}</span>
                            {item.hint && (
                              <span className="block truncate text-[11px] text-muted-foreground">
                                {item.hint}
                              </span>
                            )}
                          </span>
                          {active && <Kbd>↵</Kbd>}
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
            <div className="flex items-center justify-between border-t border-border bg-muted/40 px-4 py-2 text-[11px] text-muted-foreground">
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1">
                  <Kbd>↑↓</Kbd> {tr("选择", "Select")}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Kbd>↵</Kbd> {tr("执行", "Open")}
                </span>
              </div>
              <span className="inline-flex items-center gap-1">
                <Kbd>ESC</Kbd> {tr("关闭", "Close")}
              </span>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
