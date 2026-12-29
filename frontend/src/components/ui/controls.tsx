// 统一表单控件库（开关、文本/数字/密码/多行输入、下拉选择、分段控件及标签列表编辑器）。
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Check, ChevronDown, Eye, EyeOff, Plus, X } from "lucide-react";
import {
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type TextareaHTMLAttributes,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/format";

export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled = false,
  size = "md",
  name,
  className,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  size?: "sm" | "md";
  name?: string;
  className?: string;
}) {
  const reduce = useReducedMotion();
  const [pressed, setPressed] = useState(false);
  const w = size === "sm" ? 30 : 38;
  const h = size === "sm" ? 17 : 21;
  const thumb = size === "sm" ? 13 : 17;
  const pad = 2;
  const stretch = pressed && !reduce ? 3 : 0;
  const knobW = thumb + stretch;
  const x = checked ? w - pad * 2 - knobW : 0;

  return (
    <div className={cn("flex flex-col gap-0.5", disabled && "opacity-50", className)}>
      <label className={cn("inline-flex w-fit items-center gap-2.5 select-none", disabled ? "cursor-not-allowed" : "cursor-pointer")}>
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          disabled={disabled}
          name={name}
          onClick={() => !disabled && onChange(!checked)}
          onPointerDown={() => !disabled && setPressed(true)}
          onPointerUp={() => setPressed(false)}
          onPointerLeave={() => setPressed(false)}
          onPointerCancel={() => setPressed(false)}
          style={{ width: w, height: h }}
          className={cn(
            "relative inline-flex shrink-0 items-center rounded-full border border-transparent",
            "transition-[background-color,box-shadow] duration-180 ease-settle",
            checked ? "bg-brand" : "bg-input hover:bg-border-strong",
          )}
        >
          <motion.span
            style={{ top: pad, left: pad, height: thumb }}
            className="pointer-events-none absolute rounded-full bg-white shadow-xs"
            initial={false}
            animate={{ x, width: knobW }}
            transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 32 }}
          />
        </button>
        {label != null && (
          <span className={cn("font-medium text-foreground", size === "sm" ? "text-[13px]" : "text-sm")}>
            {label}
          </span>
        )}
      </label>
      {description != null && (
        <p
          className={cn(
            "text-xs leading-4.5 text-muted-foreground",
            size === "sm" ? "ps-[40px]" : "ps-[48px]",
          )}
        >
          {description}
        </p>
      )}
    </div>
  );
}

const inputBase =
  "w-full rounded-lg border border-input bg-background px-3 text-[13px] text-foreground placeholder:text-muted-foreground/75 " +
  "transition-[border-color,background-color,box-shadow] duration-150 " +
  "hover:border-border-strong focus:border-brand focus:outline-none focus:ring-2 focus:ring-ring " +
  "disabled:cursor-not-allowed disabled:opacity-55";

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "onChange"> {
  label?: ReactNode;
  description?: ReactNode;
  error?: string;
  mono?: boolean;
  onChange: (value: string) => void;
}

export function TextInput({
  label,
  description,
  error,
  mono = false,
  className,
  id,
  onChange,
  ...rest
}: TextInputProps) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      {label != null && (
        <label htmlFor={fieldId} className="text-[13px] leading-4.5 font-medium text-foreground">
          {label}
        </label>
      )}
      <input
        id={fieldId}
        {...rest}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          inputBase,
          "h-9",
          mono && "font-mono text-xs",
          error && "border-destructive focus:border-destructive focus:ring-destructive/25",
        )}
      />
      {error ? (
        <p role="alert" className="text-xs leading-4 text-destructive-strong">
          {error}
        </p>
      ) : (
        description != null && (
          <p className="text-xs leading-4.5 text-muted-foreground">{description}</p>
        )
      )}
    </div>
  );
}

