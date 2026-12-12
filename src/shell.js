// Згенеровано з src/shell.ts (scripts/build-js-fallback.mjs). Не редагувати вручну.
import { createShellController } from "./shell-controller.js";
import { createShellDashboard } from "./shell-dashboard.js";
import { createModuleLoader, playLaunchSplash } from "./shell-loader.js";
import { bindShellQuickNav } from "./shell-quick-nav.js";
import { createShellReport } from "./shell-report.js";
import { createShellSettings } from "./shell-settings.js";
import { createSupabaseRestClient } from "./supabase-api.js";
let dashboard = null;
const restClient = createSupabaseRestClient();
const reportRoot = document.getElementById("shell-report");
const report = reportRoot ? createShellReport({ root: reportRoot, client: restClient, window }) : null;
const quickNav = document.querySelector("#shell-quick-nav");
const splashRoot = document.getElementById("app-splash");
if (splashRoot) playLaunchSplash({ document, window, root: splashRoot });
const framesHost = document.getElementById("shell-frames");
const moduleLoader = framesHost ? createModuleLoader({ document, host: framesHost, window }) : void 0;
const shellController = createShellController({
  document,
  window,
  moduleLoader,
  onSectionShown: (section) => {
    if (section === "home") void dashboard?.refresh();
  }
});
if (quickNav) bindShellQuickNav(quickNav, shellController.showSection);
const homeContainer = document.getElementById("shell-home");
if (homeContainer) {
  dashboard = createShellDashboard({
    container: homeContainer,
    client: restClient,
    onNavigate: shellController.showSection,
    onOpenReport: () => report?.open()
  });
}
const settings = createShellSettings({ document, window });
settings.bind();
shellController.bind();
shellController.start();
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js?v=10", { updateViaCache: "none" }).then((registration) => registration.update()).catch(() => {
  });
}
