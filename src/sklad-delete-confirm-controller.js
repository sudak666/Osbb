// Згенеровано з src/sklad-delete-confirm-controller.ts (scripts/build-js-fallback.mjs). Не редагувати вручну.
import { PIN_FREE_ATTEMPT } from "./pin-free.js";
const FAILURE_MESSAGES = {
  bad_pin: "Не вдалося видалити, спробуйте ще",
  negative_stock: "Видалення призведе до від’ємного залишку",
  not_found: "Запис не знайдено",
  network: "Помилка мережі, спробуйте ще"
};
function createSkladDeleteConfirmController(deps) {
  const doc = deps.document;
  const warn = deps.warn ?? console.warn.bind(console);
  let pending = null;
  let busy = false;
  async function run(action) {
    if (busy) return false;
    busy = true;
    let result;
    try {
      result = await action(PIN_FREE_ATTEMPT);
    } catch (caught) {
      warn("delete action failed", caught);
      result = { ok: false, reason: "network" };
    } finally {
      busy = false;
    }
    if (!result || result.ok) return true;
    const reason = result.reason ?? "network";
    deps.toast(FAILURE_MESSAGES[reason] ?? FAILURE_MESSAGES.network, "error");
    return false;
  }
  function confirm(title, action, details = "") {
    pending = action;
    const titleElement = doc.getElementById("delConfirmTitle");
    if (titleElement) titleElement.textContent = title;
    const detailsElement = doc.getElementById("delConfirmCopy");
    if (detailsElement) {
      detailsElement.textContent = details;
      detailsElement.hidden = !details;
    }
    deps.openModal("delConfirmModal");
  }
  async function accept() {
    const action = pending;
    if (!action || busy) return;
    pending = null;
    deps.closeModal("delConfirmModal");
    await run(action);
  }
  function cancel(event) {
    const modal = doc.getElementById("delConfirmModal");
    if (event && event.target !== modal) return;
    pending = null;
    deps.closeModal("delConfirmModal");
  }
  return { run, confirm, accept, cancel };
}
export {
  createSkladDeleteConfirmController
};