export function NumberInput({
  label,
  description,
  error,
  value,
  min,
  max,
  step = 1,
  disabled,
  name,
  placeholder,
  suffix,
  onChange,
  className,
}: {
  label?: ReactNode;
  description?: ReactNode;
  error?: string;
  value: number | string;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  name?: string;
  placeholder?: string;
  suffix?: ReactNode;
  onChange: (raw: string) => void;
  className?: string;
}) {
  const id = useId();
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      {label != null && (
        <label htmlFor={id} className="text-[13px] leading-4.5 font-medium text-foreground">
          {label}
        </label>
      )}
      <div className="relative flex items-center">
        <input
          id={id}
          name={name}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={cn(
            inputBase,
            "h-9 font-mono text-xs tabular-nums",
            suffix != null && "pe-14",
            error && "border-destructive focus:border-destructive focus:ring-destructive/25",
          )}
        />
        {suffix != null && (
          <span className="pointer-events-none absolute right-3 text-[11px] font-medium text-muted-foreground">
            {suffix}
          </span>
        )}
      </div>
      {error ? (
        <p role="alert" className="text-xs leading-4 text-destructive-strong">
          {error}
        </p>
      ) : (
        description != null && (
          <p className="text-xs leading-4.5 text-muted-foreground">{description}</p>
        )
      )}
    </div>
  );
}

export function PasswordInput({
  label,
  description,
  error,
  value,
  onChange,
  placeholder,
  disabled,
  autoComplete = "current-password",
  autoFocus,
  name,
  className,
}: {
  label?: ReactNode;
  description?: ReactNode;
  error?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  autoComplete?: string;
  autoFocus?: boolean;
  name?: string;
  className?: string;
}) {
  const [visible, setVisible] = useState(false);
  const id = useId();
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      {label != null && (
        <label htmlFor={id} className="text-[13px] leading-4.5 font-medium text-foreground">
          {label}
        </label>
      )}
      <div className="relative flex items-center">
        <input
          id={id}
          name={name}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          disabled={disabled}
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={cn(
            inputBase,
            "h-9 pe-9",
            error && "border-destructive focus:border-destructive focus:ring-destructive/25",
          )}
        />
        <button
          type="button"
          tabIndex={-1}
          aria-label={visible ? "隐藏密码" : "显示密码"}
          onClick={() => setVisible((v) => !v)}
          className="absolute right-1.5 flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          {visible ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-xs leading-4 text-destructive-strong">
          {error}
        </p>
      ) : (
        description != null && (
          <p className="text-xs leading-4.5 text-muted-foreground">{description}</p>
        )
      )}
    </div>
  );
}

export interface TextareaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange"> {
  label?: ReactNode;
  description?: ReactNode;
  error?: string;
  onChange: (value: string) => void;
}

export function Textarea({
  label,
  description,
  error,
  onChange,
  className,
  id,
  rows = 3,
  ...rest
}: TextareaProps) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      {label != null && (
        <label htmlFor={fieldId} className="text-[13px] leading-4.5 font-medium text-foreground">
          {label}
        </label>
      )}
      <textarea
        id={fieldId}
        rows={rows}
        {...rest}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          inputBase,
          "min-h-[76px] resize-y py-2 leading-5",
          error && "border-destructive focus:border-destructive focus:ring-destructive/25",
        )}
      />
      {error ? (
        <p role="alert" className="text-xs leading-4 text-destructive-strong">
          {error}
        </p>
      ) : (
        description != null && (
          <p className="text-xs leading-4.5 text-muted-foreground">{description}</p>
        )
      )}
    </div>
  );
}

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
}

export function Select<T extends string = string>({
  label,
  description,
  value,
  options,
  onChange,
  disabled = false,
  placeholder = "—",
  size = "md",
  name,
  className,
}: {
  label?: ReactNode;
  description?: ReactNode;
  value: T;
  options: Array<SelectOption<T>>;
  onChange: (next: T) => void;
  disabled?: boolean;
  placeholder?: string;
  size?: "sm" | "md";
  name?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const selected = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={cn("relative flex min-w-0 flex-col gap-1.5", className)}>
      {label != null && (
        <span className="text-[13px] leading-4.5 font-medium text-foreground">{label}</span>
      )}
      {name && <input type="hidden" name={name} value={value} />}
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          inputBase,
          "flex cursor-pointer items-center justify-between gap-2 text-left",
          size === "sm" ? "h-8 px-2.5 text-xs" : "h-9",
          open && "border-brand ring-2 ring-ring",
        )}
      >
        <span className="truncate">{selected?.label ?? placeholder}</span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-160 ease-settle",
            open && "rotate-180",
          )}
        />
      </button>
      <AnimatePresence>
        {open && (
          <motion.ul
            role="listbox"
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.98 }}
            animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
            className="absolute top-full left-0 z-50 mt-1 max-h-64 w-full min-w-[140px] overflow-auto rounded-xl border border-border-strong bg-popover p-1 shadow-lg"
          >
            {options.map((opt) => {
              const active = opt.value === value;
              return (
                <li key={opt.value} role="option" aria-selected={active}>
                  <button
                    type="button"
                    onClick={() => {
                      onChange(opt.value);
                      setOpen(false);
                    }}
                    className={cn(
                      "flex w-full cursor-pointer items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors duration-100",
                      active
                        ? "bg-brand-soft text-brand-strong font-medium"
                        : "text-foreground hover:bg-accent-hover",
                    )}
                  >
                    <span className="min-w-0">
                      <span className="block truncate">{opt.label}</span>
                      {opt.description && (
                        <span className="mt-0.5 block text-[11px] font-normal text-muted-foreground">
                          {opt.description}
                        </span>
                      )}
                    </span>
                    {active && <Check className="mt-0.5 size-3.5 shrink-0" />}
                  </button>
                </li>
              );
            })}
          </motion.ul>
        )}
      </AnimatePresence>
      {description != null && (
        <p className="text-xs leading-4.5 text-muted-foreground">{description}</p>
      )}
    </div>
  );
}

