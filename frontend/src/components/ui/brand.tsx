// Kasane 品牌几何标志组件。
import { cn } from "@/lib/format";

/** Kasane（重ね）几何标志：双层错位圆角矩形，体现协议中转与重叠层语义。 */
export function KasaneMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={cn("size-7 shrink-0", className)}
    >
      <rect
        x="4"
        y="4"
        width="16"
        height="16"
        rx="4.5"
        fill="currentColor"
        fillOpacity="0.28"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <rect
        x="12"
        y="12"
        width="16"
        height="16"
        rx="4.5"
        fill="currentColor"
        fillOpacity="0.92"
      />
      <path
        d="M17.5 17.5L22.5 22.5M22.5 17.5L17.5 22.5"
        stroke="var(--brand-foreground)"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeOpacity="0.55"
      />
    </svg>
  );
}
