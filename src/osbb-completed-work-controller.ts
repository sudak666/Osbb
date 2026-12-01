import { completedWorkEntriesFromResponse, validateCompletedWorkDraft } from './osbb-completed-work.ts';
import type { CompletedWorkDraft, CompletedWorkEntry } from './osbb-completed-work.ts';

type ValidDraft = Exclude<ReturnType<typeof validateCompletedWorkDraft>, { error: string }>['value'];
type LoadStatus = 'loading' | 'ok' | 'error';

export interface OsbbCompletedWorkControllerOptions {
    setStatus(state: LoadStatus): void;
    getScope(): string;
    loadRows(scope: string): PromiseLike<{ data: unknown; error: unknown }>;
    render(entries: CompletedWorkEntry[]): void;
    showToast(message: string): void;
    warn?: (...args: unknown[]) => void;
    getPin(): string | null | undefined;
    requestReauth(): Promise<boolean>;
    clearPin(): void;
    getSession(): { id: string };
    saveRow(args: { p_id: string | null; p_work_date: string; p_worker_role: string; p_description: string; p_note: string; p_staff_id: string; attempt: string | null | undefined }): Promise<unknown>;
    deleteRow(args: { p_id: string; p_staff_id: string; attempt: string | null | undefined }): Promise<unknown>;
}

export function createOsbbCompletedWorkController(options: OsbbCompletedWorkControllerOptions) {
    let entries: CompletedWorkEntry[] = [];
    let scope = '';
    let revision = 0;
    let status: LoadStatus = 'loading';
    let pending: { scope: string; promise: Promise<CompletedWorkEntry[]> } | null = null;
    const getStatus = () => scope === options.getScope() ? status : 'idle';
    const getEntries = () => getStatus() === 'ok' ? entries : [];
    function publish(nextStatus: LoadStatus) {
        status = nextStatus;
        options.setStatus(status);
        options.render(getEntries());
    }
    function load(force = false) {
        const requested = options.getScope();
        if (!force && pending?.scope === requested) return pending.promise;
        const request = ++revision;
        scope = requested;
        publish('loading');
        const promise = loadScope(requested, request).finally(() => {
            if (pending?.promise === promise) pending = null;
        });
        pending = { scope: requested, promise };
        return promise;
    }
    async function loadScope(requested: string, request: number) {
        const isCurrent = () => request === revision && requested === options.getScope();
        try {
            const response = await options.loadRows(requested);
            if (!isCurrent()) return [];
            if (response.error) throw response.error;
            entries = completedWorkEntriesFromResponse(response.data);
            publish('ok');
            return entries;
        } catch (error) {
            if (!isCurrent()) return [];
            options.warn?.('completed work load error:', error);
            publish('error');
            options.showToast('Не вдалося завантажити журнал робіт');
            return [];
        }
    }
    async function save(draft: CompletedWorkDraft) {
        const checked = validateCompletedWorkDraft(draft) as { error?: string; value: ValidDraft };
        if (checked.error) { options.showToast(checked.error); return false; }
        if (!options.getPin() && !await options.requestReauth()) return false;
        const session = options.getSession();
        let id: unknown = null;
        try { id = await options.saveRow({ p_id:checked.value.id, p_work_date:checked.value.workDate, p_worker_role:checked.value.workerRole,
            p_description:checked.value.description, p_note:checked.value.note, p_staff_id:session.id, attempt:options.getPin() }); }
        catch (error) { options.warn?.('completed work save error:',error); }
        if (!id) { options.clearPin(); options.showToast('Не вдалося зберегти запис'); return false; }
        await load(true); return true;
    }
    async function remove(id: string) {
        if (!options.getPin() && !await options.requestReauth()) return false;
        const session = options.getSession();
        let ok: unknown = false;
        try { ok = await options.deleteRow({ p_id:id, p_staff_id:session.id, attempt:options.getPin() }); }
        catch (error) { options.warn?.('completed work delete error:',error); }
        if (!ok) { options.clearPin(); options.showToast('Не вдалося видалити запис'); return false; }
        await load(true); return true;
    }
    return { getEntries, getStatus, load, remove, save };
}
