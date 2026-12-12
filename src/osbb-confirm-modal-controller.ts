// Вікно підтвердження в журналі (грудень 2026): замість вікна PIN перед видаленням фото
// чи очищенням місяця. PIN прибрано — лишилось лише «Ви впевнені?», щоб не стерти
// дані випадковим дотиком.

export type OsbbConfirmCallback = () => void | Promise<void>;

export interface OsbbConfirmOptions {
    title: string;
    subtitle?: string;
    confirmLabel?: string;
    danger?: boolean;
}

export interface OsbbConfirmModalControllerDeps {
    document: Document;
    requestAnimationFrame?: (callback: FrameRequestCallback) => number;
}

export interface OsbbConfirmModalController {
    show(callback: OsbbConfirmCallback, options: OsbbConfirmOptions): void;
    confirm(): Promise<void>;
    cancel(): void;
    handleKeydown(event: KeyboardEvent): void;
    isOpen(): boolean;
}

const FOCUSABLE_SELECTOR = 'button:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function createOsbbConfirmModalController(deps: OsbbConfirmModalControllerDeps): OsbbConfirmModalController {
    const doc = deps.document;
    const requestFrame = deps.requestAnimationFrame ?? window.requestAnimationFrame.bind(window);
    let callback: OsbbConfirmCallback | null = null;
    let focusReturn: Element | null = null;

    const element = (id: string): HTMLElement | null => doc.getElementById(id);
    const modal = (): HTMLElement | null => element('confirm-modal');
    const setText = (id: string, value: string): void => {
        const target = element(id);
        if (target) target.textContent = value;
    };
    const isOpen = (): boolean => modal()?.style.display === 'flex';

    function hide(): void {
        const overlay = modal();
        if (overlay) overlay.style.display = 'none';
        const opener = focusReturn;
        focusReturn = null;
        if (opener && doc.contains(opener) && 'focus' in opener) (opener as HTMLElement).focus({ preventScroll: true });
    }

    function show(nextCallback: OsbbConfirmCallback, options: OsbbConfirmOptions): void {
        callback = nextCallback;
        const danger = options.danger !== false;
        setText('confirm-modal-title', options.title);
        setText('confirm-modal-sub', options.subtitle || '');
        element('confirm-modal-sub')?.toggleAttribute('hidden', !options.subtitle);
        const icon = element('confirm-modal-icon');
        if (icon) icon.textContent = danger ? 'delete' : 'help';
        icon?.closest('.confirm-modal-icon-wrap')?.classList.toggle('is-danger', danger);
        const ok = element('confirm-modal-ok');
        if (ok) {
            ok.textContent = options.confirmLabel || (danger ? 'Видалити' : 'Так');
            ok.classList.toggle('is-danger', danger);
        }
        focusReturn = doc.activeElement;
        const overlay = modal();
        if (overlay) overlay.style.display = 'flex';
        // Фокус — на «Скасувати»: випадковий Enter не видалить дані.
        requestFrame(() => element('confirm-modal-cancel')?.focus({ preventScroll: true }));
    }

    function cancel(): void {
        callback = null;
        hide();
    }

    async function confirm(): Promise<void> {
        const pending = callback;
        if (!pending) return;
        callback = null;
        hide();
        await pending();
    }

    function handleKeydown(event: KeyboardEvent): void {
        if (!isOpen()) return;
        if (event.key === 'Escape') { event.preventDefault(); cancel(); return; }
        if (event.key !== 'Tab') return;
        const dialog = modal()?.querySelector<HTMLElement>('[role="alertdialog"]');
        if (!dialog) return;
        const focusables = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)];
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && doc.activeElement === first) { event.preventDefault(); last.focus({ preventScroll: true }); }
        else if (!event.shiftKey && doc.activeElement === last) { event.preventDefault(); first.focus({ preventScroll: true }); }
    }

    return { show, confirm, cancel, handleKeydown, isOpen };
}
