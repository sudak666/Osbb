// Видалення на складі без PIN (грудень 2026, рішення власника). Товар, видача й прихід
// уже мають власне вікно «Видалити …?» — після нього дію виконуємо одразу. Для фото
// товару окремого підтвердження не було, тож воно показує спільне вікно `delConfirmModal`.
// Сервер з 051_disable_pins не перевіряє attempt — передаємо службове PIN_FREE_ATTEMPT.
import { PIN_FREE_ATTEMPT } from './pin-free.ts';

export type DeleteFailureReason = 'bad_pin' | 'negative_stock' | 'not_found' | 'network';
export type DeleteResult = { ok: true } | { ok: false; reason?: DeleteFailureReason | string };
export type DeleteAction = (attempt: string) => Promise<DeleteResult | undefined | void>;

export interface SkladDeleteConfirmControllerDeps {
    document: Document;
    openModal: (id: string) => void;
    closeModal: (id: string) => void;
    toast: (message: string, type?: string) => void;
    warn?: (message: string, error: unknown) => void;
}

export interface SkladDeleteConfirmController {
    /** Виконати вже підтверджене видалення. */
    run(action: DeleteAction): Promise<boolean>;
    /** Спершу спитати «Видалити …?», потім виконати. */
    confirm(title: string, action: DeleteAction, details?: string): void;
    accept(): Promise<void>;
    cancel(event?: Event): void;
}

const FAILURE_MESSAGES: Record<DeleteFailureReason, string> = {
    bad_pin: 'Не вдалося видалити, спробуйте ще',
    negative_stock: 'Видалення призведе до від’ємного залишку',
    not_found: 'Запис не знайдено',
    network: 'Помилка мережі, спробуйте ще',
};

export function createSkladDeleteConfirmController(deps: SkladDeleteConfirmControllerDeps): SkladDeleteConfirmController {
    const doc = deps.document;
    const warn = deps.warn ?? console.warn.bind(console);
    let pending: DeleteAction | null = null;
    let busy = false;

    async function run(action: DeleteAction): Promise<boolean> {
        if (busy) return false;
        busy = true;
        let result: DeleteResult | undefined | void;
        try { result = await action(PIN_FREE_ATTEMPT); }
        catch (caught) {
            warn('delete action failed', caught);
            result = { ok: false, reason: 'network' };
        } finally { busy = false; }
        if (!result || result.ok) return true;
        const reason = (result.reason ?? 'network') as DeleteFailureReason;
        deps.toast(FAILURE_MESSAGES[reason] ?? FAILURE_MESSAGES.network, 'error');
        return false;
    }

    function confirm(title: string, action: DeleteAction, details = ''): void {
        pending = action;
        const titleElement = doc.getElementById('delConfirmTitle');
        if (titleElement) titleElement.textContent = title;
        const detailsElement = doc.getElementById('delConfirmCopy');
        if (detailsElement) {
            detailsElement.textContent = details;
            detailsElement.hidden = !details;
        }
        deps.openModal('delConfirmModal');
    }

    async function accept(): Promise<void> {
        const action = pending;
        if (!action || busy) return;
        pending = null;
        deps.closeModal('delConfirmModal');
        await run(action);
    }

    function cancel(event?: Event): void {
        const modal = doc.getElementById('delConfirmModal');
        if (event && event.target !== modal) return;
        pending = null;
        deps.closeModal('delConfirmModal');
    }

    return { run, confirm, accept, cancel };
}
