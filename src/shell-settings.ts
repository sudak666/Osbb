// Налаштування в самому shell: тема й ширина бічного меню. Ключ теми той самий, що в
// журналі: зміна в одному місці доходить до iframe через подію `storage`, і навпаки.
// Перемикачі «Вхід за PIN» і «Автоблокування» прибрано разом із PIN (грудень 2026).

export const THEME_KEY = 'selected_theme';
const SIDEBAR_KEY = 'osbb_sidebar_collapsed';

export type ShellTheme = 'theme-light' | 'theme-dark';

export interface ShellSettingsDeps {
    document: Document;
    window: Window;
}

export interface ShellSettings {
    bind(): void;
    sync(): void;
    applyTheme(value: string | null): ShellTheme;
    setPopoverOpen(open: boolean): void;
}

export const normalizeShellTheme = (value: unknown): ShellTheme => value === 'theme-dark' ? 'theme-dark' : 'theme-light';

export function createShellSettings(deps: ShellSettingsDeps): ShellSettings {
    const doc = deps.document;
    const win = deps.window;

    const read = (key: string): string | null => { try { return win.localStorage?.getItem(key) ?? null; } catch { return null; } };
    const write = (key: string, value: string): void => { try { win.localStorage?.setItem(key, value); } catch { /* best-effort */ } };

    function applyTheme(value: string | null): ShellTheme {
        const theme = normalizeShellTheme(value);
        doc.body.classList.remove('theme-light', 'theme-dark');
        doc.body.classList.add(theme);
        doc.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute('content', theme === 'theme-dark' ? '#121214' : '#f4f7fb');
        return theme;
    }

    /** Привести перемикачі теми (бічна панель і лист «Ще») до того, що в localStorage. */
    function sync(): void {
        const dark = normalizeShellTheme(read(THEME_KEY)) === 'theme-dark';
        doc.querySelectorAll<HTMLInputElement>('[data-shell-theme]').forEach((input) => { input.checked = dark; });
    }

    function popover(): HTMLElement | null {
        return doc.getElementById('shell-settings');
    }

    function isPopoverOpen(): boolean {
        const el = popover();
        return Boolean(el && !el.hidden);
    }

    function setPopoverOpen(open: boolean): void {
        const el = popover();
        if (!el) return;
        el.hidden = !open;
        doc.querySelectorAll<HTMLElement>('[data-shell-settings]').forEach((button) => {
            button.setAttribute('aria-expanded', String(open));
            button.classList.toggle('active', open);
        });
        if (open) el.querySelector<HTMLInputElement>('input')?.focus();
    }

    function bindSidebar(): void {
        const main = doc.getElementById('shell-main');
        const button = doc.querySelector<HTMLButtonElement>('[data-shell-nav-toggle]');
        if (!main || !button) return;

        const applySidebar = (collapsed: boolean): void => {
            const action = collapsed ? 'Розгорнути бічне меню' : 'Згорнути бічне меню';
            main.classList.toggle('is-sidebar-collapsed', collapsed);
            button.setAttribute('aria-expanded', String(!collapsed));
            button.setAttribute('aria-label', action);
            button.dataset.tip = action;
        };

        doc.querySelectorAll<HTMLElement>('#shell-nav .shell-nav-item').forEach((item) => {
            const label = item.querySelector('.shell-nav-label')?.textContent?.trim();
            if (!label) return;
            item.dataset.tip = label;
            if (!item.hasAttribute('aria-label')) item.setAttribute('aria-label', label);
        });
        button.addEventListener('click', () => {
            const collapsed = !main.classList.contains('is-sidebar-collapsed');
            applySidebar(collapsed);
            write(SIDEBAR_KEY, collapsed ? '1' : '0');
        });
        win.addEventListener('storage', (event) => {
            if (event.key === SIDEBAR_KEY || event.key === null) applySidebar(read(SIDEBAR_KEY) === '1');
        });
        applySidebar(read(SIDEBAR_KEY) === '1');
    }

    function bind(): void {
        bindSidebar();
        doc.querySelectorAll<HTMLInputElement>('[data-shell-theme]').forEach((input) => {
            input.addEventListener('change', () => {
                const theme = applyTheme(input.checked ? 'theme-dark' : 'theme-light');
                write(THEME_KEY, theme);
                sync();
            });
        });
        doc.querySelectorAll<HTMLElement>('[data-shell-settings]').forEach((button) => {
            button.addEventListener('click', () => setPopoverOpen(!isPopoverOpen()));
        });
        doc.addEventListener('keydown', (event) => {
            if ((event as KeyboardEvent).key !== 'Escape' || !isPopoverOpen()) return;
            setPopoverOpen(false);
            doc.querySelector<HTMLElement>('[data-shell-settings]')?.focus();
        });
        doc.addEventListener('pointerdown', (event) => {
            if (!isPopoverOpen()) return;
            const target = event.target as Element | null;
            if (target?.closest('#shell-settings, [data-shell-settings]')) return;
            setPopoverOpen(false);
        });
        // Клік усередині модуля (iframe) не доходить до pointerdown shell — натомість
        // вікно shell втрачає фокус на користь iframe. Тоді теж закриваємо панель.
        win.addEventListener('blur', () => {
            if (!isPopoverOpen()) return;
            win.setTimeout(() => {
                if (doc.activeElement?.tagName === 'IFRAME') setPopoverOpen(false);
            }, 0);
        });
        // Зміни з журналу (його шапка) чи з іншої вкладки.
        win.addEventListener('storage', (event: StorageEvent) => {
            if (event.key === THEME_KEY) applyTheme(event.newValue);
            if (event.key === THEME_KEY || event.key === null) sync();
        });
        sync();
    }

    return { bind, sync, applyTheme, setPopoverOpen };
}
