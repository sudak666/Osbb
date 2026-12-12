import { createShellController } from './shell-controller.ts';
import { createShellDashboard } from './shell-dashboard.ts';
import { createModuleLoader, playLaunchSplash } from './shell-loader.ts';
import { bindShellQuickNav } from './shell-quick-nav.ts';
import { createShellReport } from './shell-report.ts';
import { createShellSettings } from './shell-settings.ts';
import { createSupabaseRestClient } from './supabase-api.ts';

let dashboard: ReturnType<typeof createShellDashboard> | null = null;
const restClient = createSupabaseRestClient();
const reportRoot = document.getElementById('shell-report');
const report = reportRoot ? createShellReport({ root: reportRoot, client: restClient, window }) : null;
const quickNav = document.querySelector<HTMLDialogElement>('#shell-quick-nav');
const splashRoot = document.getElementById('app-splash');
if (splashRoot) playLaunchSplash({ document, window, root: splashRoot });
const framesHost = document.getElementById('shell-frames');
const moduleLoader = framesHost ? createModuleLoader({ document, host: framesHost, window }) : undefined;
const shellController = createShellController({
    document, window, moduleLoader,
    onSectionShown: (section) => { if (section === 'home') void dashboard?.refresh(); },
});
if (quickNav) bindShellQuickNav(quickNav, shellController.showSection);
const homeContainer = document.getElementById('shell-home');
if (homeContainer) {
    dashboard = createShellDashboard({
        container: homeContainer,
        client: restClient,
        onNavigate: shellController.showSection,
        onOpenReport: () => report?.open(),
    });
}

// Тема й ширина бічного меню — у бічній панелі («Налаштування») і в листі «Ще».
// PIN і автоблокування прибрано (грудень 2026): застосунком користується лише власник.
const settings = createShellSettings({ document, window });
settings.bind();

shellController.bind();
shellController.start();

if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js?v=10', { updateViaCache: 'none' })
        .then((registration) => registration.update())
        .catch(() => {});
}
