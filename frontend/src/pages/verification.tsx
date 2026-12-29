// 身份认证与 SMTP 状态页面。
//
// 展示当前绑定与验证模式、SMTP 凭据配置状态、每小时发信配额进度、待审批绑定队列，
// 并支持向指定测试 QQ 邮箱发起 SMTP 连通性测试发信。
import {
  CheckCircle2,
  Mail,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Timer,
} from "lucide-react";
import { useState } from "react";
import { TextInput } from "@/components/ui/controls";
import {
  Badge,
  Button,
  DefinitionList,
  EmptyBlock,
  InlineError,
  KpiCard,
  Notice,
  PageHeader,
  Panel,
  PanelBody,
  PanelHeader,
  ProgressBar,
} from "@/components/ui/primitives";
import { formatRelative, formatTimestamp } from "@/lib/format";
import { modeLabel, verificationLabel } from "@/lib/i18n";
import { useApp } from "@/lib/store";

export function VerificationPage() {
  const { data, call, confirm, toast, refresh, setPage, locale, tr } = useApp();
  const [qq, setQq] = useState("");
  const [testErr, setTestErr] = useState("");
  const [sending, setSending] = useState(false);

  const summary = data?.Verification?.[0];
  const pending = data?.Pending ?? [];
  const used = summary?.hourly_sends ?? 0;
  const limit = summary?.global_limit ?? 100;

  const submitTest = (e: React.FormEvent) => {
    e.preventDefault();
    setTestErr("");
    const num = Number(qq.trim());
    if (!/^[1-9]\d{4,10}$/.test(qq.trim()) || !Number.isSafeInteger(num)) {
      setTestErr(tr("请输入有效的测试 QQ 号（5–11 位数字）", "Enter a valid QQ number (5–11 digits)"));
      return;
    }
    confirm({
      title: tr("发送 SMTP 测试邮件", "Send SMTP test email"),
      description: tr(
        `将向 ${num}@qq.com 发送一封测试邮件以验证 SMTP 连通性与凭据。`,
        `Sends a test message to ${num}@qq.com to verify SMTP connectivity.`,
      ),
      confirmLabel: tr("发送测试", "Send test"),
      onConfirm: async () => {
        setSending(true);
        try {
          await call("smtp", { confirm: true, id: num });
          toast("success", tr("测试邮件已发送", "Test email sent"), `${num}@qq.com`);
          setQq("");
          void refresh(true);
        } finally {
          setSending(false);
        }
      },
    });
  };

  const approvePending = (id: number, maskedQq: string | null) => {
    confirm({
      title: tr(`批准待审绑定 #${id}`, `Approve binding #${id}`),
      description: tr(
        `将把脱敏 QQ ${maskedQq ?? "—"} 正式绑定至该用户。`,
        `Approves binding of masked QQ ${maskedQq ?? "—"}.`,
      ),
      confirmLabel: tr("批准", "Approve"),
      onConfirm: async () => {
        await call("approve", { confirm: true, id });
        toast("success", tr("已批准绑定", "Binding approved"));
        void refresh(true);
      },
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={tr("认证", "Verification")}
        description={tr(
          "绑定验证模式、SMTP 邮件发信状态、限流策略及待审批队列",
          "Identity verification policy, SMTP health, rate limits and pending queue",
        )}
        actions={
          <Button variant="secondary" size="sm" iconStart={<Settings />} onClick={() => setPage("settings")}>
            {tr("编辑认证与 SMTP 配置", "Edit in Settings")}
          </Button>
        }
      />

      {summary?.verification_mode === "none" && (
        <Notice tone="warning" icon={<ShieldAlert className="size-4 shrink-0 text-warning-strong" />}>
          {tr(
            "当前为免认证模式，任何用户都可以声称绑定任意 QQ 号。生产环境建议切换为 QQ 邮箱验证码或管理员审批。",
            "Verification is disabled (none). Switch to qq_email or admin for production safety.",
          )}
        </Notice>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          label={tr("认证模式", "Mode")}
          value={summary ? verificationLabel(summary.verification_mode, locale) : "—"}
          sub={summary ? `${tr("绑定策略", "Policy")}: ${modeLabel(summary.identity_mode, locale)}` : undefined}
          icon={<ShieldCheck />}
          tone={summary?.verification_mode === "none" ? "warning" : "brand"}
        />
        <KpiCard
          label={tr("待验证 / 待审批", "Pending queue")}
          value={summary ? summary.pending : "—"}
          sub={tr("未过期的绑定请求", "Active unexpired requests")}
          icon={<Timer />}
          tone={summary && summary.pending > 0 ? "warning" : "neutral"}
        />
        <KpiCard
          label={tr("近 1 小时发信", "Sent (1h)")}
          value={summary ? `${used} / ${limit}` : "—"}
          sub={tr("全局每小时发信额度", "Global hourly quota")}
          icon={<Send />}
          tone={used >= limit * 0.8 ? "warning" : "success"}
        />
        <KpiCard
          label={tr("SMTP 发信", "SMTP status")}
          value={summary?.smtp ? tr("已启用", "Enabled") : tr("未启用", "Disabled")}
          sub={summary?.smtp_host ? `${summary.smtp_host}:${summary.smtp_port}` : undefined}
          icon={<Mail />}
          tone={summary?.smtp ? "success" : "neutral"}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Panel>
          <PanelHeader
            title={tr("限流与验证码策略", "Rate limits & OTP policy")}
            icon={<ShieldCheck />}
          />
          <PanelBody className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">{tr("全局小时额度使用", "Hourly quota used")}</span>
                <span className="font-mono text-foreground tabular-nums">
                  {used} / {limit}
                </span>
              </div>
              <ProgressBar
                value={used}
                max={limit}
                tone={used >= limit * 0.9 ? "destructive" : used >= limit * 0.7 ? "warning" : "brand"}
              />
            </div>
            <DefinitionList
              items={[
                [tr("验证码长度", "Code length"), summary ? `${summary.code_length} ${tr("位", "digits")}` : "—"],
                [tr("有效期", "TTL"), summary ? `${summary.expire_seconds} s` : "—"],
                [tr("重发冷却", "Resend cooldown"), summary ? `${summary.resend_interval_seconds} s` : "—"],
                [tr("最大尝试次数", "Max attempts"), summary ? String(summary.max_attempts) : "—"],
                [tr("单用户每小时上限", "Per user / hour"), summary ? String(summary.max_per_user_per_hour) : "—"],
                [tr("单邮箱每小时上限", "Per email / hour"), summary ? String(summary.max_per_email_per_hour) : "—"],
                [tr("全局每小时上限", "Global / hour"), summary ? String(summary.global_limit) : "—"],
              ]}
            />
          </PanelBody>
        </Panel>

        <Panel>
          <PanelHeader
            title={tr("SMTP 凭据与测试发信", "SMTP health & test")}
            icon={<Mail />}
          />
          <PanelBody className="flex flex-col gap-4">
            <div className="flex flex-wrap gap-2">
              <Badge tone={summary?.smtp ? "success" : "neutral"} dot>
                {summary?.smtp ? tr("SMTP 已启用", "SMTP on") : tr("SMTP 未启用", "SMTP off")}
              </Badge>
              <Badge tone={summary?.smtp_username_configured ? "success" : "warning"}>
                {summary?.smtp_username_configured
                  ? tr("账号已配置", "Username set")
                  : tr("未设账号", "No username")}
              </Badge>
              <Badge tone={summary?.smtp_from_configured ? "success" : "warning"}>
                {summary?.smtp_from_configured
                  ? tr("发件人已配置", "From set")
                  : tr("未设发件人", "No From")}
              </Badge>
              <Badge tone={summary?.smtp_password_configured ? "success" : "warning"}>
                {summary?.smtp_password_configured
                  ? tr("密码已配置", "Password set")
                  : tr("未设密码", "No password")}
              </Badge>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              {tr(
                "SMTP 账号、发件地址与密码均不在管理台明文回显。要测试真实发信连通性，请填入你的测试 QQ 号。",
                "SMTP username, sender and password are never echoed. Enter a test QQ number below to verify delivery.",
              )}
            </p>
            <form onSubmit={submitTest} className="flex flex-col gap-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <TextInput
                  className="flex-1"
                  label={tr("目标 QQ 号", "Recipient QQ number")}
                  mono
                  placeholder="123456789"
                  value={qq}
                  onChange={(v) => {
                    setQq(v);
                    if (testErr) setTestErr("");
                  }}
                />
                <Button
                  type="submit"
                  variant="primary"
                  loading={sending}
                  disabled={!summary?.smtp || !qq.trim()}
                  iconStart={<Send />}
                >
                  {tr("发送测试邮件", "Send test")}
                </Button>
              </div>
              {testErr && <InlineError>{testErr}</InlineError>}
              {!summary?.smtp && (
                <p className="text-xs text-warning-strong">
                  {tr("请先在「设置 → 邮件认证」中启用 SMTP 并重启服务。", "Enable SMTP in Settings first and restart Kasane.")}
                </p>
              )}
            </form>
          </PanelBody>
        </Panel>
      </div>

      {/* 待审批队列 */}
      <Panel>
        <PanelHeader
          title={tr("待审批 / 验证中请求", "Pending binding requests")}
          description={tr("未过期的绑定申请（QQ 号已脱敏）", "Active unexpired binding requests")}
          icon={<CheckCircle2 />}
        />
        <PanelBody flush>
          {pending.length === 0 ? (
            <EmptyBlock
              icon={<CheckCircle2 />}
              title={tr("当前没有待处理的绑定请求", "No pending binding requests")}
              description={tr("用户发起 /bind 或等待管理员审批时会显示在这里。", "Pending requests appear here when users run /bind.")}
              className="py-8"
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-left text-[13px]">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground">
                    <th className="px-4 py-2.5">{tr("用户 ID", "User")}</th>
                    <th className="px-4 py-2.5">{tr("目标 QQ", "Target QQ")}</th>
                    <th className="px-4 py-2.5">{tr("类型", "Op")}</th>
                    <th className="px-4 py-2.5">{tr("尝试 / 状态", "Tries")}</th>
                    <th className="px-4 py-2.5">{tr("过期时间", "Expires")}</th>
                    <th className="px-4 py-2.5 text-right">{tr("操作", "Action")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {pending.map((row) => (
                    <tr key={row.id} className="hover:bg-muted/35">
                      <td className="px-4 py-2.5 font-mono text-xs text-foreground">
                        #{row.id} · {row.virtual}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-foreground">
                        {row.qq ?? "—"}
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge variant="outline" size="xs">
                          {row.op}
                        </Badge>
                      </td>
                      <td className="px-4 py-2.5 text-xs text-muted-foreground">
                        {row.tries} · {row.ready ? tr("已发送", "Ready") : tr("待发", "Queued")}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-muted-foreground" title={formatTimestamp(row.expires)}>
                        {formatRelative(row.expires, locale)}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {summary?.verification_mode === "admin" ? (
                          <Button
                            size="xs"
                            variant="primary"
                            iconStart={<CheckCircle2 />}
                            onClick={() => approvePending(row.id, row.qq)}
                          >
                            {tr("批准", "Approve")}
                          </Button>
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            {tr("等待验证码", "Awaiting OTP")}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </PanelBody>
      </Panel>
    </div>
  );
}
