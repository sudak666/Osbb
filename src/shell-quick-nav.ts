import { SHELL_SECTIONS, isShellSection, type ShellSection } from './shell-nav.ts';

export function bindShellQuickNav(dialog: HTMLDialogElement, navigate: (section: ShellSection, focus?: string) => void) {
    const doc = dialog.ownerDocument;
    const input = dialog.querySelector<HTMLInputElement>('[data-quick-nav-query]')!;
    const list = dialog.querySelector<HTMLElement>('[data-quick-nav-results]')!;
    const empty = dialog.querySelector<HTMLElement>('[data-quick-nav-empty]')!;
    const entries: { section: ShellSection; label: string; icon: string; focus?: string }[] = [
        ...Object.keys(SHELL_SECTIONS).filter(isShellSection).map((section) => ({ section, ...SHELL_SECTIONS[section] })),
        { section: 'completed-work', label: 'Журнал ліфтера', icon: 'elevator', focus: 'elevator' },
    ];
    const buttons = entries.map(({ section, label, icon, focus }) => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'shell-quick-option md-state-layer';
        const glyph = doc.createElement('span');
        glyph.className = 'material-symbols-rounded';
        glyph.setAttribute('aria-hidden', 'true');
        glyph.textContent = icon;
        button.append(glyph, label);
        button.addEventListener('click', () => {
            dialog.close();
            navigate(section, focus);
        });
        return button;
    });
    list.append(...buttons);

    function filter(): void {
        const terms = input.value.trim().toLocaleLowerCase('uk-UA').split(/\s+/);
        buttons.forEach((button, index) => {
            const { section, label } = entries[index];
            const text = (label + (SHELL_SECTIONS[section].module === 'sklad' ? ' склад' : '')).toLocaleLowerCase('uk-UA');
            button.hidden = !terms.every((term) => text.includes(term));
        });
        empty.hidden = buttons.some((button) => !button.hidden);
    }

    function open(): boolean {
        const main = doc.getElementById('shell-main');
        if (!main?.getClientRects().length || dialog.open) return false;
        if (doc.querySelector('#shell-report:not([hidden]), #shell-more-sheet:not([hidden]), #shell-settings:not([hidden]), #app-splash:not([hidden])')) return false;
        input.value = '';
        filter();
        dialog.showModal();
        return true;
    }

    function handleShortcut(event: KeyboardEvent): void {
        if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey)) return;
        if (event.code !== 'KeyK' && event.key.toLowerCase() !== 'k') return;
        const target = event.target as HTMLElement | null;
        const source = event.currentTarget as Document;
        if (target?.isContentEditable || target?.closest?.('input, textarea, select')) return;
        if (source !== doc) {
            if (!source.defaultView?.frameElement?.classList.contains('active')) return;
            const modalOpen = [...source.querySelectorAll('[aria-modal="true"]')].some((el) =>
                el.getClientRects().length > 0 && source.defaultView?.getComputedStyle(el).visibility === 'visible');
            if (modalOpen) return;
        }
        if (open()) event.preventDefault();
    }

    doc.addEventListener('keydown', handleShortcut);
    doc.querySelectorAll<HTMLIFrameElement>('#shell-frames iframe').forEach((frame) => {
        frame.addEventListener('load', () => frame.contentDocument?.addEventListener('keydown', handleShortcut));
    });
    doc.addEventListener('click', (event) => {
        if ((event.target as Element | null)?.closest('[data-quick-nav-open]')) open();
    });
    dialog.addEventListener('click', (event) => {
        if (event.target === dialog || (event.target as Element | null)?.closest('[data-quick-nav-close]')) dialog.close();
    });
    input.addEventListener('input', filter);
    dialog.addEventListener('keydown', (event) => {
        if (event.isComposing) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            dialog.close();
            return;
        }
        const visible = buttons.filter((button) => !button.hidden);
        if (event.key === 'Enter' && event.target === input) {
            event.preventDefault();
            visible[0]?.click();
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const index = visible.findIndex((button) => button === event.target);
            if (index < 0 && event.target !== input) return;
            event.preventDefault();
            if (event.key === 'ArrowDown') visible[Math.min(index + 1, visible.length - 1)]?.focus();
            else (visible[index - 1] ?? input).focus();
        }
    });

}
