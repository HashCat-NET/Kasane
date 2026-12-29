// 基础界面原子组件库（按钮、图标按钮、徽章、面板、页头、指标卡、提示条、定义列表、骨架屏等）。
import { AlertCircle, CheckCircle2, Info, Loader2, TriangleAlert } from "lucide-react";
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/format";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "outline";
export type ButtonSize = "xs" | "sm" | "md" | "lg";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "bg-brand text-brand-foreground shadow-xs hover:bg-brand-light active:bg-brand-dark border border-transparent disabled:opacity-100 disabled:bg-brand/20 disabled:text-muted-foreground disabled:border-border disabled:shadow-none",
  secondary:
    "bg-secondary text-foreground border border-border hover:bg-accent-hover hover:border-border-strong",
  outline:
    "bg-transparent text-foreground border border-border-strong hover:bg-accent",
  ghost:
    "bg-transparent text-secondary-foreground border border-transparent hover:bg-accent hover:text-foreground",
  danger:
    "bg-destructive-soft text-destructive-strong border border-destructive/25 hover:bg-destructive/20",
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  xs: "h-7 px-2 text-xs gap-1 rounded-md",
  sm: "h-8 px-2.5 text-[13px] gap-1.5 rounded-lg",
  md: "h-9 px-3.5 text-[13px] gap-1.5 rounded-lg",
  lg: "h-10 px-4 text-sm gap-2 rounded-lg",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  iconStart?: ReactNode;
  iconEnd?: ReactNode;
}

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  iconStart,
  iconEnd,
  className,
  disabled,
  children,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center justify-center font-medium whitespace-nowrap select-none",
        "transition-[background-color,border-color,color,transform,opacity,box-shadow] duration-150 ease-settle",
        "active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50",
        "[&_svg]:size-3.5 [&_svg]:shrink-0",
        BUTTON_VARIANTS[variant],
        BUTTON_SIZES[size],
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="animate-spin" aria-hidden="true" /> : iconStart}
      {children}
      {iconEnd}
    </button>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "ghost" | "secondary" | "outline" | "danger";
  size?: "sm" | "md";
  "aria-label": string;
}

export function IconButton({
  variant = "ghost",
  size = "md",
  className,
  type = "button",
  children,
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg border select-none",
        "transition-[background-color,border-color,color,transform,opacity] duration-150 ease-settle",
        "active:scale-[0.94] disabled:pointer-events-none disabled:opacity-45",
        "[&_svg]:size-4",
        size === "sm" ? "size-8" : "size-9",
        variant === "ghost" &&
          "border-transparent bg-transparent text-secondary-foreground hover:bg-accent hover:text-foreground",
        variant === "secondary" &&
          "border-border bg-secondary text-foreground hover:bg-accent-hover",
        variant === "outline" &&
          "border-border-strong bg-transparent text-foreground hover:bg-accent",
        variant === "danger" &&
          "border-destructive/25 bg-destructive-soft text-destructive-strong hover:bg-destructive/20",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

export type BadgeTone = "neutral" | "brand" | "success" | "warning" | "destructive";

const BADGE_SOFT: Record<BadgeTone, string> = {
  neutral: "bg-secondary text-secondary-foreground border-transparent",
  brand: "bg-brand-soft text-brand-strong border-brand/20",
  success: "bg-success-soft text-success-strong border-success/20",
  warning: "bg-warning-soft text-warning-strong border-warning/25",
  destructive: "bg-destructive-soft text-destructive-strong border-destructive/25",
};

const BADGE_OUTLINE: Record<BadgeTone, string> = {
  neutral: "bg-transparent text-secondary-foreground border-border-strong",
  brand: "bg-transparent text-brand-strong border-brand/40",
  success: "bg-transparent text-success-strong border-success/40",
  warning: "bg-transparent text-warning-strong border-warning/40",
  destructive: "bg-transparent text-destructive-strong border-destructive/40",
};

const DOT_COLORS: Record<BadgeTone, string> = {
  neutral: "bg-muted-foreground",
  brand: "bg-brand",
  success: "bg-success",
  warning: "bg-warning",
  destructive: "bg-destructive",
};

export function Badge({
  tone = "neutral",
  variant = "soft",
  size = "sm",
  dot = false,
  pulse = false,
  className,
  children,
}: {
  tone?: BadgeTone;
  variant?: "soft" | "outline";
  size?: "xs" | "sm" | "md";
  dot?: boolean;
  pulse?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border font-medium whitespace-nowrap",
        size === "xs" && "px-1.5 py-0.5 text-[11px] leading-3.5",
        size === "sm" && "px-2 py-0.5 text-xs leading-4",
        size === "md" && "px-2.5 py-1 text-xs leading-4",
        variant === "soft" ? BADGE_SOFT[tone] : BADGE_OUTLINE[tone],
        className,
      )}
    >
      {dot && (
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            DOT_COLORS[tone],
            pulse && "animate-pulse",
          )}
        />
      )}
      {children}
    </span>
  );
}

export function Panel({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <section
      className={cn(
        "flex min-w-0 flex-col rounded-xl border border-border bg-card shadow-xs",
        "transition-colors duration-200",
        className,
      )}
      {...rest}
    >
      {children}
    </section>
  );
}

export function PanelHeader({
  title,
  description,
  icon,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {icon && (
          <span
            aria-hidden="true"
            className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground [&_svg]:size-3.5"
          >
            {icon}
          </span>
        )}
        <div className="min-w-0">
          <h2 className="truncate text-[13.5px] leading-5 font-semibold text-foreground">{title}</h2>
          {description && (
            <p className="mt-0.5 text-xs leading-4.5 text-muted-foreground">{description}</p>
          )}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-1.5">{actions}</div>}
    </div>
  );
}

