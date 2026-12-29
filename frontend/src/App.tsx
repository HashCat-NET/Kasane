// WebUI 根组件。
//
// 根据认证状态在登录页与主控制台间做过渡切换，并统一挂载命令面板、
// 确认弹窗、未保存离开提醒以及全局通知栈。
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from "motion/react";
import { AppShell } from "./components/app-shell";
import { CommandMenu } from "./components/command-menu";
import { LoginScreen } from "./components/login-screen";
import { ConfirmDialog, Dialog, Toaster } from "./components/ui/overlays";
import { Button } from "./components/ui/primitives";
import { AppProvider, useApp } from "./lib/store";
import { BackendsPage } from "./pages/backends";
import { BotsPage } from "./pages/bots";
import { GroupsPage } from "./pages/groups";
import { IdentitiesPage } from "./pages/identities";
import { LogsPage } from "./pages/logs";
import { MessagesPage } from "./pages/messages";
import { OverviewPage } from "./pages/overview";
import { SettingsPage } from "./pages/settings";
import { VerificationPage } from "./pages/verification";

function ActivePage() {
  const { page } = useApp();
  switch (page) {
    case "overview":
      return <OverviewPage />;
    case "bots":
      return <BotsPage />;
    case "backends":
      return <BackendsPage />;
    case "identities":
      return <IdentitiesPage />;
    case "groups":
      return <GroupsPage />;
    case "messages":
      return <MessagesPage />;
    case "verification":
      return <VerificationPage />;
    case "logs":
      return <LogsPage />;
    case "settings":
      return <SettingsPage />;
  }
}

function RootView() {
  const {
    authenticated,
    toasts,
    dismissToast,
    confirmState,
    confirmBusy,
    closeConfirm,
    runConfirm,
    pendingNav,
    setPendingNav,
    forceNavigate,
    tr,
  } = useApp();
  const reduce = useReducedMotion();

  return (
    <>
      <AnimatePresence mode="wait" initial={false}>
        {authenticated ? (
          <motion.div
            key="console"
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
          >
            <AppShell>
              <ActivePage />
            </AppShell>
            <CommandMenu />
          </motion.div>
        ) : (
          <motion.div
            key="login"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
          >
            <LoginScreen />
          </motion.div>
        )}
      </AnimatePresence>

      <ConfirmDialog
        state={confirmState}
        busy={confirmBusy}
        onClose={closeConfirm}
        onConfirm={runConfirm}
        defaultCancel={tr("取消", "Cancel")}
        defaultConfirm={tr("确认", "Confirm")}
      />

      <Dialog
        open={Boolean(pendingNav)}
        onClose={() => setPendingNav(null)}
        maxWidth="max-w-md"
        title={tr("有未保存的配置修改", "Unsaved configuration changes")}
        description={tr(
          "离开设置页将丢弃当前草稿。确定继续跳转吗？",
          "Leaving Settings will discard your unsaved draft. Continue?",
        )}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setPendingNav(null)}>
              {tr("留在本页", "Stay here")}
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => pendingNav && forceNavigate(pendingNav)}
            >
              {tr("放弃修改并离开", "Discard & leave")}
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-5 text-muted-foreground">
          {tr(
            "你可以返回设置页底部点击「保存配置」，将修改校验并原子写入磁盘。",
            "You can return to Settings and click Save changes to validate and write to disk.",
          )}
        </p>
      </Dialog>

      <Toaster items={toasts} onDismiss={dismissToast} />
    </>
  );
}

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <AppProvider>
        <RootView />
      </AppProvider>
    </MotionConfig>
  );
}
