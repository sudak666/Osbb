import { attendanceCellError, attendanceCellState, attendanceDayState, calculateAttendanceTotals, formatAttendanceDuration, normalizeAttendanceMonth } from './osbb-attendance.ts';
import type { AttendanceCell, AttendanceMonth } from './osbb-attendance.ts';
import type { CalendarMonth, DbResult, KeyValueStorage, ReadOfflineFn, SyncStatusType, WarnFn, WriteOfflineFn } from './controller-types.ts';

export interface OsbbAttendanceControllerOptions {
    document: Document;
    storage: KeyValueStorage;
    isPreview: boolean;
    getMonth(): CalendarMonth & { days: number };
    getSession(): { role: string } | null;
    isWorker(): boolean;
    roles: readonly string[];
    roleNames: Record<string, string>;
    readOffline: ReadOfflineFn;
    writeOffline: WriteOfflineFn;
    loadCloud(monthKey: string): PromiseLike<DbResult<{ data?: unknown }>>;
    saveCloud(args: { p_month_key: string; p_day: number; p_role: string; p_check_in: string; p_break_start: string; p_break_end: string; p_check_out: string }): Promise<unknown>;
    showToast(message: string): void;
    render(): void;
    warn?: WarnFn;
}

export function createOsbbAttendanceController(options: OsbbAttendanceControllerOptions) {
    const { document, storage, isPreview, getMonth, getSession, isWorker,
        roles, roleNames, readOffline, writeOffline, loadCloud, saveCloud, showToast, render, warn = console.error } = options;
    let data: AttendanceMonth = {};
    let loadRevision = 0;
    const key = () => { const { year, month } = getMonth(); return `${year}-${String(month + 1).padStart(2, '0')}`; };
    const offlineKey = () => { const { year, month } = getMonth(); return `att_${year}_${month}`; };
    function saveOffline() { writeOffline(storage, offlineKey(), data); }
    function loadOffline() { return normalizeAttendanceMonth(readOffline(storage, offlineKey())); }
    function setStatus(type: SyncStatusType, text: string) {
        const element = document.getElementById('att-sync-status'); if (!element) return;
        const classes: Record<string, string> = { loading:'is-loading', ok:'is-ok', error:'is-error' };
        element.className = `journal-status-chip ${classes[type] || classes.ok}`; element.innerHTML = text;
    }
    async function init() {
        const monthKey = key();
        const revision = ++loadRevision;
        const isCurrent = () => revision === loadRevision && monthKey === key();
        setStatus('loading', '<span class="status-label"><span class="material-symbols-rounded journal-inline-icon is-spinning" aria-hidden="true">progress_activity</span> Завантаження…</span>');
        const offline = loadOffline(); if (offline) { data = offline; render(); }
        if (isPreview) { data = offline || {}; setStatus('ok', '<span class="status-label"><span class="material-symbols-rounded journal-inline-icon" aria-hidden="true">preview</span>Превью</span>'); render(); return; }
        try {
            const { data: row, error } = await loadCloud(monthKey);
            if (!isCurrent()) return;
            if (error && error.code !== 'PGRST116') throw error;
            data = row?.data && typeof row.data === 'object' && !Array.isArray(row.data) ? normalizeAttendanceMonth(row.data) : offline || {};
            saveOffline(); setStatus('ok', '<span class="status-label"><span class="material-symbols-rounded journal-inline-icon" aria-hidden="true">check_circle</span>Синхронізовано</span>');
        } catch (error) {
            if (!isCurrent()) return;
            warn('attendance load error:', error); data = offline || {};
            setStatus('error', offline ? '<span class="status-label"><span class="material-symbols-rounded journal-inline-icon" aria-hidden="true">wifi_off</span>Офлайн</span>' : '<span class="status-label"><span class="material-symbols-rounded journal-inline-icon" aria-hidden="true">error</span>Немає даних</span>');
        }
        render();
    }
    function getCell(day: string | number, role: string): AttendanceCell { return data[day]?.[role] || { checkIn:'', breakStart:'', breakEnd:'', checkOut:'' }; }
    function visibleRoles(): readonly string[] { const session = getSession(); return isWorker() && session ? [session.role] : roles; }
    function dayState(day: string | number, visible = visibleRoles()) { return attendanceDayState(visible.map(role => getCell(day, role))); }
    function updateDayVisuals(day: string | number) {
        const state = dayState(day);
        document.querySelectorAll(`[data-att-day-card="${day}"]`).forEach(card => { card.classList.remove('is-empty-day','is-partial-day','is-filled-day'); card.classList.add(state); });
        visibleRoles().forEach(role => {
            const state = attendanceCellState(getCell(day, role));
            document.querySelectorAll(`[data-att-cell="${day}-${role}"]`).forEach(cell => { cell.classList.remove('is-empty-cell','is-partial-cell','is-complete-cell'); cell.classList.add(state); });
        });
    }
    async function saveDay(day: string | number, role: string, cell: AttendanceCell) {
        const next = normalizeAttendanceMonth({ [day]:{ [role]:cell } })[day]?.[role] || { checkIn:'', breakStart:'', breakEnd:'', checkOut:'' };
        const error = attendanceCellError(next);
        if (error && !error.includes('обидва поля обіду')) { showToast(error); render(); return false; }
        data[day] = data[day] || {}; data[day]![role] = next; saveOffline(); renderStats(); updateDayVisuals(day);
        if (isPreview) return;
        try {
            const ok = await saveCloud({ p_month_key:key(), p_day:Number(day), p_role:role, p_check_in:next.checkIn || '', p_break_start:next.breakStart || '', p_break_end:next.breakEnd || '', p_check_out:next.checkOut || '' });
            if (!ok) throw new Error('Сервер відхилив запис');
            setStatus('ok', '<span class="status-label"><span class="material-symbols-rounded journal-inline-icon" aria-hidden="true">check_circle</span>Збережено</span>');
        } catch (error) { warn('attendance save error:', error); setStatus('error', '<span class="status-label"><span class="material-symbols-rounded journal-inline-icon" aria-hidden="true">error</span>Помилка</span>'); showToast('Не вдалося зберегти. Спробуйте ще раз.'); }
    }
    function renderStats() {
        const grid = document.getElementById('att-stats-grid'); if (!grid) return;
        const visible = visibleRoles(); const { year, month, days } = getMonth(); void year; void month;
        const totals = calculateAttendanceTotals(data, visible, days);
        grid.innerHTML = visible.map(role => `<article class="att-stat-card role-${role}"><span class="att-stat-role">${roleNames[role]}</span><strong class="att-stat-value">${totals[role].days}</strong><span class="att-stat-label">днів завершено</span><small>${formatAttendanceDuration(totals[role].hours)} загалом</small></article>`).join('');
    }
    return { cellState: attendanceCellState, dayState, getCell, getData: () => data, init, renderStats, saveDay, setStatus, updateDayVisuals, visibleRoles };
}
