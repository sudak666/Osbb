import { garbageMonthBinsTotal, garbageMonthKey, garbageMonthKeyCandidates, garbageYearRowsFromResponse, migrateGarbageData, normalizeGarbageMonth } from './osbb-garbage.ts';
import type { GarbageMonthData, GarbageRow } from './osbb-garbage.ts';
import type { CalendarMonth, DbResult, KeyValueStorage, ReadOfflineFn, RemoveOfflineFn, SyncStatusType, WarnFn, WriteOfflineFn } from './controller-types.ts';

type GarbageTypeKey = 'plastic' | 'glass' | 'bins';

export interface OsbbGarbageControllerOptions {
    document: Document;
    storage: KeyValueStorage;
    isPreview: boolean;
    getMonth(): CalendarMonth;
    getCurrentTab(): string;
    readOffline: ReadOfflineFn;
    writeOffline: WriteOfflineFn;
    removeOffline: RemoveOfflineFn;
    fetchMonth(monthKey: string): PromiseLike<DbResult<{ data?: unknown }>>;
    upsertMonth(row: { month_key: string; data: GarbageMonthData }): PromiseLike<{ error: unknown }>;
    saveDay(args: { p_month_key: string; p_day: string; p_row: GarbageRow | null }, options: { keepalive: boolean }): PromiseLike<{ error: unknown }>;
    fetchYear(): PromiseLike<{ data: unknown; error: unknown }>;
    resetMonth(args: { table_name: 'garbage'; p_month_key: string; attempt: string }): Promise<unknown>;
    requestResetPin(callback: (pin: string) => void | Promise<void>): void;
    render(): void;
    now?: () => Date;
    setTimer?: (callback: () => void, ms: number) => unknown;
    clearTimer?: (handle: any) => void;
    warn?: WarnFn;
}

