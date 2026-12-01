import { escapeHtml } from './app-security.ts';
import { elevatorEntriesFromResponse, type ElevatorEntry } from './osbb-elevator.ts';
import { garbageMonthKeyCandidates } from './osbb-garbage.ts';
import {
    buildManagementReport, chooseImageSlices, DEFAULT_REPORT_SECTIONS, isoDay, managementReportFileName, periodMonths, renderManagementReport,
    REPORT_SECTIONS, reportPeriod, shiftReportAnchor, type ReportPeriodKind, type ReportSection, type ReportSourceData,
} from './management-report.ts';
import type { SupabaseRestClient } from './supabase-api.ts';

// Перегляд «Звіту для керівництва» поверх shell: період, розділи, «Зберегти PDF».
// PDF робить сам браузер (друк → «Зберегти як PDF»), тому окремих бібліотек не треба.

export interface ShellReportOptions {
    root: HTMLElement;
    client: Pick<SupabaseRestClient, 'from'>;
    window: Window;
    now?: () => Date;
    warn?: (...args: unknown[]) => void;
}

const PERIODS: readonly { id: ReportPeriodKind; label: string }[] = [
    { id: 'day', label: 'День' },
    { id: 'week', label: 'Тиждень' },
    { id: 'month', label: 'Місяць' },
];
const icon = (name: string) => `<span class="material-symbols-rounded" aria-hidden="true">${name}</span>`;
const pad = (n: number) => String(n).padStart(2, '0');

