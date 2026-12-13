// Згенеровано з src/shell-dashboard.ts (scripts/build-js-fallback.mjs). Не редагувати вручну.
import { plural } from "./uk-plural.js";
import { escapeHtml, isUuid } from "./app-security.js";
import { attendanceHours, formatAttendanceDuration, normalizeAttendanceMonth } from "./osbb-attendance.js";
import { elevatorEntriesFromResponse } from "./osbb-elevator.js";
import { GARBAGE_WORKERS, garbageBins, garbageMonthKeyCandidates, isGarbageWorker, migrateGarbageData, normalizeGarbageMonth } from "./osbb-garbage.js";
import { buildMonthlyReportSheets, monthlyReportFileName, monthRange } from "./monthly-report.js";
import { estimatedItemValue } from "./sklad-domain.js";
import { isLowStock } from "./sklad-purchasing.js";
import { bindDashboardActions } from "./shell-dashboard-actions.js";
const STAFF_ROLES = ["electrician", "janitor", "plumber"];
const ROLE_LABELS = { electrician: "Електрик", janitor: "Двірник", plumber: "Сантехнік" };
const ROLE_ICONS = { electrician: "bolt", janitor: "cleaning_services", plumber: "plumbing" };
const WORK_ROLE_LABELS = { ...ROLE_LABELS, security: "Охорона" };
const WORK_ROLE_ICONS = { ...ROLE_ICONS, security: "security" };
const MONTHS_GENITIVE = ["січня", "лютого", "березня", "квітня", "травня", "червня", "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"];
const MONTHS_NOMINATIVE = ["січень", "лютий", "березень", "квітень", "травень", "червень", "липень", "серпень", "вересень", "жовтень", "листопад", "грудень"];
const WEEKDAYS = ["неділя", "понеділок", "вівторок", "середа", "четвер", "пʼятниця", "субота"];
function attendanceToday(monthData, day) {
  const dayData = normalizeAttendanceMonth(monthData)[String(day)] || {};
  return STAFF_ROLES.map((role) => {
    const cell = dayData[role] || {};
    const label = ROLE_LABELS[role];
    const times = { checkIn: cell.checkIn || "", breakStart: cell.breakStart || "", breakEnd: cell.breakEnd || "", checkOut: cell.checkOut || "" };
    const row = (status, text, absenceText) => ({ role, label, status, text, absence: absenceText, times });
    const absence = cell.breakStart && cell.breakEnd ? `відсутність ${cell.breakStart}–${cell.breakEnd}` : "";
    if (cell.checkIn && cell.checkOut && Boolean(cell.breakStart) === Boolean(cell.breakEnd)) {
      const hours = attendanceHours(cell);
      return row("done", `${cell.checkIn}–${cell.checkOut} · ${formatAttendanceDuration(hours)}`, absence);
    }
    if (cell.checkIn && !cell.checkOut && cell.breakStart && !cell.breakEnd) {
      return row("away", `Відсутній з ${cell.breakStart}`, absence);
    }
    if (cell.checkIn && !cell.checkOut && (!cell.breakEnd || cell.breakStart)) return row("working", `На роботі з ${cell.checkIn}`, absence);
    if (Object.values(cell).some(Boolean)) return row("partial", "Час внесено не повністю", absence);
    return row("none", "Не відмічено", "");
  });
}
function garbageToday(monthData, day) {
  const month = normalizeGarbageMonth(monthData);
  const row = month[String(day).padStart(2, "0")] ?? month[String(day)];
  const isRecorded = (value) => Boolean(value && (value.time || Object.values(value.types ?? {}).some((n) => Number(n) > 0)));
  let monthDays = 0;
  let monthBins = 0;
  for (const value of Object.values(month)) {
    if (!isRecorded(value)) continue;
    monthDays += 1;
    monthBins += garbageBins(value.types);
  }
  const worker = isGarbageWorker(row?.worker) ? row.worker : "";
  const has = (type) => (Number.parseInt(String(row?.types?.[type] ?? ""), 10) || 0) > 0;
  return { recorded: isRecorded(row), bins: garbageBins(row?.types), plastic: has("plastic"), glass: has("glass"), time: typeof row?.time === "string" ? row.time : "", worker, monthDays, monthBins };
}
function stockSummary(items, monthLogs) {
  const priceById = /* @__PURE__ */ new Map();
  const summary = { available: 0, outOfStock: 0, low: 0, value: 0, monthIssues: monthLogs.length, monthSpend: 0 };
  for (const item of items) {
    const quantity = Number(item.quantity) || 0;
    priceById.set(String(item.id), Number(item.price_unit) || 0);
    if (quantity > 0) summary.available += 1;
    summary.value += estimatedItemValue({ quantity, price_unit: item.price_unit ?? null });
    if (item.is_internal === true) continue;
    if (quantity <= 0) summary.outOfStock += 1;
    else if (isLowStock({ ...item, name: item.name ?? "" })) summary.low += 1;
  }
  for (const log of monthLogs) {
    const price = priceById.get(String(log.item_id)) ?? 0;
    summary.monthSpend += Math.max(0, Number(log.quantity) || 0) * price;
  }
  summary.value = Math.round(summary.value);
  summary.monthSpend = Math.round(summary.monthSpend);
  return summary;
}
function latestElevatorVisit(current, previous, now) {
  const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const visits = [
    ...current.map((entry) => ({ date: new Date(now.getFullYear(), now.getMonth(), entry.day), text: entry.text })),
    ...previous.map((entry) => ({ date: new Date(prevMonth.getFullYear(), prevMonth.getMonth(), entry.day), text: entry.text }))
  ].filter((visit) => visit.date.getTime() <= now.getTime());
  visits.sort((a, b) => b.date.getTime() - a.date.getTime());
  return visits[0] ?? null;
}
function formatMoney(value) {
  return `${Math.round(value).toLocaleString("uk-UA").replace(/\s/g, " ")} грн`;
}
function formatLongDate(date) {
  return `${WEEKDAYS[date.getDay()]}, ${date.getDate()} ${MONTHS_GENITIVE[date.getMonth()]}`;
}
function formatShortDate(value, includeYear = false) {
  const date = value instanceof Date ? value : value ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  return `${date.getDate()} ${MONTHS_GENITIVE[date.getMonth()]}${includeYear ? ` ${date.getFullYear()}` : ""}`;
}
function daysAgo(date, now) {
  const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((startOf(now) - startOf(date)) / 864e5);
  if (diff <= 0) return "сьогодні";
  if (diff === 1) return "вчора";
  return `${diff} ${plural(diff, "день", "дні", "днів")} тому`;
}
const icon = (name, extra = "") => `<span class="material-symbols-rounded${extra ? ` ${extra}` : ""}" aria-hidden="true">${name}</span>`;
const go = (section, label, iconName, tone = "tonal", focus = "") => {
  const trailing = iconName === "chevron_right";
  return `<button type="button" class="home-btn home-btn--${tone} md-state-layer" data-dashboard-go="${section}"${focus ? ` data-dashboard-focus="${focus}"` : ""}>${trailing ? "" : icon(iconName)}<span>${escapeHtml(label)}</span>${trailing ? icon(iconName) : ""}</button>`;
};
const skeleton = '<div class="home-skel" aria-hidden="true"><span class="skel"></span><span class="skel"></span><span class="skel"></span></div>';
const failed = '<p class="home-error">' + icon("cloud_off") + "Не вдалося завантажити. Перевірте мережу й оновіть.</p>";
const actionButton = (label, attrs, tone = "outlined", glyph = "") => `<button type="button" class="home-btn home-btn--${tone} md-state-layer" ${attrs}>${glyph ? icon(glyph) : ""}<span>${label}</span></button>`;
function card(id, title, iconName, body, footer = "") {
  const feedback = id === "elevator" ? "" : '<p class="home-action-message" data-action-message role="status"></p>';
  return `<article class="home-card" id="home-card-${id}">
        <header class="home-card-head"><span class="home-card-icon">${icon(iconName)}</span><h2>${escapeHtml(title)}</h2></header>
        <div class="home-card-body">${body}${feedback}</div>${footer ? `<footer class="home-card-foot">${footer}</footer>` : ""}
    </article>`;
}
function renderAttendance(data, canEdit) {
  const body = data.state === "loading" ? skeleton : data.state === "error" ? failed : `<ul class="home-list">${data.value.map((row) => {
    const button = (label, action) => actionButton(label, `data-attendance-action="${action}" data-role="${row.role}" aria-label="${row.label} — ${label}"`);
    const actions = row.status === "none" ? button("Прийшов", "checkIn") : row.status === "away" ? button("Повернувся", "breakEnd") : row.status === "working" ? (row.absence ? "" : button("Відлучився", "breakStart")) + button("Пішов", "checkOut") : "";
    const edit = `<button type="button" class="home-btn home-btn--outlined home-btn--icon md-state-layer" data-attendance-edit="${row.role}" aria-label="${row.label} — змінити час" data-tip="Змінити час">${icon("edit")}</button>`;
    return `<li class="home-row home-attendance-row"><span class="home-row-icon">${icon(ROLE_ICONS[row.role])}</span>
            <span class="home-row-main"><strong>${escapeHtml(row.label)}</strong><small>${escapeHtml(row.text)}</small>${row.absence ? `<small>${escapeHtml(row.absence)}</small>` : ""}</span>
            ${canEdit ? `<div class="home-inline">${actions}${edit}</div>` : ""}</li>`;
  }).join("")}</ul>`;
  return card("attendance", "Табель сьогодні", "schedule", body, go("tabel", "Повний табель", "chevron_right", "text", "today"));
}
function garbageWhat(g) {
  const parts = [];
  if (g.bins > 0) parts.push(`<strong>${g.bins}</strong> ${plural(g.bins, "бак", "баки", "баків")}`);
  if (g.plastic) parts.push("пластик");
  if (g.glass) parts.push("скло");
  if (!parts.length) return "Вивіз записано";
  const text = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} і ${parts[parts.length - 1]}` : parts[0];
  return text.charAt(0) === "<" ? text : text.charAt(0).toUpperCase() + text.slice(1);
}
const typePick = (name, label, checked) => `<label class="home-pick md-state-layer"><input type="checkbox" name="${name}" value="1"${checked ? " checked" : ""}>${icon("check", "home-pick-icon")}<span>${label}</span></label>`;
function renderGarbage(data, monthName, canEdit, lastWorker = "") {
  if (data.state !== "ok") return card("garbage", "Вивіз сміття", "delete", data.state === "loading" ? skeleton : failed);
  const g = data.value;
  const workerName = isGarbageWorker(g.worker) ? GARBAGE_WORKERS[g.worker] : "";
  const status = g.recorded ? `<p class="home-status is-ok">${icon("check_circle")}<span>${garbageWhat(g)}${g.time ? ` о <time>${escapeHtml(g.time)}</time>` : ""}${workerName ? `, приймав ${escapeHtml(workerName)}` : ""}</span></p>` : `<p class="home-status is-warn">${icon("pending")}<span>Сьогодні ще не записано</span></p>`;
  const month = `<p class="home-muted">За ${monthName}: ${g.monthDays} ${plural(g.monthDays, "день", "дні", "днів")}, ${g.monthBins} ${plural(g.monthBins, "бак", "баки", "баків")}</p>`;
  const selectedWorker = g.worker || (isGarbageWorker(lastWorker) ? lastWorker : "");
  const picks = Object.entries(GARBAGE_WORKERS).map(([value, label]) => `<label class="home-pick md-state-layer"><input type="radio" name="worker" value="${value}"${value === selectedWorker ? " checked" : ""}>${icon("check", "home-pick-icon")}<span>${escapeHtml(label)}</span></label>`).join("");
  const form = canEdit ? `<form id="home-garbage-form" class="home-garbage-form" data-dashboard-garbage${g.recorded ? " hidden" : ""} novalidate>
        <div class="home-garbage-fields">
            <label class="home-field">Кількість баків<input name="bins" type="number" inputmode="numeric" min="0" max="999" step="1" placeholder="0" ${g.recorded && g.bins ? `value="${g.bins}"` : ""}></label>
            <label class="home-field">Час вивозу<input name="time" type="text" inputmode="numeric" autocomplete="off" maxlength="5" placeholder="зараз" data-time-mask value="${escapeHtml(g.time)}"></label>
        </div>
        <fieldset class="home-picks"><legend>Окремо вивезли</legend><div class="home-picks-row">${typePick("plastic", "Пластик", g.plastic)}${typePick("glass", "Скло", g.glass)}</div></fieldset>
        <fieldset class="home-picks"><legend>Хто приймав</legend><div class="home-picks-row">${picks}</div></fieldset>
        <div class="home-inline">
            <button class="home-btn home-btn--tonal md-state-layer" type="submit">${icon("check")}<span>Зберегти</span></button>
            ${g.recorded ? '<button type="button" class="home-btn home-btn--text md-state-layer" data-garbage-cancel>Скасувати</button>' : ""}
        </div>
    </form>` : "";
  const edit = canEdit && g.recorded ? actionButton("Змінити", 'data-garbage-edit aria-controls="home-garbage-form" aria-expanded="false"', "outlined", "edit") : "";
  return card("garbage", "Вивіз сміття", "delete", `<div class="home-inline">${status}${edit}</div>` + form + month, go("garbage", "Журнал сміття", "chevron_right", "text", "today"));
}
function renderStock(data, canEdit) {
  if (data.state !== "ok") return card("stock", "Склад", "inventory_2", data.state === "loading" ? skeleton : failed);
  const { summary: s, recent } = data.value;
  const metrics = `<div class="home-metrics">
        <button type="button" class="home-metric md-state-layer" data-dashboard-go="items" data-dashboard-focus="available"><strong>${s.available}</strong><span>у наявності</span></button>
        <button type="button" class="home-metric md-state-layer" data-dashboard-go="items" data-dashboard-focus="running-low"><strong>${s.low}</strong><span>з них закінчуються</span></button>
        <button type="button" class="home-metric md-state-layer" data-dashboard-go="items" data-dashboard-focus="out-of-stock"><strong>${s.outOfStock}</strong><span>закінчились</span></button>
    </div><p class="home-muted">Вартість залишків ≈ <strong>${formatMoney(s.value)}</strong></p>`;
  const list = recent.length ? `<ul class="home-list home-list--compact">${recent.map((log) => {
    const recipient = log.issued_to?.trim() ?? "";
    const recipientLabel = recipient.slice(0, 1).toLocaleUpperCase("uk-UA") + recipient.slice(1);
    const unit = log.unit?.trim();
    const quantityLabel = unit ? `${log.quantity} ${unit}` : String(log.quantity);
    const details = [log.issued_at ? formatClock(new Date(log.issued_at)) : "", recipientLabel].filter(Boolean).join(" · ");
    return `<li class="home-row"><span class="home-row-main"><strong>${escapeHtml(log.item_name || "—")}</strong><small>${escapeHtml(details)}</small></span>
            <span class="home-qty">−${escapeHtml(quantityLabel)}</span></li>`;
  }).join("")}</ul>` : '<p class="home-muted">Сьогодні видач ще не було.</p>';
  const issue = canEdit ? `<div>${actionButton("Видати зі складу", "data-dashboard-issue", "tonal", "add")}</div>` : "";
  return card(
    "stock",
    "Склад · видача",
    "inventory_2",
    issue + '<h3 class="home-subhead">Видачі сьогодні</h3>' + list + `<details class="home-stock-details"><summary class="home-btn home-btn--text md-state-layer">${icon("expand_more")}<span>Залишки складу</span></summary>${metrics}</details>`,
    go("items", "Відкрити склад", "chevron_right", "text")
  );
}
function renderWorks(data, monthName, state) {
  const tickets = state?.tickets ?? null;
  const openLabel = tickets ? `Відкриті · ${tickets.length}` : "Відкриті";
  const undo = state?.undoClose ? `<div class="home-inline" data-ticket-undo-strip>
        <span class="home-muted" role="status">Заявку перенесено у виконані.</span>
        ${actionButton("Скасувати", `data-ticket-undo="${escapeHtml(state.undoClose.closeId)}" aria-label="Скасувати закриття заявки"`)}
    </div>` : "";
  const segment = (label, view) => {
    const pressed = state?.worksView === view;
    return `<button type="button" class="home-segment md-state-layer" data-works-view="${view}" aria-pressed="${pressed}">${pressed ? icon("check") : ""}<span>${label}</span></button>`;
  };
  const tabs = state ? `<div class="home-segmented" role="group" aria-label="Стан робіт">${segment(openLabel, "active")}${segment("Виконані", "done")}</div>${undo}` : "";
  const footer = go("completed-work", "Додати виконану роботу", "add");
  if (state?.worksView === "active") {
    const ordered = tickets ? [...tickets].sort((a, b) => Number(Boolean(a.worker_role)) - Number(Boolean(b.worker_role))) : [];
    const list2 = tickets === null ? state?.ticketsFailed ? `<p class="home-error">${icon("cloud_off")}Заявки не завантажились.</p><div>${actionButton("Спробувати ще", "data-tickets-retry", "outlined", "refresh")}</div>` : skeleton : tickets.length ? `<ul class="home-list home-list--compact">${ordered.map((ticket) => {
      const id = escapeHtml(ticket.id);
      const status = ticket.started ? "В роботі" : ticket.worker_role ? "Передано" : "Без виконавця";
      const worker = ticket.worker_role ? ` · ${escapeHtml(ROLE_LABELS[ticket.worker_role])}` : "";
      const buttons = ticket.worker_role ? actionButton("Змінити виконавця", `data-ticket-reassign="${id}"`, "outlined", "person") + (ticket.started ? "" : actionButton("Взяти в роботу", `data-ticket-start="${id}"`)) + actionButton("Готово", `data-ticket-done="${id}"`) : actionButton("Призначити", `data-ticket-assign="${id}"`);
      return `<li class="home-row home-ticket">
                    <span class="home-row-main"><strong>${escapeHtml(ticket.description)}</strong><small>${escapeHtml(ticket.location)} · ${status}${worker}</small></span>
                    <div class="home-inline"><button type="button" class="home-btn home-btn--outlined home-ticket-edit md-state-layer" data-ticket-edit="${id}" aria-label="Редагувати заявку" data-tip="Редагувати заявку">${icon("edit")}</button>${buttons}</div>
                </li>`;
    }).join("")}</ul>` : '<p class="home-muted">Активних заявок немає.</p>';
    return card("works", "Заявки та роботи", "task_alt", tabs + list2, footer);
  }
  if (data.state !== "ok") return card("works", "Заявки та роботи", "task_alt", tabs + (data.state === "loading" ? skeleton : failed), footer);
  const { monthCount, recent } = data.value;
  const head = `<p class="home-muted">За ${monthName}: <strong>${monthCount}</strong> ${monthCount === 1 ? "запис" : monthCount > 1 && monthCount < 5 ? "записи" : "записів"}</p>`;
  const list = recent.length ? `<ul class="home-list home-list--compact">${recent.map((row) => {
    const content = `<span class="home-row-icon">${icon(WORK_ROLE_ICONS[row.worker_role] || "work")}</span>
            <span class="home-row-main"><strong>${escapeHtml(row.description.trimEnd().replace(/(?<![.!?])\.$/, ""))}</strong><small>${escapeHtml(formatShortDate(row.work_date, true))} · ${escapeHtml(WORK_ROLE_LABELS[row.worker_role] || row.worker_role)}</small></span>`;
    return isUuid(row.id) ? `<li><button type="button" class="home-row home-work-link md-state-layer" data-dashboard-go="completed-work" data-dashboard-focus="work" data-dashboard-query="${row.id}">${content}${icon("chevron_right")}</button></li>` : `<li class="home-row">${content}</li>`;
  }).join("")}</ul>` : '<p class="home-muted">Записів ще немає.</p>';
  return card("works", "Заявки та роботи", "task_alt", tabs + head + list, footer);
}
function renderElevator(data, now) {
  if (data.state !== "ok") return card("elevator", "Ліфтер", "elevator", data.state === "loading" ? skeleton : failed);
  const visit = data.value;
  const body = visit ? `<p class="home-status">${icon("history")}<span>Останній приїзд: <strong>${escapeHtml(formatShortDate(visit.date, visit.date.getFullYear() !== now.getFullYear()))}</strong> (${daysAgo(visit.date, now)})</span></p>${visit.text ? `<p class="home-muted">${escapeHtml(visit.text)}</p>` : ""}` : '<p class="home-muted">За цей і минулий місяць приїздів не записано.</p>';
  return card("elevator", "Ліфтер", "elevator", body, go("completed-work", "Журнал ліфтера", "chevron_right", "text", "elevator"));
}
function renderRefreshStatus(now, status) {
  const date = status.lastSuccessful;
  const dateLabel = date && isoDate(date) !== isoDate(now) ? `${date.toLocaleDateString("uk-UA", { day: "numeric", month: "long" })}, ` : "";
  return `<div class="home-refresh-status" role="status">${date ? `<span>Дані оновлено <time datetime="${date.toISOString()}">${escapeHtml(dateLabel)}${formatClock(date)}</time></span>` : ""}${status.message ? `<span>${escapeHtml(status.message)}</span>` : ""}</div>`;
}
function renderDashboard(data, now, refreshStatus = { lastSuccessful: null }, actions, searchShortcut = "Ctrl+K") {
  const monthName = MONTHS_NOMINATIVE[now.getMonth()] ?? "";
  const reportMonths = [0, -1].map((offset) => {
    const period = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const key = isoDate(period).slice(0, 7);
    return `<button type="button" class="home-btn home-export-option md-state-layer" data-dashboard-report="${key}">${MONTHS_NOMINATIVE[period.getMonth()]} ${period.getFullYear()}</button>`;
  }).join("");
  return `<div class="home-wrap" data-dashboard-date="${isoDate(now)}">
        <header class="home-head">
            <div><p class="home-date">${escapeHtml(formatLongDate(now))}</p><h1>Сьогодні</h1>${renderRefreshStatus(now, refreshStatus)}</div>
            <div class="home-head-actions">
                ${actions ? actionButton("Нова заявка", "data-dashboard-ticket", "filled", "add") : ""}
                <button type="button" class="home-btn home-btn--outlined md-state-layer" data-quick-nav-open aria-haspopup="dialog" aria-controls="shell-quick-nav" aria-keyshortcuts="Control+K Meta+K">${icon("search")}<span>Пошук</span><kbd class="home-search-key" aria-hidden="true">${searchShortcut}</kbd></button>
                ${actionButton("Звіт для керівництва", "data-dashboard-management-report", "outlined", "article")}
                <details class="home-export">
                    <summary class="home-btn home-btn--outlined md-state-layer">${icon("summarize")}<span>Excel</span>${icon("expand_more")}</summary>
                    <div class="home-export-options">${reportMonths}</div>
                </details>
                <button type="button" class="home-btn home-btn--outlined home-btn--icon md-state-layer" data-dashboard-refresh aria-label="Оновити дані" data-tip="Оновити дані"${refreshStatus.loading ? ' aria-disabled="true"' : ""}>${icon("refresh")}</button>
            </div>
        </header>
        <p class="home-report-status" role="status" aria-live="polite"></p>
        <div class="home-grid">
            <div class="home-col">
                ${renderGarbage(data.garbage, monthName, Boolean(actions), actions?.lastGarbageWorker)}
                ${renderWorks(data.works, monthName, actions)}
                ${renderElevator(data.elevator, now)}
            </div>
            <div class="home-col">
                ${renderAttendance(data.attendance, Boolean(actions))}
                ${renderStock(data.stock, Boolean(actions))}
            </div>
        </div>
    </div>`;
}
const pad = (value) => String(value).padStart(2, "0");
const isoDate = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const formatClock = (date) => Number.isNaN(date.getTime()) ? "" : `${pad(date.getHours())}:${pad(date.getMinutes())}`;
function createShellDashboard(options) {
  const { container, client } = options;
  const searchShortcut = /^Mac/.test(container.ownerDocument.defaultView?.navigator.platform ?? "") ? "⌘K" : "Ctrl+K";
  const clock = options.now ?? (() => /* @__PURE__ */ new Date());
  const warn = options.warn ?? console.warn;
  const REFRESH_AFTER_MS = 6e4;
  let lastLoaded = 0;
  let lastSuccessful = null;
  let loading = null;
  let exporting = false;
  let stockItems = [];
  let garbageMonth = "";
  let dashboardView = null;
  const actions = bindDashboardActions({
    container,
    client,
    warn,
    now: clock,
    refresh: async () => {
      if (loading) await loading;
      await refresh(true);
    },
    getItems: () => stockItems,
    getGarbageMonth: () => garbageMonth,
    getAttendance: () => dashboardView?.data.attendance.state === "ok" ? dashboardView.data.attendance.value : [],
    onViewChanged: () => {
      if (dashboardView) render(dashboardView.data, dashboardView.now, dashboardView.status);
    }
  });
  function closeExport(restoreFocus = false) {
    const menu = container.querySelector(".home-export[open]");
    if (!menu) return;
    menu.open = false;
    if (restoreFocus) menu.querySelector("summary")?.focus();
  }
  container.ownerDocument.addEventListener("click", (event) => {
    const menu = container.querySelector(".home-export[open]");
    if (menu && !menu.contains(event.target)) closeExport();
  });
  container.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeExport(true);
  });
  container.addEventListener("click", (event) => {
    const target = event.target?.closest("[data-dashboard-go],[data-dashboard-refresh],[data-dashboard-report],[data-dashboard-management-report]");
    if (!target) return;
    if (target.hasAttribute("data-dashboard-management-report")) {
      options.onOpenReport?.();
      return;
    }
    if (target.hasAttribute("data-dashboard-refresh")) {
      void refresh(true);
      return;
    }
    if (target.dataset.dashboardReport) {
      closeExport(true);
      const [year, month] = target.dataset.dashboardReport.split("-").map(Number);
      void downloadReport(year, month - 1);
      return;
    }
    const section = target.dataset.dashboardGo;
    if (section) options.onNavigate(section, target.dataset.dashboardFocus || void 0, target.dataset.dashboardQuery || void 0);
  });
  async function settle(label, task) {
    try {
      return { state: "ok", value: await task() };
    } catch (error) {
      warn(`dashboard ${label} failed:`, error);
      return { state: "error" };
    }
  }
  function unwrap(result) {
    if (result.error) throw result.error;
    return result.data;
  }
  function render(data, now, status) {
    dashboardView = { data, now, status };
    const active = container.ownerDocument.activeElement;
    const focus = active?.matches("[data-dashboard-refresh]") ? "[data-dashboard-refresh]" : active?.matches("[data-ticket-undo]") ? "[data-ticket-undo]" : active?.matches("[data-works-view]") ? `[data-works-view="${actions.worksView}"]` : "";
    container.innerHTML = renderDashboard(data, now, status, actions, searchShortcut);
    if (focus) container.querySelector(focus)?.focus({ preventScroll: true });
  }
  async function load() {
    const now = clock();
    const year = now.getFullYear();
    const month = now.getMonth();
    const prev = new Date(year, month - 1, 1);
    const monthStart = new Date(year, month, 1);
    const todayStart = new Date(year, month, now.getDate());
    const tomorrow = new Date(year, month, now.getDate() + 1);
    const monthCandidates = garbageMonthKeyCandidates(year, month);
    render({ attendance: { state: "loading" }, garbage: { state: "loading" }, stock: { state: "loading" }, works: { state: "loading" }, elevator: { state: "loading" } }, now, { lastSuccessful, loading: true, message: "Оновлюю…" });
    const [attendance, garbage, stock, works, elevator] = await Promise.all([
      settle("attendance", async () => {
        const row = unwrap(await client.from("osbb_attendance").select("data").eq("month_key", `${year}-${pad(month + 1)}`).maybeSingle());
        return attendanceToday(row?.data, now.getDate());
      }),
      settle("garbage", async () => {
        garbageMonth = monthCandidates[0];
        for (const key of monthCandidates) {
          const row = unwrap(await client.from("garbage").select("data").eq("month_key", key).maybeSingle());
          if (!row) continue;
          garbageMonth = key;
          return garbageToday(migrateGarbageData(normalizeGarbageMonth(row.data)).data, now.getDate());
        }
        return garbageToday(null, now.getDate());
      }),
      settle("stock", async () => {
        const [items, recent] = await Promise.all([
          client.from("inventory_items").select("id,name,quantity,unit,price_unit,is_internal,min_quantity"),
          client.from("inventory_logs").select("item_id,item_name,quantity,issued_to,issued_at").gte("issued_at", todayStart.toISOString()).lte("issued_at", new Date(tomorrow.getTime() - 1).toISOString()).order("issued_at", { ascending: false }).limit(3)
        ]);
        stockItems = unwrap(items) || [];
        const unitById = new Map(stockItems.map((item) => [String(item.id), item.unit]));
        return {
          summary: stockSummary(stockItems, []),
          recent: (unwrap(recent) || []).map((log) => ({
            ...log,
            unit: unitById.get(String(log.item_id))
          }))
        };
      }),
      settle("works", async () => {
        const [monthRows, recent] = await Promise.all([
          client.from("completed_work").select("id").gte("work_date", isoDate(monthStart)),
          client.from("completed_work").select("id,work_date,worker_role,description").order("work_date", { ascending: false }).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(3)
        ]);
        return { monthCount: (unwrap(monthRows) || []).length, recent: unwrap(recent) || [] };
      }),
      settle("elevator", async () => {
        const [current, previous] = await Promise.all([
          client.from("elevator_visits").select("data").eq("month_key", `${year}-${month}`).maybeSingle(),
          client.from("elevator_visits").select("data").eq("month_key", `${prev.getFullYear()}-${prev.getMonth()}`).maybeSingle()
        ]);
        const entries = (result) => elevatorEntriesFromResponse(unwrap(result)?.data);
        return latestElevatorVisit(entries(current), entries(previous), now);
      }),
      actions.reloadTickets()
    ]);
    const loadedCount = [attendance, garbage, stock, works, elevator].filter((card2) => card2.state === "ok").length;
    if (loadedCount === 5) lastSuccessful = clock();
    const message = loadedCount === 5 ? void 0 : loadedCount ? "Оновлено частково" : "Не вдалося оновити";
    render({ attendance, garbage, stock, works, elevator }, now, { lastSuccessful, message });
    lastLoaded = Date.now();
  }
  function setReportStatus(text, isError = false) {
    const status = container.querySelector(".home-report-status");
    if (!status) return;
    status.textContent = text;
    status.classList.toggle("is-error", isError);
  }
  async function downloadReport(year, month) {
    if (exporting) return;
    const range = monthRange(year, month);
    exporting = true;
    setReportStatus("Готую звіт…");
    try {
      const garbageRow = async () => {
        for (const key of garbageMonthKeyCandidates(year, month)) {
          const row = unwrap(await client.from("garbage").select("data").eq("month_key", key).maybeSingle());
          if (row) return row.data;
        }
        return null;
      };
      const [works, attendance, garbage, elevator, issues, receipts, items] = await Promise.all([
        client.from("completed_work").select("work_date,worker_role,description,note").gte("work_date", range.first).lte("work_date", range.last).order("work_date"),
        client.from("osbb_attendance").select("data").eq("month_key", `${year}-${pad(month + 1)}`).maybeSingle(),
        garbageRow(),
        client.from("elevator_visits").select("data").eq("month_key", `${year}-${month}`).maybeSingle(),
        client.from("inventory_logs").select("issued_at,item_id,item_name,quantity,issued_to,note").gte("issued_at", range.startIso).lte("issued_at", range.endIso).order("issued_at"),
        client.from("inventory_receipts").select("received_at,item_id,item_name,quantity,supplier,purchase_price_unit").gte("received_at", range.startIso).lte("received_at", range.endIso).order("received_at"),
        client.from("inventory_items").select("id,category,price_unit")
      ]);
      const sheets = buildMonthlyReportSheets({
        year,
        month,
        works: unwrap(works) || [],
        attendance: unwrap(attendance)?.data,
        garbage,
        elevator: elevatorEntriesFromResponse(unwrap(elevator)?.data),
        issues: unwrap(issues) || [],
        receipts: unwrap(receipts) || [],
        items: unwrap(items) || []
      });
      const { downloadWorkbook } = await import("./excel-export.js");
      await downloadWorkbook(sheets, monthlyReportFileName(year, month));
      setReportStatus(`Звіт за ${MONTHS_NOMINATIVE[month]} ${year} завантажено.`);
    } catch (error) {
      warn("monthly report failed:", error);
      setReportStatus("Не вдалося підготувати звіт. Перевірте мережу й спробуйте ще раз.", true);
    } finally {
      exporting = false;
    }
  }
  function refresh(force = false) {
    if (loading) return loading;
    if (!force && lastLoaded && Date.now() - lastLoaded < REFRESH_AFTER_MS) return Promise.resolve();
    loading = load().finally(() => {
      loading = null;
    });
    return loading;
  }
  return { refresh, downloadReport };
}
export {
  attendanceToday,
  createShellDashboard,
  formatLongDate,
  formatMoney,
  garbageToday,
  garbageWhat,
  latestElevatorVisit,
  renderDashboard,
  stockSummary
};
