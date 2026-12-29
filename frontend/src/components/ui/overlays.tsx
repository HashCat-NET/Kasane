// 统一浮层组件库（模态对话框 Dialog、侧边抽屉 Drawer、确认对话框 ConfirmDialog 及全局 Toast 通知栈）。
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { type ReactNode, useEffect, useId } from "react";
import { cn } from "@/lib/format";
import type { ConfirmOptions, ToastItem } from "@/lib/types";
import { Button, IconButton } from "./primitives";

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  maxWidth = "max-w-lg",
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  maxWidth?: string;
}) {
  const reduce = useReducedMotion();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="absolute inset-0 bg-[#0b0a14]/60 backdrop-blur-[2px]"
          />
          <motion.div
            initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 10 }}
            animate={reduce ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97, y: 8 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className={cn(
              "relative z-10 flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-2xl border border-border-strong bg-popover shadow-xl",
              maxWidth,
            )}
          >
            <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
              <div className="min-w-0">
                <h2 className="text-[15px] leading-6 font-semibold text-foreground">{title}</h2>
                {description && (
                  <p className="mt-0.5 text-xs leading-5 text-muted-foreground">{description}</p>
                )}
              </div>
              <IconButton aria-label="Close" size="sm" onClick={onClose} className="-me-1.5 -mt-1">
                <X />
              </IconButton>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
            {footer && (
              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border bg-muted/40 px-5 py-3">
                {footer}
              </div>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}

export function ConfirmDialog({
  state,
  busy,
  onClose,
  onConfirm,
  defaultCancel = "Cancel",
  defaultConfirm = "Confirm",
}: {
  state: ConfirmOptions | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  defaultCancel?: string;
  defaultConfirm?: string;
}) {
  return (
    <Dialog
      open={Boolean(state)}
      onClose={onClose}
      maxWidth="max-w-md"
      title={
        <span className="flex items-center gap-2">
          {state?.tone === "destructive" ? (
            <AlertTriangle className="size-4 text-destructive-strong" />
          ) : state?.tone === "warning" ? (
            <AlertTriangle className="size-4 text-warning-strong" />
          ) : (
            <Info className="size-4 text-brand-strong" />
          )}
          <span>{state?.title}</span>
        </span>
      }
      footer={
        <>
          <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>
            {state?.cancelLabel ?? defaultCancel}
          </Button>
          <Button
            variant={state?.tone === "destructive" ? "danger" : "primary"}
            size="sm"
            loading={busy}
            onClick={() => void onConfirm()}
          >
            {state?.confirmLabel ?? defaultConfirm}
          </Button>
        </>
      }
    >
      <p className="text-[13px] leading-5.5 text-secondary-foreground">{state?.description}</p>
      {state?.details && state.details.length > 0 && (
        <ul className="mt-3 max-h-40 space-y-1 overflow-auto rounded-lg border border-border bg-code-bg p-2.5 font-mono text-[11.5px] leading-4.5 text-foreground">
          {state.details.map((line, i) => (
            <li key={i} className="break-all">
              {line}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  widthClass = "max-w-xl",
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  widthClass?: string;
}) {
  const reduce = useReducedMotion();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={onClose}
            className="absolute inset-0 bg-[#0b0a14]/55 backdrop-blur-[2px]"
          />
          <motion.aside
            initial={reduce ? { opacity: 0 } : { x: "100%", opacity: 0.85 }}
            animate={reduce ? { opacity: 1 } : { x: 0, opacity: 1 }}
            exit={reduce ? { opacity: 0 } : { x: "100%", opacity: 0.85 }}
            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            className={cn(
              "relative z-10 flex h-full w-full flex-col border-s border-border-strong bg-popover shadow-xl",
              widthClass,
            )}
          >
            <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
              <div className="min-w-0">
                <h2 className="truncate text-[15px] leading-6 font-semibold text-foreground">
                  {title}
                </h2>
                {subtitle && (
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{subtitle}</p>
                )}
              </div>
              <IconButton aria-label="Close drawer" size="sm" onClick={onClose} className="-me-1.5 -mt-0.5">
                <X />
              </IconButton>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
            {footer && (
              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border bg-muted/40 px-5 py-3">
                {footer}
              </div>
            )}
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}

export function Toaster({
  items,
  onDismiss,
}: {
  items: ToastItem[];
  onDismiss: (id: number) => void;
}) {
  const reduce = useReducedMotion();
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed right-3 bottom-3 left-3 z-[60] flex flex-col gap-2 sm:left-auto sm:right-4 sm:bottom-4 sm:w-[360px]"
    >
      <AnimatePresence initial={false}>
        {items.map((item) => {
          const icon = {
            info: <Info className="size-4 shrink-0 text-brand-strong" />,
            success: <CheckCircle2 className="size-4 shrink-0 text-success-strong" />,
            warning: <AlertTriangle className="size-4 shrink-0 text-warning-strong" />,
            destructive: <XCircle className="size-4 shrink-0 text-destructive-strong" />,
          }[item.tone];
          return (
            <motion.div
              key={item.id}
              layout
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 14, scale: 0.96 }}
              animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.96 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="pointer-events-auto flex items-start gap-2.5 rounded-xl border border-border-strong bg-popover px-3.5 py-2.5 shadow-lg"
            >
              <span className="mt-0.5">{icon}</span>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] leading-5 font-medium text-foreground">{item.title}</p>
                {item.description && (
                  <p className="mt-0.5 text-xs leading-4.5 text-muted-foreground">
                    {item.description}
                  </p>
                )}
              </div>
              <button
                type="button"
                aria-label="Dismiss"
                onClick={() => onDismiss(item.id)}
                className="cursor-pointer rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

export interface TabItem<T extends string> {
  id: T;
  label: ReactNode;
  count?: number;
  icon?: ReactNode;
}

export function Tabs<T extends string>({
  items,
  active,
  onChange,
  variant = "underline",
  className,
}: {
  items: Array<TabItem<T>>;
  active: T;
  onChange: (next: T) => void;
  variant?: "underline" | "pill";
  className?: string;
}) {
  const uid = useId();
  const reduce = useReducedMotion();

  return (
    <div
      role="tablist"
      className={cn(
        "flex items-center gap-1 overflow-x-auto",
        variant === "underline" && "border-b border-border",
        variant === "pill" && "rounded-xl border border-border bg-muted/60 p-1",
        className,
      )}
    >
      {items.map((item) => {
        const selected = item.id === active;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onChange(item.id)}
            className={cn(
              "relative inline-flex shrink-0 cursor-pointer items-center gap-1.5 px-3 py-2 text-[13px] font-medium whitespace-nowrap transition-colors duration-150 [&_svg]:size-3.5",
              variant === "underline" && "rounded-t-lg",
              variant === "pill" && "rounded-lg py-1.5",
              selected ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {selected && (
              <motion.span
                layoutId={`tab-${uid}`}
                transition={
                  reduce ? { duration: 0 } : { type: "spring", stiffness: 450, damping: 36 }
                }
                className={cn(
                  variant === "underline"
                    ? "absolute inset-x-1.5 bottom-0 h-[2px] rounded-full bg-brand"
                    : "absolute inset-0 rounded-lg border border-border bg-card shadow-xs",
                )}
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">
              {item.icon}
              <span>{item.label}</span>
              {typeof item.count === "number" && (
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0.5 font-mono text-[11px] leading-3 tabular-nums",
                    selected
                      ? "bg-brand-soft text-brand-strong"
                      : "bg-secondary text-muted-foreground",
                  )}
                >
                  {item.count}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
