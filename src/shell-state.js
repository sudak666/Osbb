// Згенеровано з src/shell-state.ts (scripts/build-js-fallback.mjs). Не редагувати вручну.
const TAB_SRC = {
  journal: "osbb/index.html?embed=1",
  sklad: "sklad/index.html?embed=1"
};
class ShellStore {
  #loadedTabs = {};
  isTabLoaded(name) {
    return isShellTabName(name) && Boolean(this.#loadedTabs[name]);
  }
  markTabLoaded(name) {
    if (isShellTabName(name)) this.#loadedTabs[name] = true;
  }
  snapshot() {
    return { loadedTabs: { ...this.#loadedTabs } };
  }
}
function isShellTabName(name) {
  return name === "journal" || name === "sklad";
}
export {
  ShellStore,
  TAB_SRC,
  isShellTabName
};
