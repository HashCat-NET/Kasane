// 基于 View Transition API 的深浅色主题圆形扩散过渡控制器。
//
// 在不支持 View Transition 或用户启用 prefers-reduced-motion 时直接切换主题；
// 动画进行中收到连续切换时仅保留队列奇偶性并在结束后执行一次快速追赶过渡。
import { flushSync } from "react-dom";

export type ThemeRevealOrigin = Element | { x: number; y: number } | null;

const REVEAL_MS = 460;
const CATCH_UP_MS = 220;

let running: ViewTransition | null = null;
let pending = 0;
let replayLast: ((durationMs?: number) => void) | null = null;

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function originPoint(origin: ThemeRevealOrigin): { x: number; y: number } {
  if (origin instanceof Element) {
    const rect = origin.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }
  if (origin) return origin;
  return { x: window.innerWidth - 48, y: 36 };
}

/** 从触发元素或坐标发起主题扩散过渡；回调 `apply` 会经 `flushSync` 同步落盘 DOM。 */
export function switchThemeWithReveal(
  origin: ThemeRevealOrigin,
  apply: () => void,
  replay?: (durationMs?: number) => void,
  durationMs?: number,
): void {
  const canAnimate = typeof document.startViewTransition === "function" && !prefersReducedMotion();
  if (!canAnimate) {
    apply();
    pending = 0;
    return;
  }
  if (running) {
    if (!replay) return;
    pending += 1;
    replayLast = replay;
    return;
  }
  const { x, y } = originPoint(origin);
  const w = window.innerWidth;
  const h = window.innerHeight;
  const radius = Math.hypot(Math.max(x, w - x), Math.max(y, h - y));
  const root = document.documentElement;
  root.style.setProperty("--ks-reveal-x", `${Math.round(x)}px`);
  root.style.setProperty("--ks-reveal-y", `${Math.round(y)}px`);
  root.style.setProperty("--ks-reveal-radius", `${Math.ceil(radius)}px`);
  root.style.setProperty("--ks-reveal-duration", `${durationMs ?? REVEAL_MS}ms`);
  replayLast = replay ?? null;

  try {
    const transition = document.startViewTransition(() => flushSync(apply));
    running = transition;
    const settled = () => {
      if (running !== transition) return;
      running = null;
      const queued = pending;
      pending = 0;
      if (queued % 2 === 1) replayLast?.(CATCH_UP_MS);
    };
    transition.finished.then(settled, settled);
  } catch {
    running = null;
    pending = 0;
    replayLast = null;
    apply();
  }
}
