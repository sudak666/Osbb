// Згенеровано з src/osbb-confirm-modal-controller.ts (scripts/build-js-fallback.mjs). Не редагувати вручну.
const FOCUSABLE_SELECTOR = 'button:not([disabled]),[tabindex]:not([tabindex="-1"])';
function createOsbbConfirmModalController(deps) {
  const doc = deps.document;
  const requestFrame = deps.requestAnimationFrame ?? window.requestAnimationFrame.bind(window);
  let callback = null;
  let focusReturn = null;
  const element = (id) => doc.getElementById(id);
  const modal = () => element("confirm-modal");
  const setText = (id, value) => {
    const target = element(id);
    if (target) target.textContent = value;
  };
  const isOpen = () => modal()?.style.display === "flex";
  function hide() {
    const overlay = modal();
    if (overlay) overlay.style.display = "none";
    const opener = focusReturn;
    focusReturn = null;
    if (opener && doc.contains(opener) && "focus" in opener) opener.focus({ preventScroll: true });
  }
  function show(nextCallback, options) {
    callback = nextCallback;
    const danger = options.danger !== false;
    setText("confirm-modal-title", options.title);
    setText("confirm-modal-sub", options.subtitle || "");
    element("confirm-modal-sub")?.toggleAttribute("hidden", !options.subtitle);
    const icon = element("confirm-modal-icon");
    if (icon) icon.textContent = danger ? "delete" : "help";
    icon?.closest(".confirm-modal-icon-wrap")?.classList.toggle("is-danger", danger);
    const ok = element("confirm-modal-ok");
    if (ok) {
      ok.textContent = options.confirmLabel || (danger ? "Видалити" : "Так");
      ok.classList.toggle("is-danger", danger);
    }
    focusReturn = doc.activeElement;
    const overlay = modal();
    if (overlay) overlay.style.display = "flex";
    requestFrame(() => element("confirm-modal-cancel")?.focus({ preventScroll: true }));
  }
  function cancel() {
    callback = null;
    hide();
  }
  async function confirm() {
    const pending = callback;
    if (!pending) return;
    callback = null;
    hide();
    await pending();
  }
  function handleKeydown(event) {
    if (!isOpen()) return;
    if (event.key === "Escape") {
      event.preventDefault();
      cancel();
      return;
    }
    if (event.key !== "Tab") return;
    const dialog = modal()?.querySelector('[role="alertdialog"]');
    if (!dialog) return;
    const focusables = [...dialog.querySelectorAll(FOCUSABLE_SELECTOR)];
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && doc.activeElement === first) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    } else if (!event.shiftKey && doc.activeElement === last) {
      event.preventDefault();
      first.focus({ preventScroll: true });
    }
  }
  return { show, confirm, cancel, handleKeydown, isOpen };
}
export {
  createOsbbConfirmModalController
};
