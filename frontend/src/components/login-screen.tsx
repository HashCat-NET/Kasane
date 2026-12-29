// 管理员登录页面组件，提供密码提交、错误提示及登录前语言/主题切换入口。
import { motion, useReducedMotion } from "motion/react";
import { KeyRound, Languages, Lock, Moon, Sun } from "lucide-react";
import { useState } from "react";
import { loginRequest } from "@/lib/api";
import { formatError } from "@/lib/i18n";
import { useApp } from "@/lib/store";
import { KasaneMark } from "./ui/brand";
import { PasswordInput } from "./ui/controls";
import { Button, IconButton, InlineError } from "./ui/primitives";

/** WebUI 登录页；认证成功后将服务端返回的 CSRF 令牌写入内存会话态。 */
export function LoginScreen() {
  const { loginSuccess, locale, dark, toggleTheme, toggleLocale, tr } = useApp();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reduce = useReducedMotion();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    setError("");
    try {
      const csrf = await loginRequest(password);
      setPassword("");
      loginSuccess(csrf);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "LOGIN_FAILED";
      setError(formatError(msg, locale));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="relative flex min-h-dvh flex-col items-center justify-center overflow-hidden bg-background px-4 py-10">
      {/* 克制的背景微光与网格肌理 */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage:
            "radial-gradient(ellipse 68% 48% at 50% 0%, color-mix(in srgb, var(--brand) 16%, transparent), transparent 72%)",
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.035]"
        style={{
          backgroundImage:
            "linear-gradient(to right, currentColor 1px, transparent 1px), linear-gradient(to bottom, currentColor 1px, transparent 1px)",
          backgroundSize: "48px 48px",
        }}
      />

      {/* 右上角语言与主题 */}
      <div className="fixed top-4 right-4 z-20 flex items-center gap-1">
        <button
          type="button"
          onClick={toggleLocale}
          className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-border bg-card/80 px-2.5 text-xs font-medium text-secondary-foreground backdrop-blur transition-colors hover:border-border-strong hover:text-foreground"
        >
          <Languages className="size-3.5" />
          <span className="font-mono text-[11px]">{locale === "zh" ? "EN" : "中"}</span>
        </button>
        <IconButton
          aria-label={tr("切换深浅主题", "Toggle theme")}
          size="sm"
          variant="secondary"
          onClick={(e) => toggleTheme(e.currentTarget)}
        >
          {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
        </IconButton>
      </div>

      <motion.div
        initial={reduce ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.985 }}
        animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
        className="relative z-10 w-full max-w-[392px]"
      >
        <div className="overflow-hidden rounded-2xl border border-border-strong bg-card shadow-xl">
          <div className="border-b border-border px-6 pt-6 pb-5">
            <div className="flex items-center gap-3">
              <div className="flex size-11 items-center justify-center rounded-xl border border-brand/25 bg-brand-soft text-brand">
                <KasaneMark className="size-6" />
              </div>
              <div className="min-w-0">
                <h1 className="text-[17px] leading-6 font-semibold tracking-[-0.015em] text-foreground">
                  Kasane <span className="font-normal text-muted-foreground">· 重ね</span>
                </h1>
                <p className="text-xs text-muted-foreground">
                  {tr("OneBot v11 协议中转管理台", "OneBot v11 Relay Console")}
                </p>
              </div>
            </div>
          </div>

          <form onSubmit={submit} className="flex flex-col gap-4 px-6 py-5">
            <PasswordInput
              label={tr("管理密码", "Admin password")}
              placeholder={tr("输入初始化或环境变量密码", "Enter admin password")}
              autoComplete="current-password"
              autoFocus
              disabled={busy}
              value={password}
              onChange={(v) => {
                setPassword(v);
                if (error) setError("");
              }}
            />
            {error && <InlineError>{error}</InlineError>}
            <Button
              type="submit"
              variant="primary"
              size="lg"
              loading={busy}
              disabled={!password}
              iconStart={<KeyRound />}
              className="w-full"
            >
              {busy ? tr("正在验证…", "Signing in…") : tr("登录控制台", "Sign in")}
            </Button>
          </form>

          <div className="flex items-center gap-2 border-t border-border bg-muted/45 px-6 py-3 text-[11.5px] leading-4.5 text-muted-foreground">
            <Lock className="size-3.5 shrink-0 text-brand-strong" aria-hidden="true" />
            <span>
              {tr(
                "Argon2 校验 · HttpOnly Cookie 会话 · CSRF 令牌仅驻内存",
                "Argon2 auth · HttpOnly session cookie · In-memory CSRF token",
              )}
            </span>
          </div>
        </div>
      </motion.div>
    </main>
  );
}
