// Згенеровано з src/sklad-item-crud-controller.ts (scripts/build-js-fallback.mjs). Не редагувати вручну.
import { isUuid } from "./app-security.js";
import { parseOptionalPrice } from "./sklad-pricing.js";
import { normalizeSearchText, validateItemFields } from "./sklad-domain.js";
import { parseMinQuantity } from "./sklad-purchasing.js";
const creationKey = "sklad_pending_item_creation";
function createSkladItemCrudController(options) {
  const {
    db,
    document,
    categories,
    getItems,
    findItem,
    refreshSelect,
    openModal,
    closeModal,
    setButtonLoading,
    loadItems,
    loadReceipts = async () => {
    },
    syncSupplierTags = () => {
    },
    populateSelects,
    renderLowStock,
    requestDeletePin,
    runDeleteRpc,
    toast
  } = options;
  let editingId = null;
  let deletingId = null;
  let pendingCreation = readCreationAttempt();
  let creating = false;
  function creationError({ p_name, p_category, p_unit, p_quantity, p_price_unit, p_supplier, p_is_internal }) {
    if ([p_name, p_category, p_unit, p_supplier].some((value) => typeof value !== "string") || typeof p_is_internal !== "boolean") {
      return "Перевірте дані товару.";
    }
    return validateItemFields({ name: p_name, category: p_category, unit: p_unit }, categories) || (!Number.isFinite(p_quantity) || p_quantity < 0 || p_quantity > 1e9 ? "Вкажіть коректний початковий залишок." : null) || (p_price_unit !== null && (!Number.isFinite(p_price_unit) || p_price_unit <= 0 || p_price_unit > 1e9) ? "Вкажіть коректну ціну закупівлі." : null);
  }
  function readCreationAttempt() {
    try {
      const raw = document.defaultView?.sessionStorage.getItem(creationKey);
      const saved = JSON.parse(raw ?? "null");
      return saved && isUuid(saved.id) && saved.draft && !creationError(saved.draft) ? saved : null;
    } catch (error) {
      console.warn("item creation restore failed", error);
      return null;
    }
  }
  function rememberCreation(attempt) {
    pendingCreation = attempt;
    try {
      const storage = document.defaultView?.sessionStorage;
      if (attempt) storage?.setItem(creationKey, JSON.stringify(attempt));
      else storage?.removeItem(creationKey);
    } catch (error) {
      console.warn("item creation storage failed", error);
    }
  }
  function renderPendingCreation() {
    const row = document.getElementById("pending-item-creation");
    if (!row) return;
    row.hidden = !pendingCreation;
    if (!pendingCreation) return;
    const { p_name, p_quantity, p_unit } = pendingCreation.draft;
    row.querySelector("[data-pending-movement-summary]").textContent = `${p_name} · ${p_quantity} ${p_unit}`;
  }
  function newItemInput(id) {
    return document.getElementById(id);
  }
  function readCreationForm() {
    return {
      p_name: newItemInput("newName").value.trim(),
      p_category: newItemInput("newCat").value,
      p_unit: newItemInput("newUnit").value.trim() || "шт",
      p_quantity: Number(newItemInput("newQty").value),
      p_price_unit: parseOptionalPrice(newItemInput("newPrice").value),
      p_supplier: newItemInput("newItemSupplier").value.trim(),
      p_is_internal: newItemInput("newInternal").checked
    };
  }
  function resetCreationForm() {
    for (const id of ["newName", "newUnit", "newQty", "newPrice", "newItemSupplier"]) newItemInput(id).value = "";
    syncSupplierTags("newItemSupplier", "");
    const matches = document.getElementById("newNameMatches");
    if (matches) {
      matches.style.display = "none";
      matches.replaceChildren();
    }
    newItemInput("newInternal").checked = false;
  }
  async function saveCreation(attempt, button) {
    if (creating) return;
    const done = setButtonLoading(button, "Зберігаю…");
    if (!done) return;
    creating = true;
    rememberCreation(attempt);
    try {
      const { data, error } = await db.rpc("create_inventory_item", { ...attempt.draft, p_client_request_id: attempt.id });
      if (error || typeof data !== "number" || !Number.isFinite(data) || data <= 0) {
        if (error && /^(22...|23...|42...|P0001|PGRST202)$/.test(error.code ?? "")) {
          rememberCreation(null);
          return toast("Створення товару відхилено. Перевірте дані та спробуйте ще раз.", "error");
        }
        return toast("Результат створення ще невідомий. Повторіть незавершену операцію.", "error");
      }
      rememberCreation(null);
      if (JSON.stringify(readCreationForm()) === JSON.stringify(attempt.draft)) resetCreationForm();
      toast(`«${attempt.draft.p_name}» додано!`, "success");
      await loadItems();
      populateSelects();
      renderLowStock();
      if (attempt.draft.p_quantity > 0) await loadReceipts();
    } catch (error) {
      console.warn("item creation failed", error);
      if (pendingCreation) toast("Результат створення ще невідомий. Повторіть незавершену операцію.", "error");
    } finally {
      creating = false;
      done();
      renderPendingCreation();
    }
  }
  async function createItem(button) {
    const draft = readCreationForm();
    const invalid = creationError(draft);
    if (invalid) return toast(invalid, "error");
    if (pendingCreation && JSON.stringify(pendingCreation.draft) !== JSON.stringify(draft)) {
      return toast("Спочатку повторіть незавершене створення товару.", "error");
    }
    await saveCreation(pendingCreation ?? { id: crypto.randomUUID(), draft }, button);
  }
  async function resumeCreation(button) {
    if (pendingCreation) await saveCreation(pendingCreation, button);
  }
  function openEdit(id) {
    const item = findItem(id, "редагування");
    if (!item) return;
    editingId = Number(item.id);
    document.getElementById("editItemName").value = item.name || "";
    document.getElementById("editItemCategory").value = categories[item.category] ? item.category : "Інше";
    document.getElementById("editItemUnit").value = item.unit || "шт";
    const minInput = document.getElementById("editItemMin");
    if (minInput) minInput.value = item.min_quantity === null || item.min_quantity === void 0 ? "" : String(item.min_quantity);
    refreshSelect(document.getElementById("editItemCategory"));
    openModal("editItemModal");
  }
  async function saveEdit(button) {
    const item = findItem(editingId, "редагування");
    if (!item) return closeModal("editItemModal");
    const name = document.getElementById("editItemName").value.trim();
    const category = document.getElementById("editItemCategory").value;
    const unit = document.getElementById("editItemUnit").value.trim() || "шт";
    const invalid = validateItemFields({ name, category, unit }, categories);
    if (invalid) return toast(invalid, "error");
    const minInput = document.getElementById("editItemMin");
    const minQuantity = minInput ? parseMinQuantity(minInput.value) : void 0;
    if (minQuantity === "invalid") return toast("Мінімальний залишок — це число, наприклад 5 або 2,5", "error");
    const duplicate = getItems().find((candidate) => Number(candidate.id) !== Number(item.id) && normalizeSearchText(candidate.name) === normalizeSearchText(name));
    if (duplicate) return toast("Товар з такою назвою вже існує", "error");
    const done = setButtonLoading(button, "Зберігаю…");
    if (!done) return;
    try {
      const payload = { name, category, unit };
      if (minQuantity !== void 0) payload.min_quantity = minQuantity;
      const { error } = await db.from("inventory_items").update(payload).eq("id", item.id);
      if (error) return toast("Не вдалося зберегти: " + error.message, "error");
      editingId = null;
      closeModal("editItemModal");
      await loadItems();
      populateSelects();
      renderLowStock();
      toast("Дані товару оновлено", "success");
    } catch (error) {
      console.error("item update failed", error);
      toast("Не вдалося оновити товар", "error");
    } finally {
      done();
    }
  }
  function openDelete(id) {
    const item = findItem(id, "видалення");
    if (!item) return;
    deletingId = id;
    document.getElementById("delItemName").textContent = `«${item.name}»`;
    openModal("delModal");
  }
  async function confirmDelete() {
    if (!deletingId) return;
    const id = deletingId;
    closeModal("delModal");
    requestDeletePin("PIN для видалення товару", async (pin) => {
      const result = await runDeleteRpc("delete_inventory_item", { p_item_id: id, attempt: pin });
      if (result.ok) {
        toast("Товар видалено", "info");
        deletingId = null;
        await loadItems();
      }
      return result;
    });
  }
  renderPendingCreation();
  return { confirmDelete, createItem, openDelete, openEdit, resumeCreation, saveEdit };
}
export {
  createSkladItemCrudController
};
