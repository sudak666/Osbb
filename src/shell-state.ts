export type ShellTabName = 'journal' | 'sklad';

export const TAB_SRC: Record<ShellTabName, string> = {
    journal: 'osbb/index.html?embed=1',
    sklad: 'sklad/index.html?embed=1',
};

export interface ShellStateSnapshot {
    loadedTabs: Readonly<Partial<Record<ShellTabName, boolean>>>;
}

/** Які модулі вже завантажені в iframe (лениве завантаження). PIN прибрано в грудні 2026. */
export class ShellStore {
    #loadedTabs: Partial<Record<ShellTabName, boolean>> = {};

    isTabLoaded(name: ShellTabName): boolean {
        return isShellTabName(name) && Boolean(this.#loadedTabs[name]);
    }

    markTabLoaded(name: ShellTabName): void {
        if (isShellTabName(name)) this.#loadedTabs[name] = true;
    }

    snapshot(): ShellStateSnapshot {
        return { loadedTabs: { ...this.#loadedTabs } };
    }
}

export function isShellTabName(name: string | undefined): name is ShellTabName {
    return name === 'journal' || name === 'sklad';
}
