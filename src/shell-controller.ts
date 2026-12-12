import { isUuid } from './app-security.ts';
import { isShellTabName, ShellStore, type ShellTabName, TAB_SRC } from './shell-state.ts';
import {
    DEFAULT_SECTION, defaultSectionFor, isMobilePrimarySection, isSectionFocus, isShellSection, sectionForModulePage,
    sectionModule, type ShellSection,
} from './shell-nav.ts';

const SECTION_STORAGE_KEY = 'shell_section';

export interface ShellControllerDeps {
    document: Document;
    window: Window;
    store?: ShellStore;
    /** Викликається щоразу, коли shell показує розділ (напр., оновити «Головну»). */
    onSectionShown?: (section: ShellSection) => void;
    /** Екран завантаження модуля (вежа) — поки iframe активного модуля ще не готовий. */
    moduleLoader?: { show(module: ShellTabName): void; hide(finished: boolean): void };
}

export interface ShellController {
    bind(): void;
    /** Показати shell і відкрити останній розділ. PIN немає (грудень 2026) — викликається одразу. */
    start(): void;
    switchTab(name: ShellTabName): void;
    showSection(section: ShellSection, focus?: string, query?: string): void;
    getSection(): ShellSection;
}

export function createShellController(deps: ShellControllerDeps): ShellController {
    const doc = deps.document;
    const win = deps.window;
    const store = deps.store ?? new ShellStore();
    let currentSection: ShellSection = DEFAULT_SECTION;
    const lastModuleSection: Record<ShellTabName, ShellSection> = { journal: defaultSectionFor('journal'), sklad: defaultSectionFor('sklad') };
    const frameReady: Partial<Record<ShellTabName, boolean>> = {};
    const pendingSection: Partial<Record<ShellTabName, { section: ShellSection; focus?: string; query?: string }>> = {};

    function requireElement<T extends HTMLElement>(id: string): T {
        const element = doc.getElementById(id);
        if (!element) throw new Error(`Missing shell element: ${id}`);
        return element as T;
    }

    function start(): void {
        requireElement('shell-main').style.display = 'flex';
        showSection(restoreSection());
    }

    function frameFor(name: ShellTabName): HTMLIFrameElement | null {
        return doc.getElementById('frame-' + name) as HTMLIFrameElement | null;
    }

    function restoreSection(): ShellSection {
        try {
            const saved = win.sessionStorage?.getItem(SECTION_STORAGE_KEY);
            if (isShellSection(saved)) return saved;
        } catch { /* sessionStorage може бути недоступний */ }
        return currentSection;
    }

    function rememberSection(section: ShellSection): void {
        try { win.sessionStorage?.setItem(SECTION_STORAGE_KEY, section); } catch { /* best-effort */ }
    }

    /** Вежа видна, лише поки вантажиться iframe саме того модуля, що зараз на екрані. */
    function syncModuleLoader(finished: boolean): void {
        const module = sectionModule(currentSection);
        if (module && store.isTabLoaded(module) && !frameReady[module]) deps.moduleLoader?.show(module);
        else deps.moduleLoader?.hide(finished);
    }

    /** Перше відкриття вантажить iframe одразу з потрібним розділом; далі — postMessage. */
    function loadTab(name: ShellTabName, section: ShellSection = lastModuleSection[name], focus?: string, query?: string): void {
        const frame = frameFor(name);
        if (!frame) return;
        const navigation = { section, ...(focus ? { focus } : {}), ...(query ? { query } : {}) };
        if (!store.isTabLoaded(name)) {
            const urlFocus = query ? undefined : focus;
            if (query) pendingSection[name] = navigation;
            const params = [
                section === defaultSectionFor(name) && !urlFocus ? '' : `&section=${encodeURIComponent(section)}`,
                urlFocus ? `&focus=${encodeURIComponent(urlFocus)}` : '',
            ].join('');
            frame.src = `${TAB_SRC[name]}${params}`;
            store.markTabLoaded(name);
            return;
        }
        if (!frameReady[name]) { pendingSection[name] = navigation; return; }
        frame.contentWindow?.postMessage({ type: 'osbb:navigate', ...navigation }, win.location.origin);
    }

    function bindShellControls(): void {
        win.addEventListener('message', (event: MessageEvent) => {
            if (event.origin !== win.location.origin) return;
            const fromShellFrame = [...doc.querySelectorAll<HTMLIFrameElement>('#shell-frames iframe')]
                .some((frame) => frame.contentWindow === event.source);
            if (!fromShellFrame) return;
            if (event.data?.type === 'osbb:section-changed') {
                const sourceFrame = [...doc.querySelectorAll<HTMLIFrameElement>('#shell-frames iframe')]
                    .find((frame) => frame.contentWindow === event.source);
                const module = sourceFrame?.id === 'frame-journal' ? 'journal' : sourceFrame?.id === 'frame-sklad' ? 'sklad' : null;
                const section = module ? sectionForModulePage(module, event.data.section) : null;
                if (module && section) {
                    lastModuleSection[module] = section;
                    if (sectionModule(currentSection) === module && section !== currentSection) {
                        currentSection = section;
                        rememberSection(section);
                        renderNavState();
                    }
                }
            }
        });

        doc.querySelectorAll<HTMLIFrameElement>('#shell-frames iframe').forEach(frame => {
            frame.addEventListener('load', () => {
                const module: ShellTabName | null = frame.id === 'frame-journal' ? 'journal' : frame.id === 'frame-sklad' ? 'sklad' : null;
                if (module && frame.src) {
                    frameReady[module] = true;
                    const pending = pendingSection[module];
                    delete pendingSection[module];
                    if (pending) frame.contentWindow?.postMessage({ type: 'osbb:navigate', ...pending }, win.location.origin);
                    syncModuleLoader(true);
                }
            });
        });

        doc.querySelectorAll<HTMLButtonElement>('[data-shell-tab]').forEach((button) => {
            button.addEventListener('click', () => {
                if (isShellTabName(button.dataset.shellTab)) switchTab(button.dataset.shellTab);
            });
        });
        doc.querySelectorAll<HTMLElement>('[data-shell-section]').forEach((button) => {
            button.addEventListener('click', () => {
                const section = button.dataset.shellSection;
                if (isShellSection(section)) showSection(section);
            });
        });
        doc.querySelectorAll<HTMLElement>('[data-shell-more]').forEach((button) => {
            button.addEventListener('click', () => setMoreSheetOpen(!isMoreSheetOpen()));
        });
        doc.querySelectorAll<HTMLElement>('[data-shell-more-close]').forEach((button) => {
            button.addEventListener('click', () => setMoreSheetOpen(false));
        });
        doc.addEventListener('keydown', (event) => {
            if ((event as KeyboardEvent).key === 'Escape' && isMoreSheetOpen()) setMoreSheetOpen(false);
        });
    }

    function isMoreSheetOpen(): boolean {
        const sheet = doc.getElementById('shell-more-sheet');
        return Boolean(sheet && !sheet.hidden);
    }

    function setMoreSheetOpen(open: boolean): void {
        const sheet = doc.getElementById('shell-more-sheet');
        if (!sheet) return;
        sheet.hidden = !open;
        doc.querySelectorAll<HTMLElement>('[data-shell-more]').forEach((button) => button.setAttribute('aria-expanded', String(open)));
        if (open) sheet.querySelector<HTMLElement>('[data-shell-section], a')?.focus();
    }

    function renderNavState(): void {
        doc.querySelectorAll<HTMLElement>('[data-shell-section]').forEach((button) => {
            const active = button.dataset.shellSection === currentSection;
            button.classList.toggle('active', active);
            if (active) button.setAttribute('aria-current', 'page');
            else button.removeAttribute('aria-current');
        });
        const inMore = !isMobilePrimarySection(currentSection);
        doc.querySelectorAll<HTMLElement>('[data-shell-more]').forEach((button) => button.classList.toggle('active', inMore));
    }

    function showSection(section: ShellSection, focus?: string, query?: string): void {
        if (!isShellSection(section)) return;
        let target = isSectionFocus(section, focus) ? focus : undefined;
        const payload = target === 'search' ? query?.trim().slice(0, 160)
            : target === 'work' && isUuid(query) ? query : undefined;
        if ((target === 'search' || target === 'work') && !payload) target = undefined;
        const module = sectionModule(section);
        currentSection = section;
        rememberSection(section);
        setMoreSheetOpen(false);
        const home = doc.getElementById('shell-home');
        if (home) home.hidden = module !== null;
        doc.querySelectorAll('#shell-frames iframe').forEach(f => f.classList.remove('active'));
        if (module) {
            lastModuleSection[module] = section;
            loadTab(module, section, target, payload);
            frameFor(module)?.classList.add('active');
        }
        syncModuleLoader(false);
        renderNavState();
        deps.onSectionShown?.(section);
    }

    /** Відкрити модуль на розділі, де користувач був востаннє. */
    function switchTab(name: ShellTabName): void {
        if (!isShellTabName(name)) return;
        showSection(lastModuleSection[name]);
    }

    return {
        bind: bindShellControls,
        start,
        switchTab,
        showSection,
        getSection: () => currentSection,
    };
}
