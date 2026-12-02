import { escapeHtml, isUuid } from './app-security.ts';
import { calculateAuditSummary, createAuditData, parseAuditQuantity } from './sklad-audit.ts';
import type { AuditData } from './sklad-audit.ts';
import type { SupabaseLike, ToastFn } from './controller-types.ts';

interface AuditItem { id: number | string; quantity: number; name?: string | null; category?: string | null; unit?: string | null }

interface AuditPayload {
  rows: { item_id: number | string; qty_before: number; qty_actual: number }[];
  note: string;
}

type AuditRequest = { key: string; id: string; rejected?: boolean };

interface AuditDraft {
  data: AuditData;
  baseline: Record<string, number>;
  startedAt: string;
  request: AuditRequest | null;
  note: string;
}

const activeDraftKey = 'sklad_audit_active_v2';
const backupPrefix = 'sklad_audit_draft_v2:';
const legacyDraftKey = 'sklad_audit_draft_v1';

function hasDraft(draft: AuditDraft): boolean {
  return Boolean(draft.request || draft.note.trim() || Object.values(draft.data).some(value => value !== null));
}

function parseDraft(value: unknown): AuditDraft | null {
  if (!value || typeof value !== 'object') return null;
  const source = value as Partial<AuditDraft>;
  if (!source.data || !source.baseline || typeof source.startedAt !== 'string' || !Number.isFinite(Date.parse(source.startedAt))) return null;
  const data: AuditData = {};
  const baseline: Record<string, number> = {};
  for (const [id, value] of Object.entries(source.data)) {
    if (!/^\d+$/.test(id) || !Number.isFinite(source.baseline[id])) continue;
    const quantity = parseAuditQuantity(value);
    if (quantity === null) continue;
    data[id] = quantity;
    baseline[id] = source.baseline[id];
  }
  const saved = source.request;
  const request = saved && typeof saved.key === 'string' && typeof saved.id === 'string' && readSubmittedPayload(saved.key)
    ? { key: saved.key, id: saved.id, rejected: saved.rejected === true } : null;
  return { data, baseline, startedAt: source.startedAt, request, note: typeof source.note === 'string' ? source.note : '' };
}

function readSubmittedPayload(key: string): AuditPayload | null {
  try {
    const payload = JSON.parse(key) as AuditPayload | null;
    if (!payload || typeof payload.note !== 'string' || !Array.isArray(payload.rows) || !payload.rows.length) return null;
    return payload.rows.every(row => row && ['string', 'number'].includes(typeof row.item_id)
      && Number.isFinite(row.qty_before) && Number.isFinite(row.qty_actual)) ? payload : null;
  } catch {
    return null;
  }
}

function matchingSubmittedPayload(submitted: AuditPayload | null, current: AuditPayload): AuditPayload | null {
  if (!submitted || submitted.note !== current.note || submitted.rows.length !== current.rows.length) return null;
  const remaining = new Map(current.rows.map(row => [row.item_id, row]));
  for (const row of submitted.rows) {
    const match = remaining.get(row.item_id);
    if (!match || match.qty_before !== row.qty_before || match.qty_actual !== row.qty_actual) return null;
    remaining.delete(row.item_id);
  }
  return remaining.size === 0 ? submitted : null;
}

function isBackupKey(key: string): boolean {
  return key === legacyDraftKey || (key.startsWith(backupPrefix) && isUuid(key.slice(backupPrefix.length)));
}

export interface SkladAuditControllerOptions {
  db: SupabaseLike;
  document: Document;
  getItems(): AuditItem[];
  itemMatchesSearch(item: AuditItem, search: string): boolean;
  updateResultSummary(targetId: string, visible: number, total: number, search?: string, category?: string): void;
  categoryBadges: Record<string, string>;
  categoryIcons: Record<string, string>;
  defaultCategoryIcon: string;
  toast: ToastFn;
  openModal(id: string): void;
  closeModal(id: string): void;
  loadItems(): Promise<unknown>;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  backupStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'length' | 'key'>;
  createRequestId?: () => string;
}