export function TagListEditor({
  label,
  description,
  values,
  onChange,
  numeric = false,
  placeholder,
  disabled = false,
  emptyHint,
  addLabel = "Add",
}: {
  label?: ReactNode;
  description?: ReactNode;
  values: string[];
  onChange: (next: string[]) => void;
  numeric?: boolean;
  placeholder?: string;
  disabled?: boolean;
  emptyHint?: string;
  addLabel?: string;
}) {
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState("");

  const add = () => {
    const clean = draft.trim();
    if (!clean) return;
    if (numeric && (!/^[1-9]\d{0,17}$/.test(clean))) {
      setErr(numeric ? "Must be a positive integer" : "Invalid value");
      return;
    }
    if (values.includes(clean)) {
      setDraft("");
      setErr("");
      return;
    }
    onChange([...values, clean]);
    setDraft("");
    setErr("");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      add();
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {label != null && (
        <span className="text-[13px] leading-4.5 font-medium text-foreground">{label}</span>
      )}
      <div className="flex gap-2">
        <input
          type="text"
          disabled={disabled}
          inputMode={numeric ? "numeric" : "text"}
          placeholder={placeholder}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            if (err) setErr("");
          }}
          onKeyDown={onKeyDown}
          className={cn(inputBase, "h-8 font-mono text-xs")}
        />
        <button
          type="button"
          disabled={disabled || !draft.trim()}
          onClick={add}
          className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-border bg-secondary px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent-hover disabled:pointer-events-none disabled:opacity-45"
        >
          <Plus className="size-3.5" />
          {addLabel}
        </button>
      </div>
      {err && <p className="text-xs text-destructive-strong">{err}</p>}
      <div className="flex min-h-[28px] flex-wrap items-center gap-1.5 pt-0.5">
        {values.length === 0 ? (
          <span className="text-xs text-muted-foreground">{emptyHint ?? "—"}</span>
        ) : (
          values.map((val) => (
            <span
              key={val}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-secondary px-2 py-0.5 font-mono text-xs text-foreground"
            >
              {val}
              {!disabled && (
                <button
                  type="button"
                  aria-label={`Remove ${val}`}
                  onClick={() => onChange(values.filter((v) => v !== val))}
                  className="cursor-pointer rounded p-0.5 text-muted-foreground transition-colors hover:text-destructive-strong"
                >
                  <X className="size-3" />
                </button>
              )}
            </span>
          ))
        )}
      </div>
      {description != null && (
        <p className="text-xs leading-4.5 text-muted-foreground">{description}</p>
      )}
    </div>
  );
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  size = "sm",
  ariaLabel,
  className,
}: {
  value: T;
  options: Array<{ value: T; label: ReactNode }>;
  onChange: (next: T) => void;
  size?: "xs" | "sm";
  ariaLabel?: string;
  className?: string;
}) {
  const id = useId();
  const reduce = useReducedMotion();
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        "inline-flex items-center gap-0.5 rounded-lg border border-border bg-muted p-0.5",
        className,
      )}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            className={cn(
              "relative cursor-pointer rounded-md font-medium whitespace-nowrap transition-colors duration-150",
              size === "xs" ? "px-2 py-1 text-[11px]" : "px-2.5 py-1 text-xs",
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {active && (
              <motion.span
                layoutId={`seg-${id}`}
                transition={
                  reduce ? { duration: 0 } : { type: "spring", stiffness: 460, damping: 36 }
                }
                className="absolute inset-0 rounded-md border border-border bg-card shadow-xs"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}
