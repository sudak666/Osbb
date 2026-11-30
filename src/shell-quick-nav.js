// Згенеровано з src/shell-quick-nav.ts (scripts/build-js-fallback.mjs). Не редагувати вручну.
import { SHELL_SECTIONS, isShellSection } from "./shell-nav.js";
function bindShellQuickNav(dialog, navigate) {
  const doc = dialog.ownerDocument;
  const input = dialog.querySelector("[data-quick-nav-query]");
  const list = dialog.querySelector("[data-quick-nav-results]");
  const entries = [
    ...Object.keys(SHELL_SECTIONS).filter(isShellSection).map((section) => ({ section, ...SHELL_SECTIONS[section] })),
    { section: "completed-work", label: "Журнал ліфтера", icon: "elevator", focus: "elevator" }
  ];
  const searches = [
    { section: "items", label: "Шукати в товарах", icon: "inventory_2", focus: "search" },
    { section: "completed-work", label: "Шукати в роботах за вибраний місяць", icon: "task_alt", focus: "search" }
  ];
  const buttons = [...entries, ...searches].map(({ section, label, icon, focus }) => {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "shell-quick-option md-state-layer";
    const glyph = doc.createElement("span");
    glyph.className = "material-symbols-rounded";
    glyph.setAttribute("aria-hidden", "true");
    glyph.textContent = icon;
    button.append(glyph, label);
    button.addEventListener("click", () => {
      dialog.close();
      navigate(section, focus, focus === "search" ? input.value.trim() : void 0);
    });
    return button;
  });
  list.append(...buttons);
  function filter() {
    const query = input.value.trim().toLocaleLowerCase("uk-UA");
    const terms = query.split(/\s+/);
    entries.forEach(({ section, label }, index) => {
      const text = (label + (SHELL_SECTIONS[section].module === "sklad" ? " склад" : "")).toLocaleLowerCase("uk-UA");
      buttons[index].hidden = !terms.every((term) => text.includes(term));
    });
    searches.forEach((_, index) => {
      buttons[entries.length + index].hidden = !query;
    });
  }
  function open() {
    const main = doc.getElementById("shell-main");
    if (!main?.getClientRects().length || dialog.open) return false;
    if (doc.querySelector("#shell-report:not([hidden]), #shell-more-sheet:not([hidden]), #shell-settings:not([hidden]), #app-splash:not([hidden]), .home-dialog[open]")) return false;
    input.value = "";
    filter();
    dialog.showModal();
    return true;
  }
  function handleShortcut(event) {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey)) return;
    if (event.code !== "KeyK" && event.key.toLowerCase() !== "k") return;
    const target = event.target;
    const source = event.currentTarget;
    if (target?.isContentEditable || target?.closest?.("input, textarea, select")) return;
    if (source !== doc) {
      if (!source.defaultView?.frameElement?.classList.contains("active")) return;
      const modalOpen = [...source.querySelectorAll('[aria-modal="true"]')].some((el) => el.getClientRects().length > 0 && source.defaultView?.getComputedStyle(el).visibility === "visible");
      if (modalOpen) return;
    }
    if (open()) event.preventDefault();
  }
  doc.addEventListener("keydown", handleShortcut);
  doc.querySelectorAll("#shell-frames iframe").forEach((frame) => {
    frame.addEventListener("load", () => frame.contentDocument?.addEventListener("keydown", handleShortcut));
  });
  doc.addEventListener("click", (event) => {
    if (event.target?.closest("[data-quick-nav-open]")) open();
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog || event.target?.closest("[data-quick-nav-close]")) dialog.close();
  });
  input.addEventListener("input", filter);
  dialog.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      dialog.close();
      return;
    }
    const visible = buttons.filter((button) => !button.hidden);
    if (event.key === "Enter" && event.target === input) {
      event.preventDefault();
      visible[0]?.click();
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const index = visible.findIndex((button) => button === event.target);
      if (index < 0 && event.target !== input) return;
      event.preventDefault();
      if (event.key === "ArrowDown") visible[Math.min(index + 1, visible.length - 1)]?.focus();
      else (visible[index - 1] ?? input).focus();
    }
  });
}
export {
  bindShellQuickNav
};
