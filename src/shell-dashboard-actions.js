// Згенеровано з src/shell-dashboard-actions.ts (scripts/build-js-fallback.mjs). Не редагувати вручну.
import { escapeHtml, isUuid } from "./app-security.js";
import { formatTimeMaskValue, isCompleteTimeValue } from "./osbb-client-state.js";
import { isGarbageWorker } from "./osbb-garbage.js";
import { loadStoredStaffSession, OPERATOR_ROLES } from "./osbb-staff.js";
import { PIN_FREE_ATTEMPT } from "./pin-free.js";
import { buildIssuePayload } from "./sklad-movements.js";
import { movementErrorMessage } from "./sklad-movements-controller.js";
const issueAttemptKey = "osbb_dashboard_pending_issue";
const garbageWorkerKey = "osbb_dashboard_garbage_worker";
const roles = { electrician: "Електрик", janitor: "Двірник", plumber: "Сантехнік" };
const attendanceFields = ["checkIn", "breakStart", "breakEnd", "checkOut"];
const outline = "home-btn home-btn--outlined md-state-layer";
const tonal = "home-btn home-btn--tonal md-state-layer";
const twoDigits = (value) => String(value).padStart(2, "0");
const clockTime = (date) => `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
const dateKey = (date) => `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
function radio(name, value, label, checked = false, stock = "") {
  return `<label class="home-choice md-state-layer"><input type="radio" name="${name}" value="${escapeHtml(value)}"${checked ? " checked" : ""} required><span>${escapeHtml(label)}</span>${stock ? ` <span class="home-choice-stock">${escapeHtml(stock)}</span>` : ""}</label>`;
}
function workerOptions(exclude) {
  return Object.entries(roles).filter(([role]) => role !== exclude).map(([role, label]) => radio("role", role, label)).join("");
}
function ticketDetailsFields(description = "", location = "") {
  return `<label class="home-field">Що сталося<textarea name="description" maxlength="1000" rows="3" required>${escapeHtml(description)}</textarea></label>
        <label class="home-field">Адреса, секція або поверх<input name="location" maxlength="500" value="${escapeHtml(location)}" required></label>`;
}
const TIME_FORMAT_ERROR = "Вкажіть час у форматі ГГ:ХХ, наприклад 08:30.";
const minutesOf = (value) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
function attendanceTimesError(times) {
  const { checkIn, breakStart, breakEnd, checkOut } = times;
  if ([checkIn, breakStart, breakEnd, checkOut].some((value) => value && !isCompleteTimeValue(value))) return TIME_FORMAT_ERROR;
  if (!checkIn && (breakStart || breakEnd || checkOut)) return "Спершу вкажіть, коли прийшов.";
  if (breakEnd && !breakStart) return "Вкажіть, коли відлучився.";
  if (checkOut && breakStart && !breakEnd) return "Вкажіть, коли повернувся, або очистьте «Відлучився».";
  const offset = (value) => (minutesOf(value) - minutesOf(checkIn) + 1440) % 1440;
  if (breakStart && breakEnd && offset(breakStart) >= offset(breakEnd)) return "«Повернувся» має бути пізніше, ніж «Відлучився».";
  if (breakEnd && checkOut && offset(breakEnd) > offset(checkOut)) return "Відлучення має закінчитися до «Пішов».";
  return "";
}
function readTicketDetails(values) {
  const description = String(values.get("description") ?? "").trim();
  const location = String(values.get("location") ?? "").trim();
  if (!description || !location) throw new Error("Заповніть опис і місце.");
  return { description, location };
}
function bindDashboardActions({ container, client, now, getItems, getGarbageMonth, getAttendance, refresh, onViewChanged, warn }) {
  const document = container.ownerDocument;
  const dialog = document.createElement("dialog");
  dialog.className = "shell-quick-nav home-dialog";
  dialog.setAttribute("aria-labelledby", "home-action-title");
  document.body.append(dialog);
  let credentials = null;
  let tickets = null;
  let ticketsFailed = false;
  let worksView = "active";
  let generation = 0;
  let pending = false;
  let submitDialog = null;
  let issueAttempt = readIssueAttempt();
  let ticketAttempt = null;
  let closeAttempt = null;
  let undoClose = null;
  let undoTimer;
  function readIssueAttempt() {
    try {
      const saved = JSON.parse(document.defaultView?.sessionStorage.getItem(issueAttemptKey) ?? "null");
      if (!saved || !isUuid(saved.id) || typeof saved.itemName !== "string" || typeof saved.unit !== "string") return null;
      const payload = buildIssuePayload({ itemId: saved.itemId, quantity: saved.quantity, person: saved.person });
      if (!payload.ok) return null;
      const { itemId, quantity, person } = payload.value;
      return { id: saved.id, itemId, quantity, person, itemName: saved.itemName, unit: saved.unit };
    } catch {
      return null;
    }
  }
  function saveIssueAttempt(attempt) {
    issueAttempt = attempt;
    try {
      const storage = document.defaultView?.sessionStorage;
      if (attempt) storage?.setItem(issueAttemptKey, JSON.stringify(attempt));
      else storage?.removeItem(issueAttemptKey);
    } catch (error) {
      warn("dashboard issue storage failed", error);
    }
  }
  function clearUndo() {
    clearTimeout(undoTimer);
    undoClose = null;
    const strip = container.querySelector("[data-ticket-undo-strip]");
    const focused = strip?.contains(document.activeElement);
    strip?.remove();
    if (focused) container.querySelector('[data-works-view][aria-pressed="true"]')?.focus({ preventScroll: true });
  }
  function setMessage(card, text, error = false) {
    const target = dialog.open ? dialog.querySelector("[data-action-message]") : container.querySelector(`#home-card-${card} [data-action-message]`);
    if (!target) return;
    target.textContent = text;
    target.classList.toggle("is-error", error);
  }
  async function rpc(name, params) {
    const result = await client.rpcResult(name, params);
    if (result.error) throw result.error;
    return result.data;
  }
  async function run(card, task, progress = "Зберігаю…") {
    if (pending) return;
    const revision = generation;
    const current = () => generation === revision;
    pending = true;
    const active = document.activeElement;
    const submit = dialog.querySelector('button[type="submit"]');
    if (submit && dialog.open) submit.disabled = true;
    if (active instanceof HTMLButtonElement && container.contains(active)) active.setAttribute("aria-disabled", "true");
    setMessage(card, progress);
    try {
      await task(current);
    } catch (error) {
      warn("dashboard action failed", error instanceof Error ? error.message : error?.code);
      if (current()) setMessage(card, error instanceof Error ? error.message : "Не вдалося виконати дію. Спробуйте ще раз.", true);
    } finally {
      if (submit) submit.disabled = false;
      if (active instanceof HTMLButtonElement && container.contains(active)) active.removeAttribute("aria-disabled");
      pending = false;
    }
  }
  function openDialog(card, title, body, label, submit, cancelLabel = "Скасувати") {
    submitDialog = { card, submit };
    dialog.innerHTML = `<form class="home-dialog-form">
            <h2 id="home-action-title">${title}</h2>${body}
            <p class="home-action-message" data-action-message role="status"></p>
            <div class="home-inline home-dialog-foot"><button type="button" class="${outline}" data-action-cancel>${cancelLabel}</button>
            <button type="submit" class="${tonal}">${label}</button></div></form>`;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector('input:not([type="radio"]):not([type="hidden"]), textarea')?.focus();
  }
  dialog.addEventListener("submit", (event) => {
    event.preventDefault();
    const action = submitDialog;
    if (!action || !(event.target instanceof HTMLFormElement)) return;
    const values = new FormData(event.target);
    void run(action.card, () => action.submit(values));
  });
  dialog.addEventListener("click", (event) => {
    if (!pending && event.target?.closest("[data-action-cancel]")) dialog.close();
  });
  dialog.addEventListener("cancel", (event) => {
    if (pending) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    submitDialog = null;
    dialog.replaceChildren();
  });
  function viewChanged() {
    onViewChanged();
  }
  function rejectCredentials() {
    clearUndo();
    credentials = null;
    tickets = null;
    ticketsFailed = true;
    viewChanged();
    throw new Error("Не вдалося відкрити заявки. Спробуйте ще раз.");
  }
  function ticketList(auth) {
    return rpc("list_dashboard_tickets", auth);
  }
  async function ensureCredentials() {
    if (credentials) return credentials;
    const staff = await rpc("list_osbb_staff", {});
    const operators = (staff ?? []).filter((person) => OPERATOR_ROLES.includes(person.role) && isUuid(person.id));
    if (!operators.length) throw new Error("Немає профілю керування для заявок.");
    const existing = document.defaultView ? loadStoredStaffSession(document.defaultView.sessionStorage) : null;
    const preferred = operators.find((person) => person.id === existing?.id) ?? operators[0];
    credentials = { p_staff_id: preferred.id, attempt: PIN_FREE_ATTEMPT };
    return credentials;
  }
  async function showTickets(create) {
    if (pending) return;
    if (credentials && tickets !== null) {
      if (create) openTicket();
      return;
    }
    await run("works", async (current) => {
      const auth = await ensureCredentials();
      const list = await ticketList(auth);
      if (!current()) return;
      if (!Array.isArray(list)) rejectCredentials();
      tickets = list;
      ticketsFailed = false;
      worksView = "active";
      setMessage("works", "");
      viewChanged();
      if (create) openTicket();
      else container.querySelector('[data-works-view="active"]')?.focus();
    }, "Завантажую…");
  }
  function openTicket() {
    openDialog("works", "Нова заявка", `${ticketDetailsFields()}
            <fieldset class="home-options"><legend>Кому передано</legend>${radio("role", "", "Ще не передано", true)}${workerOptions()}</fieldset>`, "Зберегти заявку", async (values) => {
      const auth = credentials;
      if (!auth) rejectCredentials();
      const revision = generation;
      const { description, location } = readTicketDetails(values);
      const fields = { p_description: description, p_location: location, p_worker_role: values.get("role") || null };
      const key = JSON.stringify(fields);
      if (ticketAttempt?.key !== key) ticketAttempt = { key, id: crypto.randomUUID() };
      const saved = await rpc("create_dashboard_ticket", { ...auth, ...fields, p_id: ticketAttempt.id });
      if (revision !== generation) return;
      if (saved !== true) rejectCredentials();
      const list = await ticketList(auth);
      if (revision !== generation) return;
      if (!Array.isArray(list)) rejectCredentials();
      ticketAttempt = null;
      tickets = list;
      worksView = "active";
      dialog.close();
      viewChanged();
      container.querySelector('[data-works-view="active"]')?.focus();
      setMessage("works", "Заявку збережено.");
    });
  }
  function openTicketEdit(ticket, draft = ticket) {
    openDialog("works", "Редагувати заявку", ticketDetailsFields(draft.description, draft.location), "Зберегти зміни", async (values) => {
      const auth = credentials;
      if (!auth) rejectCredentials();
      const revision = generation;
      const { description, location } = readTicketDetails(values);
      const result = await rpc("edit_dashboard_ticket", {
        ...auth,
        p_id: ticket.id,
        p_previous_description: ticket.description,
        p_previous_location: ticket.location,
        p_description: description,
        p_location: location
      });
      if (revision !== generation) return;
      if (result === "unauthorized") rejectCredentials();
      if (result === "invalid") throw new Error("Перевірте опис і місце заявки.");
      if (result !== "saved" && result !== "conflict") throw new Error("Не вдалося зберегти зміни. Спробуйте ще раз.");
      const list = await ticketList(auth);
      if (revision !== generation) return;
      if (!Array.isArray(list)) rejectCredentials();
      tickets = list;
      viewChanged();
      if (result === "conflict") {
        const latest = list.find((entry) => entry.id === ticket.id);
        if (!latest) throw new Error("Заявка вже закрита або недоступна. Зміни не збережено.");
        openTicketEdit(latest, {
          description: description === ticket.description ? latest.description : description,
          location: location === ticket.location ? latest.location : location
        });
        setMessage("works", `Заявку вже змінили. Поточний опис: «${latest.description}». Поточне місце: «${latest.location}». Перевірте поля й збережіть ще раз.`, true);
        return;
      }
      dialog.close();
      const action = [...container.querySelectorAll("[data-ticket-edit]")].find((button) => button.dataset.ticketEdit === ticket.id);
      (action ?? container.querySelector('[data-works-view="active"]'))?.focus({ preventScroll: true });
      setMessage("works", "Зміни заявки збережено.");
    });
  }
  async function updateTicket(id, role, starts, previousRole) {
    const auth = credentials;
    if (!auth) rejectCredentials();
    const revision = generation;
    const fields = { ...auth, p_id: id, p_worker_role: role };
    const result = previousRole ? await rpc("reassign_dashboard_ticket", { ...fields, p_previous_role: previousRole }) : await rpc("update_dashboard_ticket", { ...fields, p_start: starts });
    if (revision !== generation) return;
    if (result === false || result === "unauthorized") rejectCredentials();
    if (result !== true && result !== "changed" && result !== "conflict") throw new Error("Не вдалося оновити заявку. Спробуйте ще раз.");
    const list = await ticketList(auth);
    if (revision !== generation) return;
    if (!Array.isArray(list)) rejectCredentials();
    tickets = list;
    if (dialog.open) dialog.close();
    viewChanged();
    const action = previousRole ? [...container.querySelectorAll("[data-ticket-reassign]")].find((button) => button.dataset.ticketReassign === id) : null;
    (action ?? container.querySelector('[data-works-view="active"]'))?.focus({ preventScroll: true });
    if (result === "conflict") throw new Error("Заявка вже змінилася. Список оновлено.");
    setMessage("works", previousRole ? "Виконавця змінено." : starts ? "Заявка в роботі." : "Виконавця призначено.");
  }
  function openAssignment(ticket) {
    const previousRole = ticket.worker_role ?? void 0;
    openDialog(
      "works",
      previousRole ? "Змінити виконавця" : "Призначити виконавця",
      `<p class="home-muted">${escapeHtml(ticket.description)}</p>
            ${previousRole ? `<p class="home-muted">Поточний виконавець · ${escapeHtml(roles[previousRole])}</p>` : ""}
            <fieldset class="home-options"><legend>Кому передати</legend>${workerOptions(previousRole)}</fieldset>`,
      "Передати",
      (values) => updateTicket(ticket.id, String(values.get("role")), false, previousRole)
    );
  }
  async function submitIssue(attempt, retry = false) {
    const revision = generation;
    const { id, itemId, quantity, person } = attempt;
    const result = await client.rpcResult("issue_item", {
      p_item_id: itemId,
      p_qty: quantity,
      p_person: person,
      p_client_request_id: id
    });
    const rejected = result.error?.message?.match(/\b(insufficient_stock|item_not_found|invalid_quantity)\b/)?.[0];
    if (!result.error || rejected) saveIssueAttempt(null);
    if (revision !== generation) return;
    if (result.error) {
      if (rejected) {
        if (retry) dialog.close();
        throw new Error(rejected === "insufficient_stock" ? "Недостатній залишок для видачі." : movementErrorMessage(result.error));
      }
      if (!retry) openIssueRetry(attempt);
      throw new Error("Підтвердження видачі ще не отримано. Спробуйте ще раз.");
    }
    dialog.close();
    await refresh();
    if (revision !== generation) return;
    container.querySelector("[data-dashboard-issue]")?.focus();
    setMessage("stock", "Видачу збережено.");
  }
  function openIssueRetry(attempt) {
    openDialog(
      "stock",
      "Незавершена видача",
      `<p><strong>${escapeHtml(attempt.itemName)}</strong> · ${attempt.quantity} ${escapeHtml(attempt.unit)}</p>
            <p>Кому видано — ${escapeHtml(attempt.person)}</p>
            <p class="home-muted">Повтор перевірить попередню видачу й покаже її результат.</p>`,
      "Повторити видачу",
      () => submitIssue(attempt, true),
      "Закрити"
    );
    dialog.querySelector('button[type="submit"]')?.focus();
  }
  function openIssue() {
    if (issueAttempt) {
      openIssueRetry(issueAttempt);
      return;
    }
    const items = getItems().filter((item) => item.quantity > 0).sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "", "uk"));
    if (!items.length) {
      setMessage("stock", "На складі немає позицій для видачі.", true);
      return;
    }
    openDialog("stock", "Видача зі складу", `<label class="home-field">Знайти товар<input type="search" data-item-search autocomplete="off"></label>
            <fieldset class="home-options home-item-list"><legend>Товар</legend><div data-item-choices></div></fieldset>
            <label class="home-field">Кількість<input name="quantity" type="number" inputmode="decimal" min="0.001" step="any" required></label>
            <label class="home-field">Кому видано<input name="person" maxlength="200" required></label>`, "Видати", async (values) => {
      const payload = buildIssuePayload({ itemId: values.get("item"), quantity: values.get("quantity"), person: values.get("person") });
      if (!payload.ok) throw new Error("Оберіть товар і заповніть кількість та отримувача.");
      const { itemId, quantity, person } = payload.value;
      const item = items.find((entry) => Number(entry.id) === itemId);
      if (!item) throw new Error("Товар не знайдено — оновіть список.");
      const attempt = { id: crypto.randomUUID(), itemId, quantity, person, itemName: item.name || "Товар", unit: item.unit ?? "" };
      saveIssueAttempt(attempt);
      await submitIssue(attempt);
    });
    const search = dialog.querySelector("[data-item-search]");
    const choices = dialog.querySelector("[data-item-choices]");
    const filter = () => {
      const selected = choices.querySelector("input:checked")?.value;
      const words = search.value.trim().toLocaleLowerCase("uk").split(/\s+/);
      const matches = items.filter((item) => words.every((word) => (item.name ?? "").toLocaleLowerCase("uk").includes(word)));
      choices.innerHTML = matches.map(
        (item) => radio("item", String(item.id), item.name ?? "", String(item.id) === selected, `${item.quantity} ${item.unit ?? ""}`.trimEnd())
      ).join("") || '<p class="home-muted">Товарів не знайдено.</p>';
    };
    search.addEventListener("input", filter);
    filter();
  }
  async function ensureSameDay(message) {
    if (dateKey(now()) === container.querySelector(".home-wrap")?.dataset.dashboardDate) return;
    await refresh();
    throw new Error(message);
  }
  function timeField(name, label, value) {
    return `<label class="home-field home-time-field">${label}
            <span class="home-time-input"><input name="${name}" type="text" inputmode="numeric" autocomplete="off" maxlength="5" placeholder="ГГ:ХХ" data-time-mask value="${escapeHtml(value)}">
            <button type="button" class="home-time-now md-state-layer" data-time-now="${name}" aria-label="${label} — поставити поточний час" data-tip="Зараз">${'<span class="material-symbols-rounded" aria-hidden="true">schedule</span>'}</button></span></label>`;
  }
  function openAttendanceEdit(role) {
    const row = getAttendance().find((entry) => entry.role === role);
    if (!row) return;
    const t = row.times;
    openDialog("attendance", `${escapeHtml(row.label)} · час сьогодні`, `
            <fieldset class="home-options home-time-group"><legend>Робочий день</legend>
                <div class="home-time-grid">${timeField("checkIn", "Прийшов", t.checkIn)}${timeField("checkOut", "Пішов", t.checkOut)}</div></fieldset>
            <fieldset class="home-options home-time-group"><legend>Відлучення</legend>
                <div class="home-time-grid">${timeField("breakStart", "Відлучився", t.breakStart)}${timeField("breakEnd", "Повернувся", t.breakEnd)}</div></fieldset>
            <p class="home-muted">Порожнє поле — без відмітки. Значок годинника ставить поточний час.</p>`, "Зберегти", async (values) => {
      const times = {
        checkIn: String(values.get("checkIn") ?? "").trim(),
        breakStart: String(values.get("breakStart") ?? "").trim(),
        breakEnd: String(values.get("breakEnd") ?? "").trim(),
        checkOut: String(values.get("checkOut") ?? "").trim()
      };
      const problem = attendanceTimesError(times);
      if (problem) throw new Error(problem);
      const revision = generation;
      await ensureSameDay("День змінився. Перевірте табель і повторіть дію.");
      const date = now();
      const ok = await rpc("save_attendance_day", {
        p_month_key: dateKey(date).slice(0, 7),
        p_day: date.getDate(),
        p_role: role,
        p_check_in: times.checkIn,
        p_break_start: times.breakStart,
        p_break_end: times.breakEnd,
        p_check_out: times.checkOut
      });
      if (revision !== generation) return;
      if (ok !== true) throw new Error("Час не збережено. Перевірте значення й спробуйте ще раз.");
      dialog.close();
      await refresh();
      if (revision !== generation) return;
      container.querySelector(`[data-attendance-edit="${role}"]`)?.focus({ preventScroll: true });
      setMessage("attendance", `${row.label}: час збережено.`);
    });
  }
  function readGarbageWorker() {
    try {
      return document.defaultView?.localStorage.getItem(garbageWorkerKey) ?? "";
    } catch {
      return "";
    }
  }
  function rememberGarbageWorker(worker) {
    try {
      const storage = document.defaultView?.localStorage;
      if (worker) storage?.setItem(garbageWorkerKey, worker);
    } catch (error) {
      warn("dashboard garbage worker storage failed", error);
    }
  }
  const maskTime = (event) => {
    const input = event.target;
    if (!input?.matches?.("[data-time-mask]")) return;
    const masked = formatTimeMaskValue(input.value);
    if (masked !== input.value) input.value = masked;
  };
  container.addEventListener("input", maskTime);
  dialog.addEventListener("input", maskTime);
  dialog.addEventListener("click", (event) => {
    const button = event.target?.closest("[data-time-now]");
    if (!button) return;
    const input = dialog.querySelector(`input[name="${button.dataset.timeNow}"]`);
    if (!input) return;
    input.value = clockTime(now());
    input.focus();
  });
  container.addEventListener("click", (event) => {
    const button = event.target?.closest("button");
    if (!button || pending) return;
    const { attendanceAction, attendanceEdit, role, worksView: nextView, ticketEdit, ticketAssign, ticketReassign, ticketStart, ticketDone, ticketUndo } = button.dataset;
    if (attendanceAction && role && attendanceFields.includes(attendanceAction) && Object.hasOwn(roles, role)) {
      void run("attendance", async (current) => {
        await ensureSameDay("День змінився. Перевірте табель і повторіть дію.");
        const date = now();
        const ok = await rpc("mark_dashboard_attendance", {
          p_month_key: dateKey(date).slice(0, 7),
          p_day: date.getDate(),
          p_role: role,
          p_action: attendanceAction,
          p_time: clockTime(date)
        });
        if (!current()) return;
        await refresh();
        if (!current()) return;
        const next = container.querySelector(`[data-attendance-action][data-role="${role}"]`) ?? container.querySelector("#home-card-attendance [data-dashboard-go]");
        next?.focus();
        if (!ok) throw new Error("Відмітку не внесено. Перевірте поточний стан і час у табелі.");
        setMessage("attendance", "Відмітку збережено.");
      });
    } else if (attendanceEdit && Object.hasOwn(roles, attendanceEdit)) {
      openAttendanceEdit(attendanceEdit);
    } else if (button.hasAttribute("data-garbage-edit")) {
      const form = container.querySelector("[data-dashboard-garbage]");
      if (form) {
        form.hidden = false;
        button.hidden = true;
        button.setAttribute("aria-expanded", "true");
        form.querySelector("input")?.focus();
      }
    } else if (button.hasAttribute("data-garbage-cancel")) {
      const form = container.querySelector("[data-dashboard-garbage]");
      const edit = container.querySelector("[data-garbage-edit]");
      if (form) {
        form.reset();
        form.hidden = true;
      }
      if (edit) {
        edit.hidden = false;
        edit.setAttribute("aria-expanded", "false");
        edit.focus();
      }
      setMessage("garbage", "");
    } else if (button.hasAttribute("data-dashboard-issue")) openIssue();
    else if (button.hasAttribute("data-dashboard-ticket")) void showTickets(true);
    else if (button.hasAttribute("data-tickets-retry")) void showTickets(false);
    else if (nextView === "active" || nextView === "done") {
      if (nextView === worksView) return;
      worksView = nextView;
      viewChanged();
    } else if (ticketEdit && credentials) {
      const ticket = tickets?.find((entry) => entry.id === ticketEdit);
      if (ticket) openTicketEdit(ticket);
    } else if ((ticketAssign || ticketReassign) && credentials) {
      const ticket = tickets?.find((entry) => entry.id === (ticketAssign ?? ticketReassign));
      if (ticket) openAssignment(ticket);
    } else if (ticketStart && credentials) {
      void run("works", () => updateTicket(ticketStart, null, true));
    } else if (ticketDone && credentials) {
      const auth = credentials;
      void run("works", async (current) => {
        if (closeAttempt?.ticketId !== ticketDone) closeAttempt = { ticketId: ticketDone, closeId: crypto.randomUUID() };
        const operation = closeAttempt;
        const result = await rpc("close_dashboard_ticket", {
          ...auth,
          p_id: ticketDone,
          p_close_id: operation.closeId
        });
        if (!current()) return;
        if (result?.status === "unauthorized") rejectCredentials();
        if (result?.status !== "closed" && result?.status !== "unavailable") throw new Error("Не вдалося закрити заявку. Спробуйте ще раз.");
        closeAttempt = null;
        if (result.status === "unavailable") {
          const list = await ticketList(auth);
          if (!current()) return;
          if (!Array.isArray(list)) rejectCredentials();
          tickets = list;
          viewChanged();
          throw new Error("Заявка вже змінилася. Список оновлено.");
        }
        tickets = tickets?.filter((ticket) => ticket.id !== ticketDone) ?? null;
        clearUndo();
        const remaining = Date.parse(result.expires_at ?? "") - Date.now();
        if (remaining > 0) {
          undoClose = operation;
          undoTimer = setTimeout(clearUndo, Math.min(remaining, 3e4));
        }
        viewChanged();
        const next = container.querySelector("[data-ticket-undo]") ?? container.querySelector('[data-works-view="active"]');
        next?.focus({ preventScroll: true });
        void refresh().then(() => {
          if (current() && !undoClose && !tickets?.some((ticket) => ticket.id === ticketDone)) {
            setMessage("works", "Заявку перенесено у виконані.");
          }
        }).catch((error) => warn("dashboard refresh after closing ticket failed", error));
      });
    } else if (ticketUndo && credentials && undoClose?.closeId === ticketUndo) {
      const auth = credentials;
      const operation = undoClose;
      void run("works", async (current) => {
        const result = await rpc("undo_dashboard_ticket_close", {
          ...auth,
          p_id: operation.ticketId,
          p_close_id: operation.closeId
        });
        if (!current()) return;
        if (result === "unauthorized") rejectCredentials();
        if (result !== "restored") {
          clearUndo();
          throw new Error(result === "expired" ? "Час на скасування минув." : "Запис змінився. Закриття вже не можна скасувати.");
        }
        const list = await ticketList(auth);
        if (!current()) return;
        if (!Array.isArray(list)) rejectCredentials();
        clearUndo();
        tickets = list;
        worksView = "active";
        await refresh();
        if (!current()) return;
        container.querySelector('[data-works-view="active"]')?.focus({ preventScroll: true });
        setMessage("works", "Заявку повернуто до відкритих.");
      }, "Скасовую закриття…");
    }
  });
  container.addEventListener("submit", (event) => {
    const form = event.target;
    if (!form.matches("[data-dashboard-garbage]")) return;
    event.preventDefault();
    if (pending) return;
    const values = new FormData(form);
    const binsText = String(values.get("bins") ?? "").trim();
    const bins = binsText ? Number(binsText) : 0;
    const plastic = values.has("plastic");
    const glass = values.has("glass");
    const timeText = String(values.get("time") ?? "").trim();
    const workerValue = String(values.get("worker") ?? "");
    const worker = isGarbageWorker(workerValue) ? workerValue : "";
    if (!Number.isInteger(bins) || bins < 0 || bins > 999) {
      setMessage("garbage", "Вкажіть кількість баків — ціле число від 0 до 999.", true);
      form.querySelector('input[name="bins"]')?.focus();
      return;
    }
    if (bins === 0 && !plastic && !glass) {
      setMessage("garbage", "Вкажіть кількість баків або позначте пластик чи скло.", true);
      form.querySelector('input[name="bins"]')?.focus();
      return;
    }
    if (timeText && !isCompleteTimeValue(timeText)) {
      setMessage("garbage", TIME_FORMAT_ERROR, true);
      form.querySelector('input[name="time"]')?.focus();
      return;
    }
    void run("garbage", async (current) => {
      await ensureSameDay("День змінився. Перевірте дату й повторіть запис.");
      const date = now();
      const time = timeText || clockTime(date);
      const ok = await rpc("save_dashboard_garbage", {
        p_month_key: getGarbageMonth(),
        p_day: twoDigits(date.getDate()),
        p_bins: bins,
        p_time: time,
        p_worker: worker,
        p_plastic: plastic,
        p_glass: glass
      });
      if (!current()) return;
      if (ok !== true) throw new Error("Не вдалося зберегти запис про вивіз сміття.");
      rememberGarbageWorker(worker);
      await refresh();
      if (!current()) return;
      container.querySelector("[data-garbage-edit]")?.focus();
      setMessage("garbage", "Запис про вивіз сміття збережено.");
    });
  });
  async function reloadTickets() {
    if (pending) return;
    const revision = generation;
    const previousTickets = tickets;
    try {
      const auth = await ensureCredentials();
      const list = await ticketList(auth);
      if (revision !== generation || credentials !== auth || pending || tickets !== previousTickets) return;
      if (!Array.isArray(list)) throw new Error("list_dashboard_tickets rejected");
      tickets = list;
      ticketsFailed = false;
    } catch (error) {
      if (revision !== generation) return;
      if (tickets === null) ticketsFailed = true;
      warn("dashboard tickets refresh failed", error instanceof Error ? error.message : error?.code);
    }
  }
  return {
    get tickets() {
      return tickets;
    },
    get ticketsFailed() {
      return ticketsFailed;
    },
    get lastGarbageWorker() {
      return readGarbageWorker();
    },
    get worksView() {
      return worksView;
    },
    get undoClose() {
      return undoClose;
    },
    reloadTickets
  };
}
export {
  attendanceTimesError,
  bindDashboardActions
};