export function createShellReport(options: ShellReportOptions) {
    const { root, client } = options;
    const win = options.window;
    const doc = root.ownerDocument;
    const clock = options.now ?? (() => new Date());
    const warn = options.warn ?? console.warn;
    let kind: ReportPeriodKind = 'week';
    let anchor = clock();
    const sections = new Set<ReportSection>(DEFAULT_REPORT_SECTIONS);
    let loadToken = 0;
    let previousFocus: HTMLElement | null = null;

    root.innerHTML = `<div class="rpt-toolbar">
            <div class="rpt-toolbar-row">
                <button type="button" class="rpt-icon-btn md-state-layer" data-report-close aria-label="Закрити звіт">${icon('close')}</button>
                <h2 class="rpt-toolbar-title">Звіт для керівництва</h2>
                <button type="button" class="rpt-primary rpt-primary--tonal md-state-layer" data-report-image>${icon('image')}<span class="rpt-label-full" data-report-image-label>Картинка для Telegram</span><span class="rpt-label-short" data-report-image-short>У Telegram</span></button>
                <button type="button" class="rpt-primary md-state-layer" data-report-print aria-label="Зберегти PDF">${icon('download')}<span>Зберегти PDF</span></button>
            </div>
            <div class="rpt-toolbar-row rpt-toolbar-controls">
                <div class="rpt-seg" role="group" aria-label="Період звіту">${PERIODS.map((p) => `<button type="button" class="rpt-seg-btn md-state-layer" data-report-kind="${p.id}" aria-pressed="false">${p.label}</button>`).join('')}</div>
                <div class="rpt-nav">
                    <button type="button" class="rpt-icon-btn md-state-layer" data-report-step="-1" aria-label="Попередній період">${icon('chevron_left')}</button>
                    <span class="rpt-nav-label" data-report-label aria-live="polite"></span>
                    <button type="button" class="rpt-icon-btn md-state-layer" data-report-step="1" aria-label="Наступний період">${icon('chevron_right')}</button>
                </div>
            </div>
            <p class="rpt-hint">${icon('info')}<span>«Картинка для Telegram» — звіт видно прямо в чаті. «Зберегти PDF» відкриває вікно друку: у полі «Принтер» виберіть «Зберегти як PDF».</span></p>
            <p class="rpt-status" data-report-status role="status" aria-live="polite"></p>
            <div class="rpt-chips" role="group" aria-label="Розділи звіту">${REPORT_SECTIONS.map((s) => `<label class="rpt-chip md-state-layer"><input type="checkbox" data-report-section="${s.id}"><span>${icon('check')}${escapeHtml(s.label)}</span></label>`).join('')}</div>
        </div>
        <div class="rpt-stage" data-report-stage></div>`;

    const stage = root.querySelector<HTMLElement>('[data-report-stage]')!;
    const status = root.querySelector<HTMLElement>('[data-report-status]')!;
    const imageLabelFull = root.querySelector<HTMLElement>('[data-report-image-label]')!;
    const imageLabelShort = root.querySelector<HTMLElement>('[data-report-image-short]')!;
    const setImageLabel = (ready: boolean) => {
        imageLabelFull.textContent = ready ? 'Надіслати в Telegram' : 'Картинка для Telegram';
        imageLabelShort.textContent = ready ? 'Надіслати' : 'У Telegram';
    };
    /** Готові картинки поточного звіту: якщо телефон не дав поділитися після довгого
     *  рендеру (жест «прострочився»), повторне натискання шле їх одразу. */
    let readyImages: { token: number; files: File[] } | null = null;
    let renderedToken = 0;
    const setStatus = (text: string, isError = false) => { status.textContent = text; status.classList.toggle('is-error', isError); };
    const label = root.querySelector<HTMLElement>('[data-report-label]')!;

    function syncControls(): void {
        root.querySelectorAll<HTMLButtonElement>('[data-report-kind]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.reportKind === kind)));
        root.querySelectorAll<HTMLInputElement>('[data-report-section]').forEach((c) => { c.checked = sections.has(c.dataset.reportSection as ReportSection); });
        const next = root.querySelector<HTMLButtonElement>('[data-report-step="1"]');
        // Майбутні періоди порожні — не даємо в них гортати.
        if (next) next.disabled = reportPeriod(kind, shiftReportAnchor(kind, anchor, 1)).from > clock();
        label.textContent = reportPeriod(kind, anchor).label;
    }

    async function fetchSource(): Promise<ReportSourceData> {
        const period = reportPeriod(kind, anchor);
        const months = periodMonths(period);
        const unwrap = <T>(r: { data: unknown; error: unknown }): T => { if (r.error) throw r.error; return r.data as T; };
        const monthRows = await Promise.all(months.map(async ([y, m]) => {
            const [att, el] = await Promise.all([
                client.from('osbb_attendance').select('data').eq('month_key', `${y}-${pad(m + 1)}`).maybeSingle(),
                client.from('elevator_visits').select('data').eq('month_key', `${y}-${m}`).maybeSingle(),
            ]);
            let garbage: unknown = null;
            for (const key of garbageMonthKeyCandidates(y, m)) {
                const row = unwrap<{ data: unknown } | null>(await client.from('garbage').select('data').eq('month_key', key).maybeSingle());
                if (row) { garbage = row.data; break; }
            }
            return { y, m, attendance: unwrap<{ data: unknown } | null>(att)?.data, elevator: elevatorEntriesFromResponse(unwrap<{ data: unknown } | null>(el)?.data), garbage };
        }));
        const startIso = period.from.toISOString();
        const endIso = new Date(period.to.getFullYear(), period.to.getMonth(), period.to.getDate() + 1, 0, 0, 0, -1).toISOString();
        const wantStock = sections.has('stock');
        const [works, issues, receipts, items] = await Promise.all([
            client.from('completed_work').select('work_date,worker_role,description,note').gte('work_date', isoDay(period.from)).lte('work_date', isoDay(period.to)).order('work_date'),
            wantStock ? client.from('inventory_logs').select('issued_at,item_id,item_name,quantity').gte('issued_at', startIso).lte('issued_at', endIso) : Promise.resolve({ data: [], error: null }),
            wantStock ? client.from('inventory_receipts').select('received_at,item_id,quantity,purchase_price_unit').gte('received_at', startIso).lte('received_at', endIso) : Promise.resolve({ data: [], error: null }),
            wantStock ? client.from('inventory_items').select('id,name,unit,quantity,price_unit,is_internal,min_quantity') : Promise.resolve({ data: [], error: null }),
        ]);
        const attendance: Record<string, unknown> = {};
        const garbage: Record<string, unknown> = {};
        const elevator: Record<string, readonly ElevatorEntry[]> = {};
        for (const row of monthRows) {
            attendance[`${row.y}-${pad(row.m + 1)}`] = row.attendance;
            garbage[`${row.y}-${row.m}`] = row.garbage;
            elevator[`${row.y}-${row.m}`] = row.elevator;
        }
        return {
            attendance, garbage, elevator,
            works: unwrap<ReportSourceData['works']>(works) || [],
            issues: unwrap<ReportSourceData['issues']>(issues) || [],
            receipts: unwrap<ReportSourceData['receipts']>(receipts) || [],
            items: unwrap<ReportSourceData['items']>(items) || [],
        };
    }

    async function load(): Promise<void> {
        const token = ++loadToken;
        syncControls();
        stage.setAttribute('aria-busy', 'true');
        stage.innerHTML = '<article class="rpt-page rpt-page--loading"><div class="home-skel" aria-hidden="true"><span class="skel"></span><span class="skel"></span><span class="skel"></span></div><p class="rpt-lead">Готую звіт…</p></article>';
        try {
            const source = await fetchSource();
            if (token !== loadToken) return;
            stage.innerHTML = renderManagementReport(buildManagementReport(reportPeriod(kind, anchor), source, clock()), sections);
            renderedToken = token;
            readyImages = null;
            setImageLabel(false);
            setStatus('');
        } catch (error) {
            if (token !== loadToken) return;
            warn('management report failed:', error);
            stage.innerHTML = '<article class="rpt-page"><p class="rpt-lead rpt-error">Не вдалося зібрати звіт. Перевірте мережу й спробуйте ще раз.</p></article>';
        } finally {
            if (token === loadToken) stage.removeAttribute('aria-busy');
        }
    }

    function print(): void {
        const title = doc.title;
        doc.title = managementReportFileName(reportPeriod(kind, anchor));
        const restore = () => { doc.title = title; win.removeEventListener('afterprint', restore); };
        win.addEventListener('afterprint', restore);
        win.print();
        setTimeout(restore, 1500);
    }

    /** Ділить довгий PNG на частини та повторює заголовки таблиць при перенесенні. */
    async function renderImages(baseName: string): Promise<File[]> {
        const page = stage.querySelector<HTMLElement>('.rpt-page');
        if (!page) throw new Error('report page is not rendered');
        const host = doc.createElement('div');
        host.className = 'rpt-capture-host';
        host.setAttribute('aria-hidden', 'true');
        const clone = page.cloneNode(true) as HTMLElement;
        host.appendChild(clone);
        doc.body.appendChild(host);
        try {
            const { toCanvas } = await import('html-to-image');
            const pixelRatio = 1.6;
            const maxHeight = Math.floor(2560 / pixelRatio);
            const pageTop = clone.getBoundingClientRect().top;
            const strip = (element: Element) => {
                const { top, bottom } = element.getBoundingClientRect();
                return { top: top - pageTop, bottom: bottom - pageTop };
            };
            const tables = [...clone.querySelectorAll<HTMLTableElement>('.rpt-table')].flatMap((table) => {
                const rows = [...table.tBodies].flatMap(body => [...body.rows]);
                const title = table.closest('.rpt-section')?.querySelector('h2');
                if (!rows.length || !table.tHead || !title) return [];
                return [{
                    body: { top: strip(rows[0]).top, bottom: strip(rows[rows.length - 1]).bottom },
                    headers: [strip(title), strip(table.tHead)],
                    breaks: rows.slice(1).map(row => strip(row).top),
                }];
            });
            const continuationPadding = 24;
            const headerGap = 8;
            const headerHeight = Math.ceil(Math.max(0, ...tables.map(({ headers }) =>
                headers.reduce((height, header) => height + header.bottom - header.top + headerGap, 0))));
            const cssHeight = clone.offsetHeight;
            const breaks = [
                ...[...clone.querySelectorAll('.rpt-section, .rpt-kpis, .rpt-foot')].map(element => strip(element).top),
                ...tables.flatMap(table => table.breaks),
            ];
            // Залишаємо місце для заголовків і полів, щоб PNG із продовженням теж вкладався в 2560 px.
            const slices = cssHeight <= maxHeight
                ? [[0, cssHeight]]
                : chooseImageSlices(cssHeight, breaks, maxHeight - continuationPadding - headerHeight - 2);
            const canvas = await toCanvas(clone, { pixelRatio, backgroundColor: '#ffffff', skipFonts: true, cacheBust: false });
            const scale = canvas.height / cssHeight;
            const files: File[] = [];
            for (const [index, [from, to]] of slices.entries()) {
                const headers = tables.find(({ body }) => from >= body.top && from < body.bottom)?.headers ?? [];
                const strips = [...headers, { top: from, bottom: to }].map(({ top, bottom }, position) => {
                    const start = Math.round(top * scale);
                    return {
                        start,
                        height: Math.round(bottom * scale) - start,
                        gap: position < headers.length ? Math.round(headerGap * scale) : 0,
                    };
                });
                const padTop = index ? Math.round(continuationPadding * scale) : 0;
                const part = doc.createElement('canvas');
                part.width = canvas.width;
                part.height = padTop + strips.reduce((height, area) => height + area.height + area.gap, 0);
                const ctx = part.getContext('2d');
                if (!ctx) throw new Error('canvas 2d context unavailable');
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, part.width, part.height);
                let y = padTop;
                for (const { start, height, gap } of strips) {
                    ctx.drawImage(canvas, 0, start, canvas.width, height, 0, y, canvas.width, height);
                    y += height + gap;
                }
                const blob = await new Promise<Blob | null>((resolve) => part.toBlob(resolve, 'image/png'));
                if (!blob) throw new Error('canvas export failed');
                const suffix = slices.length > 1 ? ` (${index + 1} з ${slices.length})` : '';
                files.push(new File([blob], `${baseName}${suffix}.png`, { type: 'image/png' }));
            }
            return files;
        } finally {
            host.remove();
        }
    }

    function downloadFiles(files: readonly File[]): void {
        for (const file of files) {
            const url = URL.createObjectURL(file);
            const link = doc.createElement('a');
            link.href = url;
            link.download = file.name;
            doc.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 10_000);
        }
    }

    async function shareImage(button: HTMLButtonElement): Promise<void> {
        const token = renderedToken;
        const isCurrent = () => token === loadToken && !root.hidden;
        if (!isCurrent()) return;
        const baseName = managementReportFileName(reportPeriod(kind, anchor));
        const nav = win.navigator;
        const touch = win.matchMedia?.('(pointer: coarse)').matches ?? false;
        const cached = readyImages && readyImages.token === renderedToken ? readyImages.files : null;
        if (touch && cached && nav.canShare?.({ files: cached })) {
            try { await nav.share({ files: cached, title: baseName }); if (isCurrent()) setStatus(''); }
            catch (error) { if (isCurrent() && (error as DOMException)?.name !== 'AbortError') setStatus('Не вдалося поділитися. Спробуйте ще раз.', true); }
            return;
        }
        button.disabled = true;
        setStatus('Готую картинку…');
        // На комп'ютері копіюємо одразу в межах натискання: ClipboardItem приймає Promise,
        // тож браузер не вважає копіювання «без дозволу», хоч картинка ще малюється.
        const rendering = renderImages(baseName);
        let copying: Promise<boolean> = Promise.resolve(false);
        if (!touch && nav.clipboard?.write && 'ClipboardItem' in win) {
            const ClipboardItemCtor = (win as unknown as { ClipboardItem: typeof ClipboardItem }).ClipboardItem;
            const firstImage = rendering.then((files) => files[0]!);
            copying = nav.clipboard.write([new ClipboardItemCtor({ 'image/png': firstImage })]).then(() => true, () => false);
        }
        try {
            const files = await rendering;
            if (!isCurrent()) return;
            readyImages = { token, files };
            if (touch && nav.canShare?.({ files })) {
                try {
                    await nav.share({ files, title: baseName });
                    if (isCurrent()) setStatus('');
                } catch (error) {
                    if (!isCurrent()) return;
                    const name = (error as DOMException)?.name;
                    if (name === 'AbortError') { setStatus(''); return; }
                    // Довгий рендер «прострочив» натискання — наступне надішле одразу.
                    setImageLabel(true);
                    setStatus('Картинка готова — натисніть «Надіслати в Telegram» ще раз.');
                }
                return;
            }
            const copied = await copying;
            if (!isCurrent()) return;
            downloadFiles(files);
            if (copied && files.length === 1) setStatus('Картинку скопійовано: відкрийте чат у Telegram і натисніть Ctrl+V. Копію також збережено в «Завантаження».');
            else if (copied) setStatus(`Звіт довгий — збережено ${files.length} картинки в «Завантаження» (перша вже скопійована). Перетягніть їх у чат Telegram — підуть альбомом.`);
            else setStatus(`Збережено ${files.length === 1 ? 'картинку' : `${files.length} картинки`} в «Завантаження» — перетягніть у чат Telegram.`);
        } catch (error) {
            warn('report image failed:', error);
            if (isCurrent()) setStatus('Не вдалося створити картинку. Спробуйте ще раз або збережіть PDF.', true);
        } finally {
            button.disabled = false;
        }
    }

    function open(): void {
        previousFocus = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
        anchor = clock();
        root.hidden = false;
        doc.documentElement.classList.add('is-report-open');
        root.querySelector<HTMLElement>('[data-report-close]')?.focus();
        void load();
    }

    function close(): void {
        if (root.hidden) return;
        root.hidden = true;
        doc.documentElement.classList.remove('is-report-open');
        loadToken += 1;
        previousFocus?.focus();
    }

    root.addEventListener('click', (event) => {
        const target = event.target as Element | null;
        const kindBtn = target?.closest<HTMLElement>('[data-report-kind]');
        if (kindBtn) { kind = kindBtn.dataset.reportKind as ReportPeriodKind; anchor = clock(); void load(); return; }
        const step = target?.closest<HTMLElement>('[data-report-step]');
        if (step) { anchor = shiftReportAnchor(kind, anchor, Number(step.dataset.reportStep) || 0); void load(); return; }
        if (target?.closest('[data-report-print]')) { print(); return; }
        const imageBtn = target?.closest<HTMLButtonElement>('[data-report-image]');
        if (imageBtn) { void shareImage(imageBtn); return; }
        if (target?.closest('[data-report-close]')) close();
    });
    root.addEventListener('change', (event) => {
        const box = (event.target as Element | null)?.closest<HTMLInputElement>('[data-report-section]');
        if (!box) return;
        const id = box.dataset.reportSection as ReportSection;
        if (box.checked) sections.add(id); else sections.delete(id);
        void load();
    });
    root.addEventListener('keydown', (event) => { if (event.key === 'Escape') close(); });

    return { open, close, isOpen: () => !root.hidden };
}