export function PanelBody({
  flush = false,
  className,
  children,
}: {
  flush?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return <div className={cn(flush ? "min-w-0" : "p-4", className)}>{children}</div>;
}

export function PanelFooter({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        "mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2.5 text-xs text-muted-foreground",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function Notice({
  tone = "info",
  icon,
  actions,
  className,
  children,
}: {
  tone?: "info" | "success" | "warning" | "destructive";
  icon?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const styles = {
    info: "border-brand/25 bg-brand-soft/80 text-foreground",
    success: "border-success/25 bg-success-soft text-success-strong",
    warning: "border-warning/30 bg-warning-soft text-warning-strong",
    destructive: "border-destructive/30 bg-destructive-soft text-destructive-strong",
  }[tone];
  const defaultIcon = {
    info: <Info className="size-4 shrink-0 text-brand-strong" />,
    success: <CheckCircle2 className="size-4 shrink-0 text-success-strong" />,
    warning: <TriangleAlert className="size-4 shrink-0 text-warning-strong" />,
    destructive: <AlertCircle className="size-4 shrink-0 text-destructive-strong" />,
  }[tone];
  return (
    <div
      role={tone === "destructive" ? "alert" : "status"}
      className={cn(
        "flex flex-wrap items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-[13px] leading-5",
        styles,
        className,
      )}
    >
      {icon ?? defaultIcon}
      <div className="min-w-0 flex-1">{children}</div>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </div>
  );
}

export function InlineError({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="flex items-center gap-1.5 text-xs leading-4.5 text-destructive-strong"
    >
      <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

export function EmptyBlock({
  icon,
  title,
  description,
  actions,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-2 px-4 py-10 text-center",
        className,
      )}
    >
      {icon && (
        <span
          aria-hidden="true"
          className="mb-1 flex size-10 items-center justify-center rounded-xl border border-border bg-muted text-muted-foreground [&_svg]:size-5"
        >
          {icon}
        </span>
      )}
      <p className="text-sm font-medium text-foreground">{title}</p>
      {description && (
        <p className="max-w-md text-xs leading-5 text-muted-foreground">{description}</p>
      )}
      {actions && <div className="mt-2 flex flex-wrap justify-center gap-2">{actions}</div>}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn("animate-pulse rounded-md bg-secondary/80", className)}
    />
  );
}

export function Spinner({ size = "sm", className }: { size?: "xs" | "sm" | "md"; className?: string }) {
  return (
    <Loader2
      aria-hidden="true"
      className={cn(
        "animate-spin text-muted-foreground",
        size === "xs" && "size-3",
        size === "sm" && "size-4",
        size === "md" && "size-5",
        className,
      )}
    />
  );
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border border-border bg-muted px-1 font-mono text-[11px] leading-none text-muted-foreground",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

export function DefinitionList({
  items,
  className,
}: {
  items: Array<[ReactNode, ReactNode]>;
  className?: string;
}) {
  return (
    <dl className={cn("grid grid-cols-[minmax(96px,auto)_minmax(0,1fr)] gap-x-4 gap-y-2.5", className)}>
      {items.map(([label, value], i) => (
        <div key={i} className="contents">
          <dt className="text-xs leading-5 text-muted-foreground">{label}</dt>
          <dd className="min-w-0 text-[13px] leading-5 break-words text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ProgressBar({
  value,
  max,
  tone = "brand",
  className,
}: {
  value: number;
  max: number;
  tone?: "brand" | "success" | "warning" | "destructive";
  className?: string;
}) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const fill = {
    brand: "bg-brand",
    success: "bg-success",
    warning: "bg-warning",
    destructive: "bg-destructive",
  }[tone];
  return (
    <div className={cn("h-2 w-full overflow-hidden rounded-full bg-secondary", className)}>
      <div
        className={cn("h-full rounded-full transition-[width] duration-300 ease-settle", fill)}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

export function KpiCard({
  label,
  value,
  sub,
  icon,
  tone = "neutral",
  loading = false,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  icon: ReactNode;
  tone?: "neutral" | "brand" | "success" | "warning" | "destructive";
  loading?: boolean;
}) {
  const iconStyle = {
    neutral: "bg-muted text-muted-foreground border-border",
    brand: "bg-brand-soft text-brand-strong border-brand/20",
    success: "bg-success-soft text-success-strong border-success/20",
    warning: "bg-warning-soft text-warning-strong border-warning/25",
    destructive: "bg-destructive-soft text-destructive-strong border-destructive/25",
  }[tone];
  return (
    <div className="flex min-w-0 flex-col justify-between rounded-xl border border-border bg-card p-3.5 shadow-xs transition-[border-color,background-color] duration-150 hover:border-border-strong">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-muted-foreground">{label}</span>
        <span
          aria-hidden="true"
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-lg border [&_svg]:size-3.5",
            iconStyle,
          )}
        >
          {icon}
        </span>
      </div>
      <div className="mt-2.5">
        {loading ? (
          <Skeleton className="h-7 w-20" />
        ) : (
          <div className="truncate text-xl leading-7 font-semibold tracking-[-0.02em] text-foreground tabular-nums">
            {value}
          </div>
        )}
        {sub && <div className="mt-1 truncate text-xs text-muted-foreground">{sub}</div>}
      </div>
    </div>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-lg leading-6 font-semibold tracking-[-0.015em] text-foreground">
          {title}
        </h1>
        {description && (
          <p className="mt-0.5 text-[13px] leading-5 text-muted-foreground">{description}</p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
