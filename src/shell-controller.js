// Згенеровано з src/shell-controller.ts (scripts/build-js-fallback.mjs). Не редагувати вручну.
import { isUuid } from "./app-security.js";
import { isShellTabName, ShellStore, TAB_SRC } from "./shell-state.js";
import {
  DEFAULT_SECTION,
  defaultSectionFor,
  isMobilePrimarySection,
  isSectionFocus,
  isShellSection,
  sectionForModulePage,
  sectionModule
} from "./shell-nav.js";
const SECTION_STORAGE_KEY = "shell_section";
function createShellController(deps) {
  const doc = deps.document;
  const win = deps.window;
  const store = deps.store ?? new ShellStore();
  let currentSection = DEFAULT_SECTION;
  const lastModuleSection = { journal: defaultSectionFor("journal"), sklad: defaultSectionFor("sklad") };
  const frameReady = {};
  const pendingSection = {};
  function requireElement(id) {
    const element = doc.getElementById(id);
    if (!element) throw new Error(`Missing shell element: ${id}`);
    return element;
  }
  function start() {
    requireElement("shell-main").style.display = "flex";
    showSection(restoreSection());
  }
  function frameFor(name) {
    return doc.getElementById("frame-" + name);
  }
  function restoreSection() {
    try {
      const saved = win.sessionStorage?.getItem(SECTION_STORAGE_KEY);
      if (isShellSection(saved)) return saved;
    } catch {
    }
    return currentSection;
  }
  function rememberSection(section) {
    try {
      win.sessionStorage?.setItem(SECTION_STORAGE_KEY, section);
    } catch {
    }
  }
  function syncModuleLoader(finished) {
    const module = sectionModule(currentSection);
    if (module && store.isTabLoaded(module) && !frameReady[module]) deps.moduleLoader?.show(module);
    else deps.moduleLoader?.hide(finished);
  }
  function loadTab(name, section = lastModuleSection[name], focus, query) {
    const frame = frameFor(name);
    if (!frame) return;
    const navigation = { section, ...focus ? { focus } : {}, ...query ? { query } : {} };
    if (!store.isTabLoaded(name)) {
      const urlFocus = query ? void 0 : focus;
      if (query) pendingSection[name] = navigation;
      const params = [
        section === defaultSectionFor(name) && !urlFocus ? "" : `&section=${encodeURIComponent(section)}`,
        urlFocus ? `&focus=${encodeURIComponent(urlFocus)}` : ""
      ].join("");
      frame.src = `${TAB_SRC[name]}${params}`;
      store.markTabLoaded(name);
      return;
    }
    if (!frameReady[name]) {
      pendingSection[name] = navigation;
      return;
    }
    frame.contentWindow?.postMessage({ type: "osbb:navigate", ...navigation }, win.location.origin);
  }
  function bindShellControls() {
    win.addEventListener("message", (event) => {
      if (event.origin !== win.location.origin) return;
      const fromShellFrame = [...doc.querySelectorAll("#shell-frames iframe")].some((frame) => frame.contentWindow === event.source);
      if (!fromShellFrame) return;
      if (event.data?.type === "osbb:section-changed") {
        const sourceFrame = [...doc.querySelectorAll("#shell-frames iframe")].find((frame) => frame.contentWindow === event.source);
        const module = sourceFrame?.id === "frame-journal" ? "journal" : sourceFrame?.id === "frame-sklad" ? "sklad" : null;
        const section = module ? sectionForModulePage(module, event.data.section) : null;
        if (module && section) {
          lastModuleSection[module] = section;
          if (sectionModule(currentSection) === module && section !== currentSection) {
            currentSection = section;
            rememberSection(section);
            renderNavState();
          }
        }
      }
    });
    doc.querySelectorAll("#shell-frames iframe").forEach((frame) => {
      frame.addEventListener("load", () => {
        const module = frame.id === "frame-journal" ? "journal" : frame.id === "frame-sklad" ? "sklad" : null;
        if (module && frame.src) {
          frameReady[module] = true;
          const pending = pendingSection[module];
          delete pendingSection[module];
          if (pending) frame.contentWindow?.postMessage({ type: "osbb:navigate", ...pending }, win.location.origin);
          syncModuleLoader(true);
        }
      });
    });
    doc.querySelectorAll("[data-shell-tab]").forEach((button) => {
      button.addEventListener("click", () => {
        if (isShellTabName(button.dataset.shellTab)) switchTab(button.dataset.shellTab);
      });
    });
    doc.querySelectorAll("[data-shell-section]").forEach((button) => {
      button.addEventListener("click", () => {
        const section = button.dataset.shellSection;
        if (isShellSection(section)) showSection(section);
      });
    });
    doc.querySelectorAll("[data-shell-more]").forEach((button) => {
      button.addEventListener("click", () => setMoreSheetOpen(!isMoreSheetOpen()));
    });
    doc.querySelectorAll("[data-shell-more-close]").forEach((button) => {
      button.addEventListener("click", () => setMoreSheetOpen(false));
    });
    doc.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && isMoreSheetOpen()) setMoreSheetOpen(false);
    });
  }
  function isMoreSheetOpen() {
    const sheet = doc.getElementById("shell-more-sheet");
    return Boolean(sheet && !sheet.hidden);
  }
  function setMoreSheetOpen(open) {
    const sheet = doc.getElementById("shell-more-sheet");
    if (!sheet) return;
    sheet.hidden = !open;
    doc.querySelectorAll("[data-shell-more]").forEach((button) => button.setAttribute("aria-expanded", String(open)));
    if (open) sheet.querySelector("[data-shell-section], a")?.focus();
  }
  function renderNavState() {
    doc.querySelectorAll("[data-shell-section]").forEach((button) => {
      const active = button.dataset.shellSection === currentSection;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    const inMore = !isMobilePrimarySection(currentSection);
    doc.querySelectorAll("[data-shell-more]").forEach((button) => button.classList.toggle("active", inMore));
  }
  function showSection(section, focus, query) {
    if (!isShellSection(section)) return;
    let target = isSectionFocus(section, focus) ? focus : void 0;
    const payload = target === "search" ? query?.trim().slice(0, 160) : target === "work" && isUuid(query) ? query : void 0;
    if ((target === "search" || target === "work") && !payload) target = void 0;
    const module = sectionModule(section);
    currentSection = section;
    rememberSection(section);
    setMoreSheetOpen(false);
    const home = doc.getElementById("shell-home");
    if (home) home.hidden = module !== null;
    doc.querySelectorAll("#shell-frames iframe").forEach((f) => f.classList.remove("active"));
    if (module) {
      lastModuleSection[module] = section;
      loadTab(module, section, target, payload);
      frameFor(module)?.classList.add("active");
    }
    syncModuleLoader(false);
    renderNavState();
    deps.onSectionShown?.(section);
  }
  function switchTab(name) {
    if (!isShellTabName(name)) return;
    showSection(lastModuleSection[name]);
  }
  return {
    bind: bindShellControls,
    start,
    switchTab,
    showSection,
    getSection: () => currentSection
  };
}
export {
  createShellController
};