export function createSkladAuditController(options: SkladAuditControllerOptions) {
  const { db, document, getItems, itemMatchesSearch, updateResultSummary, categoryBadges,
    categoryIcons, defaultCategoryIcon, toast, openModal, closeModal, loadItems } = options;
  let auditData: AuditData = {};
  let initialized = false;
  let displayedItems: AuditItem[] = [];
  let waitingForBlur: Element | null = null;
  let busy = false;
  let startedAt = new Date().toISOString();
  let baseline: Record<string, number> = {};
  let request: AuditRequest | null = null;
  const { storage, backupStorage } = options;
  let backupKey: string | null = null;
  const items = () => getItems();
  const noteField = () => document.getElementById('auditNote') as HTMLInputElement | null;
  const awaitingConfirmation = () => Boolean(request && !request.rejected);

  function setPendingUi() {
    const pending = awaitingConfirmation();
    for (const id of ['auditPendingNotice', 'auditConfirmPending']) {
      const notice = document.getElementById(id);
      if (notice) notice.hidden = !pending;
    }
    const note = noteField();
    if (note) note.readOnly = pending;
    for (const field of document.querySelectorAll?.<HTMLInputElement>('[data-audit-input]') ?? []) field.readOnly = pending;
    for (const button of document.querySelectorAll?.<HTMLButtonElement>('[data-audit-clear], [data-sklad-action="audit-fill-current"], [data-sklad-action="audit-fill-zeros"]') ?? []) {
      button.disabled = pending;
    }
    const labels = {
      auditOpenLabel: pending ? 'Перевірити збереження' : 'Завершити',
      auditSaveLabel: pending ? 'Повторити збереження' : 'Зберегти і оновити',
      auditCloseLabel: pending ? 'Закрити' : 'Скасувати',
      auditConfirmTitle: pending ? 'Перевірити збереження акту' : 'Завершити інвентаризацію',
    };
    for (const [id, label] of Object.entries(labels)) {
      const element = document.getElementById(id);
      if (element) element.textContent = label;
    }
    const originalNote = document.getElementById('auditOriginalNote');
    if (originalNote) {
      const submitted = pending && request ? readSubmittedPayload(request.key) : null;
      originalNote.hidden = !submitted || submitted.note === (note?.value.trim() || '');
      originalNote.textContent = submitted?.note ? `Надіслана примітка — ${submitted.note}` : 'Попередній запит надіслано без примітки.';
    }
  }

  function snapshot(): AuditDraft {
    return { data: auditData, baseline, startedAt, request, note: noteField()?.value || '' };
  }

  function readBackup(key: string) {
    if (!isBackupKey(key)) return null;
    try {
      const raw = backupStorage?.getItem(key);
      if (!raw) return null;
      const saved = JSON.parse(raw);
      const draft = parseDraft(key === legacyDraftKey ? saved : saved?.draft);
      return draft && hasDraft(draft) ? { key, raw, draft, closed: key === legacyDraftKey || saved.closed === true } : null;
    } catch {
      return null;
    }
  }

  function applyDraft(draft: AuditDraft) {
    auditData = { ...createAuditData(items()), ...draft.data };
    baseline = draft.baseline;
    startedAt = draft.startedAt;
    request = draft.request;
    const note = noteField();
    if (note) note.value = draft.note;
  }

  function renderBackups() {
    const panel = document.getElementById('auditDraftRecovery');
    const list = document.getElementById('auditDraftRecoveryList');
    if (!panel || !list) return;
    let entries: NonNullable<ReturnType<typeof readBackup>>[] = [];
    if (!hasDraft(snapshot()) && backupStorage) {
      try {
        const keys = Array.from({ length: backupStorage.length }, (_, index) => backupStorage.key(index));
        entries = keys.filter((key): key is string => Boolean(key) && key !== backupKey)
          .map(readBackup).filter(entry => entry !== null)
          .sort((a, b) => b.draft.startedAt.localeCompare(a.draft.startedAt));
      } catch { /* The active draft remains available in the current tab. */ }
    }
    panel.hidden = !entries.length;
    list.innerHTML = entries.map(({ key, draft }) => {
      const when = new Date(draft.startedAt).toLocaleString('uk-UA', { dateStyle: 'short', timeStyle: 'short' });
      const count = Object.keys(draft.data).length;
      const title = [when, `${count} поз.`, draft.note.trim().slice(0, 100)].filter(Boolean).join(' · ');
      return `<button type="button" class="btn btn-outlined btn-sm md-state-layer" data-audit-restore="${escapeHtml(key)}">Відновити · ${escapeHtml(title)}</button>`;
    }).join('');
  }

  function persist(closed = false): boolean {
    try {
      const draft = snapshot();
      const previousKey = backupKey;
      backupKey = hasDraft(draft) && backupStorage ? backupKey ?? backupPrefix + crypto.randomUUID() : null;
      storage?.setItem(activeDraftKey, JSON.stringify({ key: backupKey, draft }));
      if (backupKey) backupStorage?.setItem(backupKey, JSON.stringify({ draft, closed }));
      else if (previousKey) backupStorage?.removeItem(previousKey);
    } catch {
      if (!closed) toast('Не вдалося зберегти чернетку на пристрої. Не закривайте вкладку.', 'error');
      return false;
    }
    if (!closed) renderBackups();
    return true;
  }

  function restoreDraft(key: string) {
    if (busy || hasDraft(snapshot())) return;
    const saved = readBackup(key);
    if (!saved) { renderBackups(); return; }
    applyDraft(saved.draft);
    if (persist() && saved.closed) {
      try {
        if (backupStorage?.getItem(key) === saved.raw) backupStorage.removeItem(key);
      } catch { /* The restored draft is already saved. */ }
    }
    init();
    document.getElementById('auditSearch')?.focus();
  }

  function closeDraft() {
    if (initialized && hasDraft(snapshot())) persist(true);
  }
  function reset() {
    auditData = createAuditData(items()); baseline = {}; request = null; startedAt = new Date().toISOString();
    const note = document.getElementById('auditNote') as HTMLTextAreaElement | null;
    if (note) note.value = '';
    persist(); render();
  }

  function updateStats(current: AuditItem[]) {
    const { counted, surplus, shortage, progress } = calculateAuditSummary(current, auditData);
    const stats = document.getElementById('auditStats');
    if (stats) stats.textContent = `Перераховано: ${counted}/${current.length} · Надлишок: ${surplus} · Нестача: ${shortage}`;
    const fill = document.getElementById('auditProgressFill');
    const progressBar = document.getElementById('auditProgress');
    if (fill) fill.style.width = progress + '%';
    if (progressBar) progressBar.setAttribute('aria-valuenow', String(progress));
  }

  function render() {
    const current = items();
    displayedItems = current;
    const search = (document.getElementById('auditSearch') as HTMLInputElement | null)?.value || '';
    const visible = search ? current.filter(item => itemMatchesSearch(item, search)) : current;
    updateResultSummary('auditResultSummary', visible.length, current.length, search);
    updateStats(current);
    setPendingUi();
    const pending = awaitingConfirmation();
    const list = document.getElementById('auditList');
    if (!list) return;
    if (!visible.length) {
      list.innerHTML = '<div class="empty"><span class="ms ic-16-3">search_off</span> Нічого не знайдено</div>';
      return;
    }
    list.innerHTML = visible.map(item => {
      const actual = auditData[item.id];
      const counted = actual !== null && actual !== undefined;
      const diff = counted ? (actual as number) - item.quantity : null;
      const state = !counted ? 'is-pending' : diff! > 0 ? 'is-surplus' : diff! < 0 ? 'is-shortage' : 'is-match';
      const diffHtml = !counted ? '' : diff! > 0
        ? `<span class="audit-diff good">+${diff}</span>`
        : diff! < 0 ? `<span class="audit-diff bad">−${Math.abs(diff!)}</span>`
          : '<span class="audit-diff good"><span class="ms ic-13-2">check</span> Збігається</span>';
      const category = item.category || '';
      const name = escapeHtml(item.name || '');
      const unit = escapeHtml(item.unit || '');
      return `<div class="audit-item ${state}">
        <div class="audit-item-icon">${categoryIcons[category] || defaultCategoryIcon}</div>
        <div class="audit-item-main"><div class="audit-item-title">${name}</div>
          <div class="audit-item-meta"><span class="badge ${categoryBadges[category] || 'bo'} ic-10">${escapeHtml(category || '—')}</span>
          <span>За даними: <b>${escapeHtml(String(item.quantity ?? 0))} ${unit}</b></span>${diffHtml}</div></div>
        <div class="audit-item-control"><div class="audit-input-row">
          <input type="number" id="audit_${item.id}" name="audit_${item.id}" aria-label="Фактичний залишок: ${name}"
            value="${counted ? actual : ''}" placeholder="?" min="0" step="any" class="audit-qty-input" data-audit-input data-item-id="${item.id}"${pending ? ' readonly' : ''}>
          <span class="audit-unit">${unit}</span></div>
          ${counted ? `<button type="button" class="audit-reset-btn" data-audit-clear data-item-id="${item.id}"${pending ? ' disabled' : ''}><span class="ms ic-12-2">close</span> скинути</button>` : ''}
        </div></div>`;
    }).join('');
  }

  function init() {
    if (!initialized) {
      auditData = createAuditData(items());
      try {
        const saved = JSON.parse(storage?.getItem(activeDraftKey) || 'null');
        const draft = parseDraft(saved?.draft);
        if (draft) {
          applyDraft(draft);
          const previous = typeof saved.key === 'string' && saved.key !== legacyDraftKey ? readBackup(saved.key) : null;
          // A duplicate tab may inherit the active draft, but claims its own backup.
          if (previous?.closed && JSON.stringify(previous.draft) === JSON.stringify(draft)) backupKey = previous.key;
          if (hasDraft(draft)) persist();
        }
      } catch { /* Invalid drafts never replace inventory data. */ }
      initialized = true;
      noteField()?.addEventListener?.('input', () => { if (!awaitingConfirmation()) persist(); });
    }
    for (const item of items()) if (!(item.id in auditData)) auditData[item.id] = null;
    const date = document.getElementById('auditDate');
    if (date) date.textContent = 'Розпочато: ' + new Date(startedAt).toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    render();
    renderBackups();
  }

  function refreshStock() {
    const active = document.activeElement;
    if (active?.matches('#auditList [data-audit-input]')) {
      if (waitingForBlur !== active) {
        waitingForBlur = active;
        active.addEventListener('blur', () => {
          if (waitingForBlur !== active) return;
          waitingForBlur = null;
          setTimeout(refreshStock, 0);
        }, { once: true });
      }
      return;
    }
    waitingForBlur = null;
    init();
  }

  function input(itemId: number | string, value: string) {
    if (busy || awaitingConfirmation()) return;
    auditData[itemId] = parseAuditQuantity(value);
    // Поки поле у фокусі, підрахунок спирається на залишок, показаний у рядку.
    const item = displayedItems.find(candidate => String(candidate.id) === String(itemId));
    if (!item) return updateStats(displayedItems);
    baseline[itemId] = item.quantity;
    if (auditData[itemId] === null) delete baseline[itemId];
    persist();
    const actual = auditData[itemId];
    const counted = actual !== null && actual !== undefined;
    const diff = counted ? (actual as number) - item.quantity : null;
    const row = document.getElementById('audit_' + itemId)?.closest?.('.audit-item');
    if (row) {
      row.classList.remove('is-pending', 'is-surplus', 'is-shortage', 'is-match');
      row.classList.add(!counted ? 'is-pending' : diff! > 0 ? 'is-surplus' : diff! < 0 ? 'is-shortage' : 'is-match');
      const meta = row.querySelector('.audit-item-meta');
      meta?.querySelector('.audit-diff')?.remove();
      if (meta && counted) {
        const indicator = document.createElement('span');
        indicator.className = 'audit-diff ' + (diff! < 0 ? 'bad' : 'good');
        if (diff! > 0) indicator.textContent = `+${diff}`;
        else if (diff! < 0) indicator.textContent = `−${Math.abs(diff!)}`;
        else indicator.innerHTML = '<span class="ms ic-13-2">check</span> Збігається';
        meta.appendChild(indicator);
      }
    }
    updateStats(displayedItems);
  }
  function clear(itemId: number | string) { if (busy || awaitingConfirmation()) return; auditData[itemId] = null; delete baseline[itemId]; persist(); render(); }
  function fillCurrent() { if (busy || awaitingConfirmation()) return; auditData = createAuditData(items(), true); baseline = Object.fromEntries(items().map(item => [item.id, item.quantity])); persist(); render(); toast('Підставлено поточні залишки', 'success'); }
  function fillZeros() { if (!busy && !awaitingConfirmation()) reset(); }

  function openConfirm() {
    const submitted = awaitingConfirmation() && request ? readSubmittedPayload(request.key) : null;
    const summary = submitted ? {
      counted: submitted.rows.length,
      uncounted: Math.max(0, items().length - submitted.rows.length),
      surplus: submitted.rows.filter(row => row.qty_actual > row.qty_before).length,
      shortage: submitted.rows.filter(row => row.qty_actual < row.qty_before).length,
    } : calculateAuditSummary(items(), auditData);
    setPendingUi();
    const target = document.getElementById('auditSummary');
    if (target) target.innerHTML = `<div class="audit-summary-grid">
      <div class="audit-summary-tile"><div class="audit-summary-value counted">${summary.counted}</div><div class="audit-summary-label">Перераховано</div></div>
      <div class="audit-summary-tile"><div class="audit-summary-value uncounted">${summary.uncounted}</div><div class="audit-summary-label">Не перераховано</div></div>
      <div class="audit-summary-tile"><div class="audit-summary-value surplus">${summary.surplus}</div><div class="audit-summary-label">Надлишок</div></div>
      <div class="audit-summary-tile"><div class="audit-summary-value shortage">${summary.shortage}</div><div class="audit-summary-label">Нестача</div></div></div>
      ${!submitted && summary.uncounted > 0 ? `<div class="audit-summary-warning"><span class="ms ic-14-2">warning</span> ${summary.uncounted} товарів не будуть оновлені (поле порожнє)</div>` : ''}`;
    document.querySelector?.('[data-sklad-action="audit-confirm-save"]')?.toggleAttribute('data-modal-initial-focus', Boolean(submitted));
    openModal('auditModal');
  }

  async function confirm() {
    if (busy) return;
    const original = request ? readSubmittedPayload(request.key) : null;
    const pending = awaitingConfirmation() ? original : null;
    const { countedItems } = calculateAuditSummary(items(), auditData);
    if (!pending && !countedItems.length) return toast('Спочатку перерахуйте хоча б один товар', 'error');
    const rows = countedItems.map(item => ({ item_id: item.id, qty_before: baseline[item.id] ?? item.quantity, qty_actual: auditData[item.id]! }));
    const note = noteField()?.value.trim() || '';
    const currentPayload = { rows, note };
    const submitted = pending ?? matchingSubmittedPayload(original, currentPayload);
    // Поки результат попереднього збереження невідомий, повторюємо первісний запит.
    const payload = submitted ?? currentPayload;
    const keepEditedDraft = pending && (note !== pending.note
      || Object.values(auditData).filter(value => value !== null).length !== pending.rows.length
      || pending.rows.some(row => auditData[row.item_id] !== row.qty_actual || baseline[row.item_id] !== row.qty_before));
    request = submitted && request
      ? { key: request.key, id: request.id }
      : { key: JSON.stringify(payload), id: (options.createRequestId || (() => crypto.randomUUID()))() };
    busy = true;
    persist();
    setPendingUi();
    const button = document.querySelector?.('[data-sklad-action="audit-confirm-save"]') as HTMLButtonElement | null;
    if (button) { button.disabled = true; button.setAttribute('aria-busy', 'true'); }
    try {
      const { data, error } = await db.rpc('complete_inventory_audit', { p_rows: payload.rows, p_note: payload.note || null, p_client_request_id: request.id });
      if (error || !data) {
        const conflict = error?.message === 'inventory_changed';
        const invalid = ['invalid_audit', 'invalid_audit_quantity', 'invalid_audit_items'].includes(error?.message ?? '');
        if (conflict || invalid) {
          request = { ...request, rejected: true };
          persist();
          setPendingUi();
        }
        toast(conflict ? 'Залишки змінилися. Чернетку збережено. Оновіть дані й повторно перерахуйте змінені товари.'
          : invalid ? 'Сервер відхилив підрахунок. Перевірте чернетку та спробуйте ще раз.'
          : 'Результат збереження ще невідомий. Повторіть збереження акту.', 'error');
        return;
      }
      closeModal('auditModal');
      if (keepEditedDraft) {
        request = null;
        persist();
        render();
      } else reset();
      toast(keepEditedDraft ? 'Попередній акт підтверджено. Зміни залишилися в чернетці.' : 'Інвентаризацію збережено. Усі залишки оновлено.', 'success');
      try { await loadItems(); } catch { toast('Запис збережено, але список не оновився. Натисніть «Оновити».', 'error'); }
    } catch {
      toast('Результат збереження ще невідомий. Повторіть збереження акту.', 'error');
    } finally {
      busy = false;
      if (button) { button.disabled = false; button.setAttribute('aria-busy', 'false'); }
    }
  }

  return { clear, closeDraft, confirm, fillCurrent, fillZeros, init, input, openConfirm, refreshStock, render, renderBackups, restoreDraft };
}
