import { Toaster } from "@comp/ui/components/sonner";
import { ThemeProvider } from "@comp/ui/components/theme-provider";
import { createRootRouteWithContext, Outlet } from "@tanstack/react-router";
import { SessionWatcher } from "../components/session-watcher.tsx";
import { SubmitShortcut } from "../components/submit-shortcut.tsx";
import type { RouterContext } from "../router.tsx";

export const Route = createRootRouteWithContext<RouterContext>()({
  component: RootLayout,
});

function RootLayout() {
  return (
    <ThemeProvider>
      <SessionWatcher />
      <SubmitShortcut />
      <Outlet />
      <Toaster />
    </ThemeProvider>
  );
}
