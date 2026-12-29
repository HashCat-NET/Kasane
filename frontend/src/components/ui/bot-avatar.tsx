// Bot 头像展示组件。
//
// 通过同源鉴权端点 /api/bot-avatar/{bot} 加载并缓存官方头像，未拉取或加载失败时自动回退到线性图标。
import { Bot } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/format";

export function BotAvatar({
  botId,
  name,
  hasAvatar,
  avatarRev,
  online,
  enabled,
  size = "md",
  className,
}: {
  botId: string;
  name?: string | null;
  hasAvatar?: boolean;
  avatarRev?: string;
  online?: boolean;
  enabled?: boolean;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const [broken, setBroken] = useState(false);
  const src =
    hasAvatar && botId
      ? `/api/bot-avatar/${encodeURIComponent(botId)}${avatarRev ? `?v=${encodeURIComponent(avatarRev)}` : ""}`
      : "";

  useEffect(() => {
    setBroken(false);
  }, [src]);

  const sizeClass =
    size === "sm" ? "size-8 rounded-lg" : size === "lg" ? "size-12 rounded-xl" : "size-10 rounded-xl";
  const iconClass = size === "sm" ? "size-4" : size === "lg" ? "size-6" : "size-5";

  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden border",
        sizeClass,
        online
          ? "border-success/30 bg-success-soft text-success-strong"
          : enabled
            ? "border-brand/25 bg-brand-soft text-brand-strong"
            : "border-border bg-muted text-muted-foreground",
        className,
      )}
    >
      {src && !broken ? (
        <img
          src={src}
          alt={name || botId}
          className="size-full object-cover"
          onError={() => setBroken(true)}
        />
      ) : (
        <Bot className={iconClass} aria-hidden="true" />
      )}
    </span>
  );
}
