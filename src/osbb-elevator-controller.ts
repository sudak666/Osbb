import { zeroBasedMonthKey } from './osbb-calendar.ts';
import { createElevatorEntry, elevatorEntriesFromResponse, parseElevatorVisitDate, removeElevatorEntry } from './osbb-elevator.ts';
import type { ElevatorEntry } from './osbb-elevator.ts';
import type { CalendarMonth, DbResult, KeyValueStorage, ReadOfflineFn, SyncStatusType, WarnFn, WriteOfflineFn } from './controller-types.ts';

export interface OsbbElevatorControllerOptions {
    document: Document;
    storage: KeyValueStorage;
    isPreview: boolean;
    getMonth(): CalendarMonth;
    getAuthor(): string;
    readOffline: ReadOfflineFn;
    writeOffline: WriteOfflineFn;
    fetchMonth(monthKey: string): PromiseLike<DbResult<{ data?: unknown; updated_at: string }>>;
    writeMonth(row: { month_key: string; data: ElevatorEntry[] }, previous: string | null): PromiseLike<{ error: unknown; conflict?: boolean }>;
    render(): void;
    showToast(message: string): void;
    now?: () => Date;
    warn?: WarnFn;
    onEntriesChanged?: (entries: ElevatorEntry[]) => void;
}

export function createOsbbElevatorController(options: OsbbElevatorControllerOptions) {
    const { document, storage, isPreview, getMonth, getAuthor, readOffline, writeOffline,
        fetchMonth, writeMonth, render, showToast, now = () => new Date(), warn = console.error } = options;
    let entries: ElevatorEntry[] = [];
    let visibleKey = '';
    let loadRevision = 0;
    let saving = false;
    let draft: { key: string; entry: ElevatorEntry } | null = null;
    function monthKey({ year, month } = getMonth()) { return zeroBasedMonthKey(year, month); }
    const offlineKey = (key: string) => `elevator_${key.replace('-', '_')}`;
    function publish(key: string, value: ElevatorEntry[]) {
        if (key !== monthKey()) return;
        visibleKey = key;
        entries = value;
        options.onEntriesChanged?.(entries);
        render();
    }
    function setStatus(type: SyncStatusType, text: string) {
        const element = document.getElementById('elevator-sync-status'); if (!element) return;
        const classes: Record<string, string> = { loading:'is-loading', ok:'is-ok', error:'is-error' };
        const icons = new Set(['progress_activity','preview','check_circle','error']);
        const icon = icons.has(text) ? text : type === 'loading' ? 'progress_activity' : type === 'error' ? 'error' : 'check_circle';
        const spinning = type === 'loading' ? ' is-spinning' : '';
        element.className = `journal-status-chip ${classes[type] || classes.ok}`;
        element.innerHTML = `<span class="material-symbols-rounded journal-inline-icon${spinning}" aria-hidden="true">${icon}</span>`;
    }
    function loadOffline(key: string) { return elevatorEntriesFromResponse(readOffline(storage, offlineKey(key))); }
    async function loadMonth(key: string) {
        if (isPreview) return { entries: loadOffline(key), previous: null };
        const response = await fetchMonth(key);
        if (response.error) throw response.error;
        return { entries: elevatorEntriesFromResponse(response.data?.data), previous: response.data?.updated_at ?? null };
    }
    async function init() {
        const key = monthKey();
        const revision = ++loadRevision;
        setStatus('loading', 'progress_activity');
        if (visibleKey !== key) publish(key, loadOffline(key));
        try {
            const { entries: result } = await loadMonth(key);
            if (revision !== loadRevision || key !== monthKey()) return;
            writeOffline(storage, offlineKey(key), result);
            setStatus('ok', isPreview ? 'preview' : 'check_circle');
            publish(key, result);
        } catch (error) {
            warn('elevator load error:', error);
            if (revision !== loadRevision || key !== monthKey()) return;
            setStatus('error', 'error');
            publish(key, loadOffline(key));
        }
    }

    async function changeMonth(key: string, change: (current: ElevatorEntry[]) => ElevatorEntry[]) {
        if (saving) return false;
        saving = true;
        setStatus('loading', 'progress_activity');
        try {
            for (let attempt = 0; attempt < 3; attempt += 1) {
                const { entries: current, previous } = await loadMonth(key);
                const next = change(current);
                if (!isPreview && next !== current) {
                    const { error, conflict } = await writeMonth({ month_key: key, data: next }, previous);
                    if (conflict) continue;
                    if (error) throw error;
                }
                writeOffline(storage, offlineKey(key), next);
                if (key === monthKey()) {
                    loadRevision += 1;
                    publish(key, next);
                }
                setStatus('ok', isPreview ? 'preview' : 'check_circle');
                return true;
            }
            throw new Error('Elevator month changed during save');
        } catch (error) {
            warn('elevator save error:', error);
            setStatus('error', 'error');
            showToast('Не вдалося зберегти зміни в журналі ліфтера. Спробуйте ще раз.');
            return false;
        } finally { saving = false; }
    }

    async function add(rawDate: unknown, text: unknown) {
        if (saving) return null;
        const today = now();
        const date = parseElevatorVisitDate(rawDate, today);
        if (!date) { showToast('Оберіть дату візиту не пізніше сьогодні.'); return null; }
        const entry = createElevatorEntry(date.getDate(), text, getAuthor(), { now: today });
        if (!entry) { showToast('Опишіть, що зробив ліфтер.'); return null; }
        const key = monthKey({ year: date.getFullYear(), month: date.getMonth() });
        const draftKey = JSON.stringify([key, entry.day, entry.text, entry.createdBy]);
        if (draft?.key !== draftKey) draft = { key: draftKey, entry };
        const savedEntry = draft.entry;
        const saved = await changeMonth(key, current =>
            current.some(item => item.id === savedEntry.id) ? current : [...current, savedEntry]);
        if (!saved) return null;
        draft = null;
        showToast(`Запис додано за ${date.toLocaleDateString('uk-UA')}.`);
        return date;
    }
    async function remove(id: unknown) {
        const key = monthKey();
        if (visibleKey !== key || !entries.some(entry => entry.id === id)) return false;
        return changeMonth(key, current => {
            const next = removeElevatorEntry(current, id);
            return next.length === current.length ? current : next;
        });
    }
    return { add, init, remove };
}