export function createOsbbGarbageController(options: OsbbGarbageControllerOptions) {
    const { document, storage, isPreview, getMonth, getCurrentTab, readOffline, writeOffline, removeOffline,
        fetchMonth, upsertMonth, saveDay, fetchYear, resetMonth, requestResetPin, render, now = () => new Date(), setTimer = setTimeout as (callback: () => void, ms: number) => unknown,
        clearTimer = clearTimeout as (handle: any) => void, warn = console.error } = options;
    let data: GarbageMonthData = {}, loaded = false, saveTimer: unknown = null, saving: Promise<void> | null = null;
    let loadRevision = 0;
    const monthKey = (year = getMonth().year, month = getMonth().month) => garbageMonthKey(year, month);
    const offlineKey = (year = getMonth().year, month = getMonth().month) => `garbage_${year}_${month}`;
    const migrate = (value: unknown) => migrateGarbageData(normalizeGarbageMonth(value));
    function setStatus(type: SyncStatusType, text: string) {
        const element = document.getElementById('g-sync-status'); if (!element) return;
        const classes: Record<string, string> = { loading:'is-loading', ok:'is-ok', error:'is-error' };
        element.className = `journal-status-chip ${classes[type] || classes.ok}`; element.innerHTML = text;
    }
    function saveOffline() { writeOffline(storage, offlineKey(), data); }
    function loadOffline() { return readOffline(storage, offlineKey()); }
    // Дні, змінені локально й ще не підтверджені сервером. Живуть у storage,
    // тож правки, зроблені офлайн або перед закриттям вкладки, не губляться:
    // при наступному init вони накладаються поверх хмарної версії й дозберігаються.
    const dirtyKey = (year = getMonth().year, month = getMonth().month) => `garbage_dirty_${year}_${month}`;
    function loadDirty() {
        const value = readOffline(storage, dirtyKey());
        return new Set(Array.isArray(value) ? value.filter(day => /^(0?[1-9]|[12]\d|3[01])$/.test(String(day))).map(String) : []);
    }
    function saveDirty(days: Set<string>) {
        if (days.size) writeOffline(storage, dirtyKey(), [...days]); else removeOffline(storage, dirtyKey());
    }
    function markDirty(day: string | number) { const days = loadDirty(); days.add(String(day)); saveDirty(days); }
    async function findMonth(year = getMonth().year, month = getMonth().month) {
        for (const key of garbageMonthKeyCandidates(year, month)) {
            const response = await fetchMonth(key);
            if (!response.error && response.data) return { data:response.data, monthKey:key };
            if (response.error && response.error.code !== 'PGRST116') throw response.error;
        }
        return { data:null, monthKey:monthKey(year, month) };
    }
    // Повний перезапис місяця — лише для одноразової міграції старого формату.
    async function saveWholeMonth() {
        if (isPreview) return;
        const { error } = await upsertMonth({ month_key:monthKey(), data }); if (error) throw error;
    }
    const hasContent = (row: GarbageRow | undefined) => Boolean(row && (row.time || row.worker || Object.keys(row.types || {}).length || row.count || row.note));
    async function syncDay(day: string, keepalive: boolean, year: number, month: number) {
        const cacheKey = offlineKey(year, month);
        const pendingKey = dirtyKey(year, month);
        const snapshot = readOffline(storage, cacheKey) as GarbageMonthData | null;
        const row = hasContent(snapshot?.[day]) ? snapshot![day] : null;
        const revision = JSON.stringify(row);
        const { error } = await saveDay({ p_month_key:monthKey(year, month), p_day:day, p_row:row }, { keepalive });
        if (error) throw error;
        const latest = readOffline(storage, cacheKey) as GarbageMonthData | null;
        if (JSON.stringify(hasContent(latest?.[day]) ? latest![day] : null) !== revision) return;
        const pending = readOffline(storage, pendingKey);
        const remaining = new Set<string>(Array.isArray(pending) ? pending.map(String) : []);
        remaining.delete(day);
        if (remaining.size) writeOffline(storage, pendingKey, [...remaining]);
        else removeOffline(storage, pendingKey);
    }
    async function syncDirtyDays({ keepalive = false } = {}) {
        const { year, month } = getMonth();
        const days = [...loadDirty()];
        if (keepalive) { await Promise.all(days.map(day => syncDay(day, true, year, month))); return; }
        for (const day of days) await syncDay(day, false, year, month);
    }
    async function saveCloud(options: { keepalive?: boolean } = {}) {
        if (isPreview) { setStatus('ok', '<span class="status-label">Превʼю</span>'); return; }
        if (saving) { await saving.catch(() => {}); if (!loadDirty().size) return; }
        saving = syncDirtyDays(options);
        try { await saving; if (loadDirty().size) setStatus('loading', '<span class="status-label">Є незбережені зміни</span>'); else setStatus('ok', '<span class="status-label">Збережено</span>'); }
        catch (error) {
            warn('garbage save error:', error);
            setStatus('error', `<span class="status-label">${globalThis.navigator?.onLine === false ? 'Офлайн — збережеться пізніше' : 'Помилка'}</span>`);
        } finally { saving = null; }
    }
    function scheduleSave(day: string | number) {
        markDirty(day);
        setStatus('loading', '<span class="status-label">Зберігаю…</span>'); saveOffline(); clearTimer(saveTimer); saveTimer = setTimer(() => { saveTimer = null; saveCloud(); }, 1200);
    }
    // Викликається при згортанні/закритті сторінки й поверненні мережі.
    function flush({ keepalive = true } = {}) {
        if (saveTimer !== null) { clearTimer(saveTimer); saveTimer = null; }
        if (isPreview || !loadDirty().size) return Promise.resolve();
        return saveCloud({ keepalive });
    }
    function applyDirtyDays(base: GarbageMonthData | null | undefined, offline: GarbageMonthData | null | undefined) {
        const merged: GarbageMonthData = { ...(base || {}) };
        for (const day of loadDirty()) {
            if (offline && offline[day]) merged[day] = offline[day]; else delete merged[day];
        }
        return merged;
    }
    async function init() {
        const { year, month } = getMonth();
        const revision = ++loadRevision;
        const isCurrent = () => revision === loadRevision && monthKey() === monthKey(year, month);
        setStatus('loading', '<span class="status-label">Завантаження…</span>');
        const offlineMigration = migrate(loadOffline()); const offline = offlineMigration.data;
        if (offline) { data = offline; render(); }
        if (isPreview) { data = offline || {}; loaded = true; setStatus('ok', '<span class="status-label">Превʼю</span>'); render(); return; }
        try {
            const response = await findMonth(year, month);
            if (!isCurrent()) return;
            const cloudMigration = migrate(response.data?.data);
            data = applyDirtyDays(cloudMigration.data || (response.data ? {} : offline) || {}, offline); saveOffline();
            if (cloudMigration.migrated) await saveWholeMonth();
            if (!isCurrent()) return;
            if (loadDirty().size) await saveCloud();
            else setStatus('ok', '<span class="status-label">Синхронізовано</span>');
        } catch (error) {
            if (!isCurrent()) return;
            warn('garbage load error:', error);
            data = offline || {};
            setStatus('error', `<span class="status-label">${offline ? 'Офлайн' : 'Немає даних'}</span>`);
        }
        if (!isCurrent()) return;
        loaded = true; render();
    }
    function updateRow(day: string, field: string, value: unknown) {
        data[day] ||= { time:'', worker:'', types:{} }; data[day].types ||= {}; data[day][field] = value; scheduleSave(day); render();
    }
    function updateType(day: string, type: GarbageTypeKey, value: string) {
        data[day] ||= { time:'', worker:'', types:{} }; data[day].types ||= {}; const count = Number.parseInt(value, 10) || 0;
        if (count > 0) data[day].types![type] = count; else delete data[day].types![type];
        if (count > 0 && !data[day].time) { const date = now(); data[day].time = `${String(date.getHours()).padStart(2,'0')}:${String(date.getMinutes()).padStart(2,'0')}`; }
        scheduleSave(day); render();
    }
    async function loadYear(year: number) {
        if (isPreview) return;
        // Chart responses must never replace the draft used by autosave. Remember
        // the cache before fetching so even edits saved during the request win.
        const snapshots = Array.from({ length:12 }, (_, month) => ({
            value:JSON.stringify(readOffline(storage, offlineKey(year, month))),
            dirty:readOffline(storage, dirtyKey(year, month)),
        }));
        try {
            const { data:rowsValue, error } = await fetchYear(); if (error) throw error; const rows = garbageYearRowsFromResponse(rowsValue);
            for (let month = 0; month < 12; month++) {
                const key = offlineKey(year, month);
                const current = getMonth();
                const pending = readOffline(storage, dirtyKey(year, month));
                const previousPending = snapshots[month].dirty;
                if (loaded && current.year === year && current.month === month) continue;
                if (Array.isArray(previousPending) && previousPending.length) continue;
                if (Array.isArray(pending) && pending.length) continue;
                if (JSON.stringify(readOffline(storage, key)) !== snapshots[month].value) continue;
                const row = garbageMonthKeyCandidates(year, month).map(key => rows.find(item => item.month_key === key)).find(Boolean);
                if (!row?.data) { removeOffline(storage, key); continue; }
                writeOffline(storage, key, migrate(row.data).data || {});
            }
        } catch (error) { warn('garbage yearly chart load error:', error); }
    }
    async function initDashboard() {
        const offlineMigration = migrate(loadOffline()); const offline = offlineMigration.data;
        if (offline && !loaded) data = offline; if (getCurrentTab() === 'garbage') return;
        if (isPreview) { if (!loaded) data = offline || {}; return; }
        try { const response = await findMonth(); const cloud = migrate(response.data?.data); data = applyDirtyDays(cloud.data || (response.data ? {} : offline) || {}, offline); saveOffline(); if (cloud.migrated) await saveWholeMonth(); if (loadDirty().size) await saveCloud(); }
        catch (error) { warn('garbage dashboard load error:', error); data = offline || {}; }
        await loadYear(getMonth().year);
    }
    function monthlyTotals(year = getMonth().year) {
        const current = getMonth(); return Array.from({ length:12 }, (_, month) => month === current.month ? garbageMonthBinsTotal(data) : garbageMonthBinsTotal(readOffline(storage, offlineKey(year, month))));
    }
    function clearMonth() {
        requestResetPin(async pin => {
            if (!isPreview) {
                let reset = false;
                try { reset = await resetMonth({ table_name:'garbage', p_month_key:monthKey(), attempt:pin }) === true; }
                catch (error) { warn('garbage reset error:', error); }
                if (!reset) { setStatus('error', '<span class="status-label">Не скинуто — спробуйте ще раз</span>'); return; }
            }
            if (saveTimer !== null) { clearTimer(saveTimer); saveTimer = null; }
            data = {}; saveOffline(); saveDirty(new Set());
            setStatus('ok', '<span class="status-label">Скинуто</span>'); render();
        });
    }
    return { clearMonth, findMonth, flush, getData:() => data, init, initDashboard, isLoaded:() => loaded, loadYear, monthlyTotals, resetLoaded:() => { loaded = false; }, saveCloud, setStatus, updateRow, updateType };
}
