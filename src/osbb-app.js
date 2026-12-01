    import { escapeAttr, escapeHtml, isUuid, safeExternalUrl } from './app-security.js';
    import { isAuthSessionValid, setAuthSession } from './auth-session.js';
    import { createAutoLockController } from './osbb-auto-lock.js';
    import { createOsbbLockController } from './osbb-lock-controller.js';
    import { createOsbbLightboxController } from './osbb-lightbox-controller.js';
    import { createOsbbPhotoController } from './osbb-photo-controller.js';
    import { createOsbbPinModalController } from './osbb-pin-modal-controller.js';
    import { createOsbbStaffAuthController } from './osbb-staff-auth-controller.js';
    import { createOsbbShiftSettingsController } from './osbb-shift-settings-controller.js';
    import { createOsbbShiftCalendarController } from './osbb-shift-calendar-controller.js';
    import { createOsbbAttendanceController } from './osbb-attendance-controller.js';
    import { buildAttendanceExportRows, buildAttendanceSummaryRows } from './osbb-attendance.js';
    import { createOsbbGarbageController } from './osbb-garbage-controller.js';
    import { createOsbbElevatorController } from './osbb-elevator-controller.js';
    import { createOsbbCompletedWorkController } from './osbb-completed-work-controller.js';
    import { createOsbbRuntimeController } from './osbb-runtime-controller.js';
    import { formatTimeMaskValue, isCompleteTimeValue, loadOsbbTheme, nextOsbbTheme, saveOsbbTheme } from './osbb-client-state.js';
    import { adjacentCalendarDays, calendarMonthDays, isCalendarMonth, shiftCalendarMonth, sundayFirstDayOffset, zeroBasedMonthKey } from './osbb-calendar.js';
    import { readOsbbOfflineValue, removeOsbbOfflineValue, writeOsbbOfflineValue } from './osbb-offline.js';
    import { createSupabaseRestClient, requestPhotoCleanup, SUPABASE_KEY, SUPABASE_URL } from './supabase-api.js';
    import { sortElevatorEntries } from './osbb-elevator.js';
    import {
        STAFF_ROLE_ICONS,
        STAFF_ROLE_LABELS,
        clearStoredStaffSession,
        isDispatcherSession as isDispatcherStaffSession,
        isTabAllowedForSession as isStaffTabAllowed,
        loadStoredStaffSession,
        saveStoredStaffSession,
    } from './osbb-staff.js';
    import { createOsbbRuntimeState } from './osbb-state.js';
    import { completedWorkDefaultDate, filterCompletedWork } from './osbb-completed-work.js';
    import { enhanceSelect, refreshEnhancedSelect } from '../shared/enhance-select.js';
    import '../shared/enhance-date.js';
    import { createClient } from '@supabase/supabase-js';

    // Вкладка "Журнал" у shell-оболонці (index.html в корені) вантажить цю
    // сторінку в iframe з ?embed=1 — це НЕ прев'ю, і синк з Supabase має
    // працювати як завжди, тому виключаємо цей випадок з детекції прев'ю.
    const IS_EMBEDDED_SHELL = isEmbeddedShellFrame();

    // Єдина навігація (листопад 2026): у shell розділ вибирають у спільному меню
    // shell, а журнал лише показує його. ?section=… задає початковий розділ.
    const URL_SECTION = new URLSearchParams(window.location.search).get('section');
    const JOURNAL_SECTION_TITLES = {
        'completed-work': ['task_alt', 'Виконані роботи'],
        garbage: ['delete', 'Сміття'],
        shifts: ['calendar_clock', 'Зміни'],
        tabel: ['schedule', 'Табель'],
    };
    function notifyShellSection(tab) {
        if (!IS_EMBEDDED_SHELL) return;
        window.parent.postMessage({ type: 'osbb:section-changed', section: tab }, window.location.origin);
    }
    // Перехід одразу до місця всередині розділу (з «Головної»: «Журнал ліфтера»).
    const URL_FOCUS = new URLSearchParams(window.location.search).get('focus');
    const JOURNAL_FOCUS_TARGETS = { elevator: { tab: 'completed-work', selector: '#elevator-panel' } };
    function focusJournalTarget(focus) {
        const target = JOURNAL_FOCUS_TARGETS[focus];
        if (!target || currentTab !== target.tab) return;
        const element = document.querySelector(target.selector);
        if (!element) return;
        const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        requestAnimationFrame(() => element.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' }));
        // Список робіт над ліфтером довантажується з мережі й зсуває блок вниз —
        // до 4 с доводимо прокрутку, доки користувач сам не почне гортати.
        let userScrolled = false;
        const markUserScroll = () => { userScrolled = true; };
        const events = ['wheel', 'touchstart', 'keydown', 'pointerdown'];
        events.forEach(name => window.addEventListener(name, markUserScroll, { once: true, passive: true }));
        const startedAt = Date.now();
        const timer = setInterval(() => {
            const done = userScrolled || Date.now() - startedAt > 4000;
            if (!done && Math.abs(element.getBoundingClientRect().top) > 24) element.scrollIntoView({ behavior: 'auto', block: 'start' });
            if (done) { clearInterval(timer); events.forEach(name => window.removeEventListener(name, markUserScroll)); }
        }, 400);
    }
    function renderEmbeddedSectionTitle(tab) {
        if (!IS_EMBEDDED_SHELL) return;
        const [icon, label] = JOURNAL_SECTION_TITLES[tab] || ['assignment', 'Журнал'];
        const heading = document.querySelector('.journal-title-heading');
        const iconEl = heading?.querySelector('.app-module-title-icon');
        const labelEl = heading?.querySelector('span:last-child');
        if (iconEl) iconEl.textContent = icon;
        if (labelEl) labelEl.textContent = label;
    }

    // Повідомляємо shell-оболонку про активність усередині iframe, щоб idle-lock
    // не блокував застосунок, поки користувач реально працює в модулі.
    function notifyShellActivity() {
        if (window.parent && window.parent !== window) {
            window.parent.postMessage({ type: 'osbb:user-activity' }, window.location.origin);
        }
    }
    ['pointerdown','keydown','touchstart'].forEach(evt => document.addEventListener(evt, notifyShellActivity, { passive: true }));
    const IS_PREVIEW = !IS_EMBEDDED_SHELL && (location.hostname.includes('claudeusercontent') || location.hostname.includes('claude.site') || window.self !== window.top);

    // ==========================================
    // ЕКРАН БЛОКУВАННЯ ВХОДУ
    // PIN перевіряється на сервері (Supabase RPC verify_lock_pin),
    // сам код нікому не відомий на клієнті.
    // Якщо PIN вже введено на рівні shell-оболонки (спільний sessionStorage
    // в межах одного origin), повторно не питаємо.
    // ==========================================
    const db = createSupabaseRestClient();

    const lockController = createOsbbLockController({
        document,
        verifyPin: attempt => db.rpc('verify_lock_pin', { attempt }),
        onUnlocked: () => {
            setAuthSession();
        },
    });

    if (IS_EMBEDDED_SHELL || localStorage.getItem('osbb_pin_enabled') === '0' || isAuthSessionValid()) {
        lockController.hide();
    }

    // ==========================================
    // STAFF AUTH: персональний вхід поверх спільного PIN журналу.
    // Роль сесії визначає доступ до Табеля (редагування) і заявок
    // (повний "Диспетчер" таб vs "Мої заявки"). Ролі "охорона" немає.
    // ==========================================
    let staffSession = null;   // { id, name, role }
    let staffPinCache = null;  // особистий PIN сесії — тримається лише в пам'яті, не в storage
    let shellPinCache = /^\d{4}$/.test(window.__osbbShellPin || '') ? window.__osbbShellPin : null;
    let staffAuthResolve = null;
    let {
        photosCache,
        elevatorData,
    } = createOsbbRuntimeState();

    const lightboxController = createOsbbLightboxController({
        document,
        getPhotoCache: () => photosCache,
    });

    const photoController = createOsbbPhotoController({
        isPreview: IS_PREVIEW,
        getMonthKey: () => zeroBasedMonthKey(currentYear, currentMonth),
        loadRows: async monthKey => (await db.from('photos').select('id, url, day, role').eq('month_key', monthKey)).data || [],
        compress: file => compressImage(file),
        upload: async (path, blob) => {
            const { error } = await db.storage.from('photos').upload(path, blob, { upsert: true, contentType: 'image/jpeg' });
            if (error) throw error;
        },
        publicUrl: path => db.storage.from('photos').getPublicUrl(path).data.publicUrl,
        insertRow: async row => {
            const { data, error } = await db.from('photos').insert(row);
            if (error) throw error;
            return data;
        },
        verifyDelete: (id, pin) => db.rpc('delete_photo', { p_photo_id: id, attempt: pin }),
        // Файл прибирає Edge Function photo-cleanup (у anon немає прав на видалення зі Storage).
        removeObject: async () => { requestPhotoCleanup(); },
        requestDeletePin: callback => showPinModal('Видалення фото', 'PIN для видалення фото', callback, true),
        onCacheChanged: (cache, day, role) => {
            photosCache = cache;
            if (day === undefined || !role) return;
            const photos = photoController.get(day, role);
            const desktop = document.getElementById(`photos-${day}-${role}`);
            if (desktop) renderPhotoContainer(desktop, photos, day, role);
            const mobile = document.getElementById(`mobile-photos-${day}-${role}`);
            if (mobile) renderPhotoContainer(mobile, photos, day, role, true);
        },
        onStatus: (status, error) => {
            const states = {
                preview: ['ok', 'Превью'], uploading: ['loading', 'Завантажую…'], uploaded: ['ok', 'Фото збережено'],
                deleted: ['ok', 'Фото видалено'], bad_pin: ['error', 'PIN не підтверджено'], error: ['error', 'Помилка фото'],
            };
            const [kind, label] = states[status];
            if (error) console.error('photo error:', error);
            setSyncStatus(kind, `<span class="status-label">${label}</span>`);
        },
    });

    function loadStaffSession() {
        staffSession = loadStoredStaffSession(sessionStorage);
        if (staffSession && !isDispatcherStaffSession(staffSession)) {
            clearStoredStaffSession(sessionStorage);
            staffSession = null;
        }
    }

    function saveStaffSession() {
        if (staffSession) saveStoredStaffSession(sessionStorage, staffSession);
    }

    function staffLogout() {
        staffSession = null;
        staffPinCache = null;
        clearStoredStaffSession(sessionStorage);
        applyRoleGating();
        openStaffLogin();
    }

    const staffAuthController = createOsbbStaffAuthController({
        document,
        isPreview: IS_PREVIEW,
        loadStaff: () => db.rpc('list_osbb_staff', {}),
        filterStaff: person => isDispatcherStaffSession({ id: person.id, name: person.full_name, role: person.role }),
        verifyPin: (staffId, attempt) => db.rpc('verify_staff_pin', { p_staff_id: staffId, attempt }),
        renderStaffList: rows => rows.map(s => `
            <button type="button" class="staff-login-item md-state-layer" data-staff-select="${escapeAttr(s.id)}">
                <span class="material-symbols-rounded journal-inline-icon" aria-hidden="true">${STAFF_ROLE_ICONS[s.role] || 'person'}</span>
                <span class="staff-login-item-name">${escapeHtml(s.full_name)}</span>
                <span class="staff-login-item-role">${escapeHtml(STAFF_ROLE_LABELS[s.role] || s.role)}</span>
            </button>
        `).join(''),
        onAuthenticated: (session, pin) => {
            const needsInitialTabLoad = !staffSession;
            staffSession = session;
            staffPinCache = pin;
            saveStaffSession();
            applyRoleGating();
            const resolveAuth = staffAuthResolve;
            staffAuthResolve = null;
            document.querySelector('[data-staff-login-cancel]')?.classList.add('hidden');
            resolveAuth?.(true);
            if (needsInitialTabLoad && runtimeController) setTab(currentTab);
        },
    });

    const pinModalController = createOsbbPinModalController({
        document,
        verifyPin: (rpc, attempt) => db.rpc(rpc, { attempt }),
    });

    async function ensureStaffAuth() {
        loadStaffSession();
        if (staffSession) {
            if (shellPinCache) staffPinCache = shellPinCache;
            applyRoleGating();
            if (IS_EMBEDDED_SHELL && !staffPinCache) {
                window.parent.postMessage({ type: 'osbb:request-shell-pin' }, window.location.origin);
            }
            return;
        }
        if (shellPinCache && await staffAuthController.authenticateSingle(shellPinCache)) return;
        if (IS_EMBEDDED_SHELL && !shellPinCache) {
            window.parent.postMessage({ type: 'osbb:request-shell-pin' }, window.location.origin);
        }
        await openStaffLogin();
    }

    window.addEventListener('osbb:shell-pin', event => {
        const pin = event.detail;
        if (!/^\d{4}$/.test(pin || '')) return;
        shellPinCache = pin;
    });
    window.addEventListener('osbb:shell-pin-cleared', () => {
        shellPinCache = null;
        staffPinCache = null;
    });

    function openStaffLogin() {
        return staffAuthController.open();
    }

    function requestStaffReauth() {
        if (staffSession) return staffAuthController.requestReauth(staffSession);
        if (staffAuthResolve) staffAuthResolve(false);
        document.querySelector('[data-staff-login-cancel]')?.classList.remove('hidden');
        void openStaffLogin();
        return new Promise(resolve => { staffAuthResolve = resolve; });
    }

    function cancelPendingStaffAccess() {
        const resolveAuth = staffAuthResolve;
        staffAuthResolve = null;
        resolveAuth?.(false);
        document.getElementById('staff-login-modal')?.style.setProperty('display', 'none');
        document.querySelector('[data-staff-login-cancel]')?.classList.add('hidden');
    }

    document.addEventListener('click', (e) => {
        const staffButton = e.target.closest('[data-staff-select]');
        if (staffButton) { staffAuthController.select(staffButton.dataset.staffSelect); return; }
        const digitBtn = e.target.closest('[data-staff-pin-digit]');
        if (digitBtn) { staffAuthController.press(digitBtn.dataset.staffPinDigit); return; }
        if (e.target.closest('[data-staff-pin-delete]')) { staffAuthController.deleteDigit(); return; }
        if (e.target.closest('[data-staff-pin-back]')) { staffAuthController.back(); return; }
        if (e.target.closest('[data-staff-login-cancel]')) {
            staffAuthController.back();
            cancelPendingStaffAccess();
            return;
        }
    });

    // dispatcher/admin/board — рівнозначні "повний доступ" ролі: увесь журнал,
    // редагування Табеля, заявки. "Зміни" сюди не входять навмисно — той таб
    // захищений серверною перевіркою загального PIN (verify_work_shifts_pin), незалежно від ролей.
    function isDispatcherSession() {
        return isDispatcherStaffSession(staffSession);
    }

    // Вкладки, доступні сантехніку/двірнику/електрику: тільки власний графік
    // (перегляд) і власні заявки — жодного доступу до журналу, диспетчера,
    // графіків, сміття, чату чи графіка змін інших людей.
    // Єдине джерело правди про доступність таба для поточної staff-сесії —
    // використовується і для приховування кнопок, і для блокування прямого
    // виклику setTab/requestTab (щоб hidden-клас не був єдиним захистом).
    function isTabAllowedForSession(tab) {
        return isStaffTabAllowed(tab, staffSession);
    }

    // Приховує/показує вкладки залежно від ролі сесії і перемикає користувача
    // на дозволений таб, якщо поточний йому недоступний.
    function applyRoleGating() {
        const dispatcherOnly = isDispatcherSession();
        ALL_TABS.forEach(tab => {
            const visible = isTabAllowedForSession(tab);
            [document.getElementById('tab-' + tab), document.getElementById('tab-' + tab + '-m')].forEach(el => {
                if (el) el.classList.toggle('hidden', !visible);
            });
        });
        if (!isTabAllowedForSession(currentTab)) setTab('garbage');
        const attNote = document.getElementById('att-view-note');
        if (attNote) attNote.classList.toggle('hidden', dispatcherOnly);
        if (currentTab === 'tabel') attRender();
    }

    // ==========================================
    // REALTIME: живі оновлення без ручного "Оновити"
    // ==========================================
    // Окремий клієнт лише для підписки на зміни — основний REST-шар (db вище)
    // не чіпаємо, щоб не ризикувати вже робочою логікою.
    function realtimeSafeRefresh(tab, fn) {
        return runtimeController.safeRealtimeRefresh(tab, fn);
    }
    function initRealtime() {
        return runtimeController.initRealtime();
    }

    const monthNames = ["Січень","Лютий","Березень","Квітень","Травень","Червень","Липень","Серпень","Вересень","Жовтень","Листопад","Грудень"];
    const roles = ['electrician', 'janitor', 'plumber'];
    const roleNames = { electrician: 'Електрик', janitor: 'Двірник', plumber: 'Сантехнік' };

    let currentYear, currentMonth;
    // «Зміни» захищені окремим PIN, тому через URL туди не пускаємо — лише через requestTab.
    let currentTab = ['completed-work', 'garbage', 'tabel'].includes(URL_SECTION) ? URL_SECTION : 'garbage';
    let runtimeController;

    // Дані журналу сміття (оголошено заздалегідь, щоб уникнути race condition при ранньому виклику gInitDashboard)
    let gMonthlyTotals = {}; // { "2026-0": 12, "2026-1": 8, ... } для графіку

    const gMonths = ["Січень","Лютий","Березень","Квітень","Травень","Червень","Липень","Серпень","Вересень","Жовтень","Листопад","Грудень"];
    const gWorkerNames = {
        'serhiy':    'Сергій Ш.',
        'maksym':    'Максим А.',
        'oleksandr': 'Напарник'
    };
    // Типи сміття — тепер незалежні один від одного, в один день можна вказати кілька з власною кількістю
    const gTypeLabels = {
        'plastic': 'Пластик',
        'glass':   'Скло',
        'bins':    'Баки'
    };
    const gTypeMeta = {
        plastic: { icon: 'recycling', description: 'Окремий вивіз пластику' },
        glass: { icon: 'local_drink', description: 'Окремий вивіз скла' },
        bins: { icon: 'delete', description: 'Звичайні сміттєві баки' }
    };

    const yearSelect = document.getElementById('year-select');
    const monthSelect = document.getElementById('month-select');
    const now = new Date();
    // Явні локальні значення поточного дня — щоб уникнути UTC/local плутанини
    const todayDay   = now.getDate();
    const todayMonth = now.getMonth();
    const todayYear  = now.getFullYear();
    currentYear = todayYear;
    currentMonth = todayMonth;

    for (let y = 2025; y <= 2030; y++) { const o = document.createElement('option'); o.value = y; o.innerText = y; if (y === now.getFullYear()) o.selected = true; yearSelect.appendChild(o); }
    monthNames.forEach((name, idx) => { const o = document.createElement('option'); o.value = idx; o.innerText = name; if (idx === now.getMonth()) o.selected = true; monthSelect.appendChild(o); });

    // Кастомний select підключено зі shared/enhance-select.js.
    enhanceSelect(yearSelect);
    enhanceSelect(monthSelect);
    enhanceSelect(document.getElementById('completed-work-role'));
    enhanceSelect(document.getElementById('completed-work-filter'));
    window.enhanceDateInput?.(document.getElementById('completed-work-date'));
    window.enhanceDateInput?.(document.getElementById('elevator-new-date'));

    function stepMonth(dir) {
        const next = shiftCalendarMonth(parseInt(yearSelect.value), parseInt(monthSelect.value), dir, 2025, 2030);
        if (!next) return;
        yearSelect.value  = next.year;
        monthSelect.value = next.month;
        refreshEnhancedSelect(yearSelect);
        refreshEnhancedSelect(monthSelect);
        initCalendar();
    }

    function showCalendarDate(date, afterSectionLoaded) {
        yearSelect.value  = date.getFullYear();
        monthSelect.value = date.getMonth();
        refreshEnhancedSelect(yearSelect);
        refreshEnhancedSelect(monthSelect);
        return initCalendar(afterSectionLoaded);
    }

    const TODAY_SECTIONS = ['garbage', 'tabel'];
    function openJournalToday(tab) {
        const date = new Date();
        return showCalendarDate(date, () => {
            if (currentTab !== tab || !isTabAllowedForSession(tab)) return;
            if (!isCalendarMonth(currentYear, currentMonth, date)) return;
            if (IS_EMBEDDED_SHELL && !window.frameElement?.getClientRects().length) return;
            const day = date.getDate();
            if (tab === 'garbage') gOpenDayDetail(String(day).padStart(2, '0'));
            else focusAttendanceDay(day);
        });
    }

    function focusAttendanceDay(day) {
        const card = [...document.querySelectorAll(`#section-tabel [data-att-day-card="${day}"]`)]
            .find(element => element.getClientRects().length > 0);
        if (!card) return;
        const field = [...card.querySelectorAll('[data-att-field="checkIn"], [data-att-field="checkOut"]')]
            .find(input => !input.value && !input.disabled && !input.readOnly && input.getClientRects().length > 0);
        if (!field) card.tabIndex = -1;
        const target = field ?? card;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'center', inline: 'nearest' });
    }

    function updateTodayBtn() {
        const onTodayMonth = isCalendarMonth(parseInt(yearSelect.value), parseInt(monthSelect.value), new Date());
        document.getElementById('btn-today').classList.toggle('hidden', onTodayMonth);
    }

    const ALL_TABS = ['completed-work','garbage','shifts','tabel'];

    function requestTab(tab) {
        return runtimeController.requestTab(tab);
    }

    function setTab(tab, { load = true } = {}) {
        return runtimeController.setTab(tab, { load });
    }

    // ==========================================
    // ГРАФІК ЗМІН (Supabase)
    // ==========================================
    let shiftNames = { sergiy:'Сергій', oleksandr:'Напарник', third:'Третій співробітник' };
    let shiftPinCache = '';
    let shiftCalendarController;

    const shiftSettingsController = createOsbbShiftSettingsController({
        document,
        loadSettings: () => db.from('work_shift_settings').select('employee_one_name,employee_two_name,employee_three_name').eq('id', 1).maybeSingle(),
        saveNames: (first, second, third, attempt) => db.rpc('update_work_shift_names_v2', {
            p_employee_one_name:first, p_employee_two_name:second, p_employee_three_name:third, attempt,
        }),
        getPin: () => shiftPinCache,
        showToast: (message, icon) => showToast(message, icon === 'error' ? TOAST_ICON_ERROR : TOAST_ICON_CHECK),
        onNamesChanged: names => { shiftNames = names; shiftCalendarController?.render(); },
    });
    shiftCalendarController = createOsbbShiftCalendarController({
        document,
        loadRows: monthKey => db.from('work_shifts').select('*').eq('month_key', monthKey).order('shift_date',{ascending:true}),
        getNames: () => shiftNames,
        showToast: (message, icon) => showToast(message, icon === 'error' ? TOAST_ICON_ERROR : TOAST_ICON_CHECK),
        getPin: () => shiftPinCache,
        saveDay: (date, first, second, third, attempt) => db.rpc('save_work_shift_day_v2', { p_shift_date:date, p_sergiy:first, p_oleksandr:second, p_third:third, attempt }),
        resetMonth: (monthKey, attempt) => db.rpc('reset_work_shifts_month', { p_month_key:monthKey, attempt }),
        confirmReset: () => window.confirm('Очистити всі зміни за вибраний місяць?'),
    });
    const shiftLoadSettings = () => shiftSettingsController.load();
    const shiftOpenNameEditor = () => shiftSettingsController.open();
    const shiftCloseNameEditor = () => shiftSettingsController.close();
    const shiftTrapNameEditorFocus = event => shiftSettingsController.trapFocus(event);
    const shiftSaveNames = () => shiftSettingsController.save();
    async function shiftLoadMonth() {
        return shiftCalendarController.load();
    }

    function shiftInitTab() {
        return shiftCalendarController.init(shiftLoadSettings);
    }

    function shiftRenderChips(person) {
        return shiftCalendarController.renderChips(person);
    }

    function shiftOpenEditor(dateKey) {
        return shiftCalendarController.openEditor(dateKey);
    }

    function shiftCloseEditor() {
        return shiftCalendarController.closeEditor();
    }

    function shiftTrapEditorFocus(event) {
        return shiftCalendarController.trapEditorFocus(event);
    }

    function shiftToggleChip(person, type) {
        return shiftCalendarController.toggleChip(person, type);
    }

    function shiftSaveDay() {
        return shiftCalendarController.submitDay();
    }

    function shiftChangeMonth(direction) {
        return shiftCalendarController.changeMonth(direction);
    }

    function shiftResetMonth() {
        return shiftCalendarController.reset();
    }

    // ==========================================
    // ТАБЕЛЬ: точний час приходу/відходу для 3 ролей (сантехнік/двірник/електрик).
    // На явний запит власника Табель редагується без staff-PIN; серверна RPC
    // усе одно перевіряє місяць, день, роль і формат кожного значення часу.
    // Автопідрахунок годин/днів рахується локально з checkIn/checkOut.
    // ==========================================

    const attendanceController = createOsbbAttendanceController({
        document, storage:localStorage, isPreview:IS_PREVIEW, roles, roleNames,
        getMonth: () => ({ year:currentYear, month:currentMonth, days:calendarMonthDays(currentYear, currentMonth) }),
        getSession: () => staffSession, isWorker:()=>false,
        readOffline:readOsbbOfflineValue, writeOffline:writeOsbbOfflineValue,
        loadCloud: monthKey => db.from('osbb_attendance').select('data').eq('month_key', monthKey).single(),
        saveCloud: args => db.rpc('save_attendance_day', args), showToast,
        render:attRender,
    });
    async function attInitTab() {
        return attendanceController.init();
    }

    function attGetCell(d, role) {
        return attendanceController.getCell(d, role);
    }

    function attVisibleRoles() {
        return attendanceController.visibleRoles();
    }

    function attCellState(cell) {
        return attendanceController.cellState(cell);
    }

    function attDayState(d, visibleRoles = attVisibleRoles()) {
        return attendanceController.dayState(d, visibleRoles);
    }

    async function attSaveDay(d, role, cell) {
        return attendanceController.saveDay(d, role, cell);
    }

    function attRenderStats() {
        return attendanceController.renderStats();
    }

    async function attExportExcel() {
        const daysInMonth = calendarMonthDays(currentYear, currentMonth);
        const data = attendanceController.getData();
        const details = buildAttendanceExportRows(data, roles, roleNames, currentYear, currentMonth, daysInMonth);
        const summary = buildAttendanceSummaryRows(data, roles, roleNames, daysInMonth);
        const monthKey = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}`;
        try {
            const { downloadWorkbook } = await import('./excel-export.js');
            await downloadWorkbook([
                { name:'Табель', rows:details, widths:[12,14,18,10,10,12,10,20,16] },
                { name:'Підсумки', rows:summary, widths:[20,20,22] },
            ], `Табель_${monthKey}.xlsx`);
        } catch (error) { console.warn('Excel export failed:', error); showToast('Не вдалося створити Excel. Спробуйте ще раз.'); return; }
        showToast('Табель Excel збережено', 'success');
    }

    // Мобільний табель: розгорнутий лише сьогоднішній день + ті, що користувач відкрив вручну.
    const attMobileOpenDays = new Set();
    let attMobileOpenMonth = '';

    function attRender() {
        const body = document.getElementById('att-body');
        const calendar = document.getElementById('att-calendar');
        const mobileList = document.getElementById('att-mobile-list');
        if (!body || !calendar || !mobileList) return;
        const editable = true;
        const today = new Date();
        const isCurrentMonth = isCalendarMonth(currentYear, currentMonth, today);
        const visibleRoles = attVisibleRoles();
        const viewNote = document.getElementById('att-view-note');
        if (viewNote) {
            viewNote.classList.add('hidden');
            viewNote.textContent = 'Перегляд графіку. Редагувати час може лише профіль керування.';
        }
        document.querySelectorAll('[data-att-role-header]').forEach(header => {
            header.classList.toggle('hidden', !visibleRoles.includes(header.dataset.attRoleHeader));
        });
        const daysInMonth = calendarMonthDays(currentYear, currentMonth);
        const openMonthKey = `${currentYear}-${currentMonth}`;
        if (attMobileOpenMonth !== openMonthKey) { attMobileOpenMonth = openMonthKey; attMobileOpenDays.clear(); }
        let html = '';
        let calendarHtml = '';
        let mobileHtml = '';
        const adjacentDays = adjacentCalendarDays(currentYear, currentMonth);
        const renderAdjacentDay = ({ year, month, day }) => {
            const monthName = new Date(year, month, day).toLocaleDateString('uk-UA', { month:'short' });
            return `<article class="att-calendar-day is-adjacent-month" aria-disabled="true">
                <header><strong>${day}</strong><span>${monthName}</span></header>
                <div class="att-calendar-adjacent-copy">Інший місяць</div>
            </article>`;
        };
        calendarHtml += adjacentDays.leading.map(renderAdjacentDay).join('');
        for (let d = 1; d <= daysInMonth; d++) {
            const dateObj = new Date(currentYear, currentMonth, d);
            const isWeekend = dateObj.getDay() === 0 || dateObj.getDay() === 6;
            const isToday = isCurrentMonth && d === today.getDate();
            const dayState = attDayState(d, visibleRoles);
            html += `<tr class="${isWeekend ? 'is-weekend ' : ''}${dayState}" data-att-day-card="${d}"><td class="att-col-date">${d}</td>`;
            const dayName = dateObj.toLocaleDateString('uk-UA', { weekday:'short' });
            let mobileRolesHtml = '';
            let calendarRolesHtml = '';
            // Крапки ролей у заголовку згорнутого дня: хто працював, видно без розгортання.
            const workedRoles = visibleRoles.filter(role => { const c = attGetCell(d, role); return Boolean(c.checkIn || c.checkOut); });
            visibleRoles.forEach(role => {
                const cell = attGetCell(d, role);
                const cellState = attCellState(cell);
                const hasAbsence = Boolean(cell.breakStart || cell.breakEnd);
                const absenceHidden = hasAbsence ? '' : ' hidden';
                const absenceAction = `<button type="button" class="att-absence-action md-state-layer" data-att-absence-action="${hasAbsence ? 'clear' : 'add'}"><span class="material-symbols-rounded" aria-hidden="true">${hasAbsence ? 'remove' : 'add'}</span>${hasAbsence ? 'Прибрати відсутність' : 'Додати відсутність'}</button>`;
                if (editable) {
                    html += `<td class="is-${role} ${cellState}" data-att-cell="${d}-${role}">
                        <div class="att-table-times">
                            <input type="text" inputmode="numeric" maxlength="5" placeholder="Прихід" data-time-mask class="att-time-input" value="${escapeAttr(cell.checkIn)}" data-att-day="${d}" data-att-role="${role}" data-att-field="checkIn" aria-label="Прихід ${roleNames[role]} ${d}">
                            <input type="text" inputmode="numeric" maxlength="5" placeholder="Відхід" data-time-mask class="att-time-input" value="${escapeAttr(cell.checkOut)}" data-att-day="${d}" data-att-role="${role}" data-att-field="checkOut" aria-label="Відхід ${roleNames[role]} ${d}">
                            <span class="att-times-caption att-absence-field${absenceHidden}"><span class="material-symbols-rounded" aria-hidden="true">pause</span>Відсутність</span>
                            <input type="text" inputmode="numeric" maxlength="5" placeholder="з" data-time-mask class="att-time-input att-absence-field${absenceHidden}" value="${escapeAttr(cell.breakStart)}" data-att-day="${d}" data-att-role="${role}" data-att-field="breakStart" aria-label="Вийшов ${roleNames[role]} ${d}">
                            <input type="text" inputmode="numeric" maxlength="5" placeholder="до" data-time-mask class="att-time-input att-absence-field${absenceHidden}" value="${escapeAttr(cell.breakEnd)}" data-att-day="${d}" data-att-role="${role}" data-att-field="breakEnd" aria-label="Повернувся ${roleNames[role]} ${d}">
                        </div>
                        ${absenceAction}
                    </td>`;
                    mobileRolesHtml += `<div class="att-mobile-role role-${role} ${cellState}" data-att-cell="${d}-${role}">
                        <div class="att-mobile-role-name"><span class="att-mobile-role-dot" aria-hidden="true"></span>${roleNames[role]}</div>
                        <label><span>Прихід</span><input type="text" inputmode="numeric" maxlength="5" placeholder="ГГ:ХХ" data-time-mask class="att-time-input" value="${escapeAttr(cell.checkIn)}" data-att-day="${d}" data-att-role="${role}" data-att-field="checkIn" aria-label="Прихід ${roleNames[role]} ${d}"></label>
                        <label><span>Відхід</span><input type="text" inputmode="numeric" maxlength="5" placeholder="ГГ:ХХ" data-time-mask class="att-time-input" value="${escapeAttr(cell.checkOut)}" data-att-day="${d}" data-att-role="${role}" data-att-field="checkOut" aria-label="Відхід ${roleNames[role]} ${d}"></label>
                        <label class="att-absence-field${absenceHidden}"><span>Відсутній з</span><input type="text" inputmode="numeric" maxlength="5" placeholder="ГГ:ХХ" data-time-mask class="att-time-input" value="${escapeAttr(cell.breakStart)}" data-att-day="${d}" data-att-role="${role}" data-att-field="breakStart" aria-label="Вийшов ${roleNames[role]} ${d}"></label>
                        <label class="att-absence-field${absenceHidden}"><span>Відсутній до</span><input type="text" inputmode="numeric" maxlength="5" placeholder="ГГ:ХХ" data-time-mask class="att-time-input" value="${escapeAttr(cell.breakEnd)}" data-att-day="${d}" data-att-role="${role}" data-att-field="breakEnd" aria-label="Повернувся ${roleNames[role]} ${d}"></label>
                        ${absenceAction}
                    </div>`;
                    calendarRolesHtml += `<div class="att-calendar-role role-${role} ${cellState}" data-att-cell="${d}-${role}">
                        <div class="att-calendar-role-name"><span class="att-mobile-role-dot" aria-hidden="true"></span>${roleNames[role]}</div>
                        <div class="att-calendar-times">
                            <input type="text" inputmode="numeric" maxlength="5" placeholder="Прихід" data-time-mask class="att-time-input" value="${escapeAttr(cell.checkIn)}" data-att-day="${d}" data-att-role="${role}" data-att-field="checkIn" aria-label="Прихід ${roleNames[role]} ${d}">
                            <input type="text" inputmode="numeric" maxlength="5" placeholder="Відхід" data-time-mask class="att-time-input" value="${escapeAttr(cell.checkOut)}" data-att-day="${d}" data-att-role="${role}" data-att-field="checkOut" aria-label="Відхід ${roleNames[role]} ${d}">
                            <span class="att-times-caption att-absence-field${absenceHidden}"><span class="material-symbols-rounded" aria-hidden="true">pause</span>Відсутність</span>
                            <input type="text" inputmode="numeric" maxlength="5" placeholder="з" data-time-mask class="att-time-input att-absence-field${absenceHidden}" value="${escapeAttr(cell.breakStart)}" data-att-day="${d}" data-att-role="${role}" data-att-field="breakStart" aria-label="Вийшов ${roleNames[role]} ${d}">
                            <input type="text" inputmode="numeric" maxlength="5" placeholder="до" data-time-mask class="att-time-input att-absence-field${absenceHidden}" value="${escapeAttr(cell.breakEnd)}" data-att-day="${d}" data-att-role="${role}" data-att-field="breakEnd" aria-label="Повернувся ${roleNames[role]} ${d}">
                        </div>
                        ${absenceAction}
                    </div>`;
                } else {
                    const breakText = cell.breakStart || cell.breakEnd ? ` · відсутність ${cell.breakStart || '—'}–${cell.breakEnd || '—'}` : '';
                    const text = (cell.checkIn || cell.checkOut) ? `${cell.checkIn || '—'}–${cell.checkOut || '—'}${breakText}` : '—';
                    html += `<td class="is-${role} att-readonly ${cellState}" data-att-cell="${d}-${role}">${text}</td>`;
                    mobileRolesHtml += `<div class="att-mobile-role role-${role} is-readonly ${cellState}" data-att-cell="${d}-${role}">
                        <div class="att-mobile-role-name"><span class="att-mobile-role-dot" aria-hidden="true"></span>${roleNames[role]}</div>
                        <strong>${text}</strong>
                    </div>`;
                    calendarRolesHtml += `<div class="att-calendar-role role-${role} is-readonly ${cellState}" data-att-cell="${d}-${role}">
                        <div class="att-calendar-role-name"><span class="att-mobile-role-dot" aria-hidden="true"></span>${roleNames[role]}</div>
                        <strong>${text}</strong>
                    </div>`;
                }
            });
            html += '</tr>';
            calendarHtml += `<article class="att-calendar-day ${dayState} ${isWeekend ? 'is-weekend' : ''} ${isToday ? 'is-today' : ''}" data-att-day-card="${d}" ${isToday ? 'aria-current="date"' : ''}>
                <header><strong>${d}</strong><span>${isToday ? 'Сьогодні' : dayName}</span></header>
                <div class="att-calendar-roles">${calendarRolesHtml}</div>
            </article>`;
            const mobileOpen = isToday || attMobileOpenDays.has(d);
            mobileHtml += `<article class="att-mobile-day ${dayState} ${isWeekend ? 'is-weekend' : ''} ${isToday ? 'is-today' : ''} ${mobileOpen ? '' : 'is-collapsed'}" data-att-day-card="${d}" ${isToday ? 'aria-current="date"' : ''}>
                <header><button type="button" class="att-mobile-day-toggle md-state-layer" data-att-mobile-toggle="${d}" aria-expanded="${mobileOpen}" aria-controls="att-mobile-roles-${d}"><strong>${d}</strong><span>${isToday ? 'Сьогодні' : dayName}</span>${workedRoles.length ? `<span class="att-mobile-day-roles" aria-label="Працювали: ${workedRoles.map(r => roleNames[r]).join(', ')}">${workedRoles.map(r => `<span class="att-mobile-role-dot role-dot-${r}"></span>`).join('')}</span>` : ''}<span class="material-symbols-rounded att-mobile-day-chevron" aria-hidden="true">expand_more</span></button></header>
                <div class="att-mobile-roles" id="att-mobile-roles-${d}">${mobileRolesHtml}</div>
            </article>`;
        }
        calendarHtml += adjacentDays.trailing.map(renderAdjacentDay).join('');
        body.innerHTML = html;
        calendar.innerHTML = calendarHtml;
        mobileList.innerHTML = mobileHtml;
        mobileList.querySelectorAll('[data-att-mobile-toggle]').forEach(button => {
            button.addEventListener('click', () => {
                const day = Number(button.dataset.attMobileToggle);
                const card = button.closest('.att-mobile-day');
                const open = card.classList.toggle('is-collapsed') === false;
                button.setAttribute('aria-expanded', String(open));
                if (open) attMobileOpenDays.add(day); else attMobileOpenDays.delete(day);
            });
        });
        if (editable) {
            document.querySelectorAll('#att-body [data-att-day], #att-calendar [data-att-day], #att-mobile-list [data-att-day]').forEach(input => {
                input.addEventListener('change', () => {
                    const d = input.dataset.attDay, role = input.dataset.attRole;
                    const rowCell = attGetCell(d, role);
                    const root = input.closest('[data-att-cell]');
                    const next = { ...rowCell };
                    root?.querySelectorAll('[data-att-field]').forEach(field => { next[field.dataset.attField] = field.value; });
                    if (Boolean(next.breakStart) !== Boolean(next.breakEnd)) return;
                    attSaveDay(d, role, next);
                });
            });
            document.querySelectorAll('[data-att-absence-action]').forEach(button => {
                button.addEventListener('click', () => {
                    const root = button.closest('[data-att-cell]');
                    if (!root) return;
                    if (button.dataset.attAbsenceAction === 'add') {
                        root.querySelectorAll('.att-absence-field').forEach(field => field.classList.remove('hidden'));
                        button.textContent = 'Прибрати відсутність';
                        button.dataset.attAbsenceAction = 'clear';
                        root.querySelector('[data-att-field="breakStart"]')?.focus();
                        return;
                    }
                    const first = root.querySelector('[data-att-field="breakStart"]');
                    const last = root.querySelector('[data-att-field="breakEnd"]');
                    if (!first || !last) return;
                    first.value = '';
                    last.value = '';
                    attSaveDay(first.dataset.attDay, first.dataset.attRole, { ...attGetCell(first.dataset.attDay, first.dataset.attRole), breakStart:'', breakEnd:'' });
                });
            });
        }
        attRenderStats();
    }

    function setSyncStatus(type, text) {
        const el = document.getElementById('sync-status');
        const cls = { loading: 'is-loading', ok: 'is-ok', error: 'is-error' };
        el.className = `journal-status-chip ${cls[type] || cls.ok}`;
        el.innerHTML = text;
        // Колір favicon показує стан синхронізації лише при прямому відкритті журналу:
        // у shell журнал живе в iframe, і його favicon ніхто не бачить.
        if (document.documentElement.classList.contains('in-shell')) return;
        const faviconColors = { loading: '%23f59e0b', ok: '%2322c55e', error: '%23ef4444' };
        const fLink = document.getElementById('favicon-link');
        if (fLink) fLink.href = `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect width='100' height='100' rx='20' fill='${faviconColors[type] || '%2322c55e'}'/><path d='M18 52 L50 24 L82 52' stroke='white' stroke-width='9' fill='none' stroke-linecap='round' stroke-linejoin='round'/><rect x='28' y='50' width='44' height='34' rx='5' fill='white'/><rect x='43' y='64' width='14' height='20' rx='2' fill='${faviconColors[type] || '%2322c55e'}'/></svg>`;
    }

    // Спільний "перехід на місяць" — раніше вантажив і рендерив журнал
    // чергувань (schedule), тепер лишає тільки те, що дійсно спільне для
    // всіх табів: рік/місяць, кеш фото на місяць і перерендер активного табу.
    async function initCalendar(afterSectionLoaded) {
        return runtimeController.initCalendar(afterSectionLoaded);
    }


    async function loadAllPhotosForMonth() {
        await photoController.load();
    }

    function getPhotosFromCache(day, role) {
        return photoController.get(day, role);
    }

    function compressImage(file, maxWidth = 1200, quality = 0.82) {
        return new Promise((resolve) => {
            const img = new Image();
            const url = URL.createObjectURL(file);
            img.onload = () => {
                URL.revokeObjectURL(url);
                let w = img.width, h = img.height;
                if (w > maxWidth) { h = Math.round(h * maxWidth / w); w = maxWidth; }
                const canvas = document.createElement('canvas');
                canvas.width = w; canvas.height = h;
                canvas.getContext('2d').drawImage(img, 0, 0, w, h);
                canvas.toBlob(blob => resolve(blob || file), 'image/jpeg', quality);
            };
            img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
            img.src = url;
        });
    }

    async function uploadPhotoMobile(day, role, file) {
        if (!file) return;
        await uploadPhoto(day, role, file);
    }

    async function uploadPhoto(day, role, file) {
        await photoController.upload(Number(day), role, file);
    }

    async function deletePhoto(id, url, day, role) {
        photoController.remove(id, url, Number(day), role);
    }

    function renderPhotoContainer(container, photos, day, role, isMobile = false) {
        container.innerHTML = photos.map(p => {
            const safeUrl = safeExternalUrl(p.url);
            if (!safeUrl) return '';
            return `
            <div class="journal-photo-item">
                <img src="${safeUrl}" alt="Фото запису за день ${day}" loading="lazy" class="photo-thumb tip-up" data-photo-action="open" data-photo-url="${safeUrl}" data-tip="Натисни для збільшення">
                <button type="button" data-photo-action="delete" data-photo-id="${escapeAttr(p.id)}" data-photo-url="${safeUrl}" data-photo-day="${day}" data-photo-role="${escapeAttr(role)}" data-tip="Видалити фото" aria-label="Видалити фото" class="tip-up journal-photo-delete"><span class="material-symbols-rounded" aria-hidden="true">close</span></button>
            </div>`;
        }).join('');
    }

    function openLightbox(url) {
        lightboxController.open(url);
    }
    function closeLightbox() {
        lightboxController.close();
    }
    function lightboxPrev() {
        lightboxController.previous();
    }
    function lightboxNext() {
        lightboxController.next();
    }
    lightboxController.bind();

    let dayDetailOpener = null;
    const dayDetailBackground = new Map();
    function closeDayDetail() {
        document.getElementById('day-detail-modal')?.classList.remove('open');
        dayDetailBackground.forEach((inert, element) => { element.inert = inert; });
        dayDetailBackground.clear();
        if (dayDetailOpener?.isConnected) dayDetailOpener.focus({ preventScroll: true });
        dayDetailOpener = null;
    }

    // Спільний хелпер: якщо модалка деталізації дня зараз відкрита саме для цього
    // контексту/дня — перебудувати її вміст (щоб чекбокси/поля всередині модалки одразу
    // відображали ефект щойно зробленої зміни, а не лише після закриття й повторного відкриття).
    function refreshOpenDayDetail(context, day) {
        const modal = document.getElementById('day-detail-modal');
        if (!modal || !modal.classList.contains('open')) return;
        if (modal.dataset.context !== context || modal.dataset.day !== String(day)) return;
        if (context === 'garbage') gOpenDayDetail(day);
    }

    // СВАЙП-ЗАКРИТТЯ модалки дня — тягнеш за ручку або заголовок вниз, відпускаєш —
    // якщо протягнув достатньо (або досить швидко) — закривається, інакше повертається на місце.
    function bindDayDetailSwipe() {
        const sheet = document.querySelector('.day-detail-sheet');
        const body = document.querySelector('.day-detail-body');
        const handleZones = [document.querySelector('.day-detail-sheet-handle'), document.querySelector('.day-detail-header')].filter(Boolean);
        if (!sheet) return;
        let startY = 0, deltaY = 0, dragging = false, fromBody = false, startTime = 0;

        // Ручка/заголовок завжди тягнуться. .day-detail-body теж — але лише коли він
        // прокручений до самого верху (інакше свайп вниз означав би "прокрутити вміст",
        // а не "закрити день"): якщо перший рух пальця вгору (гортання вниз по списку),
        // перемикаємось назад на звичайний скрол замість закриття.
        function onStart(isBody) {
            return (e) => {
                if (isBody && body.scrollTop > 0) { dragging = false; return; }
                dragging = true;
                fromBody = isBody;
                startY = e.touches[0].clientY;
                deltaY = 0;
                startTime = Date.now();
                sheet.style.transition = 'none';
            };
        }
        function onMove(e) {
            if (!dragging) return;
            const rawDelta = e.touches[0].clientY - startY;
            if (fromBody && rawDelta < 0) { dragging = false; sheet.style.transform = ''; return; }
            deltaY = Math.max(0, rawDelta);
            if (deltaY > 0) {
                if (fromBody && e.cancelable) e.preventDefault();
                sheet.style.transform = `translateY(${deltaY}px)`;
            }
        }
        function onEnd() {
            if (!dragging) return;
            dragging = false;
            sheet.style.transition = '';
            const elapsed = Date.now() - startTime;
            const velocity = deltaY / Math.max(elapsed, 1);
            sheet.style.transform = '';
            if (deltaY > 110 || (deltaY > 24 && velocity > 0.55)) closeDayDetail();
        }
        handleZones.forEach((zone) => {
            zone.addEventListener('touchstart', onStart(false), { passive: true });
            zone.addEventListener('touchmove', onMove, { passive: true });
            zone.addEventListener('touchend', onEnd);
            zone.addEventListener('touchcancel', onEnd);
        });
        if (body) {
            body.addEventListener('touchstart', onStart(true), { passive: true });
            body.addEventListener('touchmove', onMove, { passive: false });
            body.addEventListener('touchend', onEnd);
            body.addEventListener('touchcancel', onEnd);
        }
    }

    function changeTheme(themeName) {
        themeName = saveOsbbTheme(localStorage, themeName);
        document.body.className = themeName + ' journal-body';
        const isDark = themeName === 'theme-dark';
        document.getElementById('journalThemeLabel').textContent = isDark ? 'Темна' : 'Світла';
        // Оновлюємо колір рядка стану браузера/PWA
        // Ті самі значення, що --md-sys-color-background у shared/material-tokens.css.
        const themeColors = { 'theme-light': '#f4f7fb', 'theme-dark': '#121214' };
        const metaColor = document.getElementById('meta-theme-color');
        if (metaColor) metaColor.setAttribute('content', themeColors[themeName] || themeColors['theme-light']);
    }
    function toggleTheme() {
        changeTheme(nextOsbbTheme(document.body.classList.contains('theme-dark') ? 'theme-dark' : 'theme-light'));
    }

    function bindOsbbStaticControls() {
        document.querySelectorAll('[data-lock-digit]').forEach((button) => {
            button.addEventListener('click', () => lockController.press(button.dataset.lockDigit));
        });
        document.querySelector('[data-lock-delete]')?.addEventListener('click', lockController.deleteDigit);

        document.querySelectorAll('[data-pin-modal-digit]').forEach((button) => {
            button.addEventListener('click', () => pinModalController.press(button.dataset.pinModalDigit));
        });
        document.querySelector('[data-pin-modal-cancel]')?.addEventListener('click', pinModalController.cancel);
        document.querySelector('[data-pin-modal-delete]')?.addEventListener('click', pinModalController.deleteDigit);
        document.getElementById('pin-modal')?.addEventListener('keydown', pinModalController.handleKeydown);

        document.querySelector('[data-theme-toggle]')?.addEventListener('click', toggleTheme);
        const pinToggle = document.querySelector('[data-security-pin]');
        const autoLockToggle = document.querySelector('[data-security-auto-lock]');
        const readSecurityFlag = key => localStorage.getItem(key) !== '0';
        const notifySecurityChanged = () => window.parent?.postMessage({ type:'osbb:security-settings-changed' }, window.location.origin);
        if (pinToggle) {
            pinToggle.checked = readSecurityFlag('osbb_pin_enabled');
            pinToggle.addEventListener('change', () => {
                localStorage.setItem('osbb_pin_enabled', pinToggle.checked ? '1' : '0');
                if (!pinToggle.checked && autoLockToggle) {
                    autoLockToggle.checked = false;
                    localStorage.setItem('osbb_auto_lock_enabled', '0');
                }
                notifySecurityChanged();
            });
        }
        if (autoLockToggle) {
            autoLockToggle.checked = readSecurityFlag('osbb_auto_lock_enabled') && readSecurityFlag('osbb_pin_enabled');
            autoLockToggle.addEventListener('change', () => {
                localStorage.setItem('osbb_auto_lock_enabled', autoLockToggle.checked ? '1' : '0');
                notifySecurityChanged();
            });
        }
        // Тему й безпеку можна змінити й у налаштуваннях shell — підхоплюємо без перезавантаження.
        window.addEventListener('storage', (event) => {
            if (event.key === 'selected_theme' && event.newValue) changeTheme(event.newValue);
            if (event.key === 'osbb_pin_enabled' || event.key === 'osbb_auto_lock_enabled') {
                if (pinToggle) pinToggle.checked = readSecurityFlag('osbb_pin_enabled');
                if (autoLockToggle) autoLockToggle.checked = readSecurityFlag('osbb_auto_lock_enabled') && readSecurityFlag('osbb_pin_enabled');
            }
        });
        document.querySelectorAll('[data-calendar-select]').forEach((select) => {
            select.addEventListener('change', () => initCalendar());
        });
        document.querySelectorAll('[data-month-step]').forEach((button) => {
            button.addEventListener('click', () => stepMonth(Number(button.dataset.monthStep)));
        });
        document.querySelectorAll('[data-osbb-tab]').forEach((button) => {
            button.addEventListener('click', () => requestTab(button.dataset.osbbTab));
        });
        document.querySelector('[data-attendance-export]')?.addEventListener('click', attExportExcel);
        document.querySelectorAll('[data-shift-action]').forEach((button) => {
            const handlers = {
                'previous-month': () => shiftChangeMonth(-1),
                'next-month': () => shiftChangeMonth(1),
                'close-editor': shiftCloseEditor,
                'save-day': shiftSaveDay,
                'reset-month': shiftResetMonth,
                'edit-names': shiftOpenNameEditor,
                'close-names': shiftCloseNameEditor,
                'save-names': shiftSaveNames,
            };
            const handler = handlers[button.dataset.shiftAction];
            if (handler) button.addEventListener('click', handler);
        });
        document.getElementById('shift-calendar')?.addEventListener('click', event => {
            const day = event.target.closest('[data-shift-date]');
            if (day) shiftOpenEditor(day.dataset.shiftDate);
        });
        document.getElementById('shift-name-editor')?.addEventListener('keydown', shiftTrapNameEditorFocus);
        document.querySelectorAll('.shift-chip-row').forEach(container => {
            container.addEventListener('click', event => {
                const chip = event.target.closest('[data-shift-person][data-shift-type]');
                if (chip) shiftToggleChip(chip.dataset.shiftPerson, chip.dataset.shiftType);
            });
        });
        document.getElementById('shift-editor')?.addEventListener('click', event => {
            if (event.target === event.currentTarget) shiftCloseEditor();
        });
        document.getElementById('shift-editor')?.addEventListener('keydown', shiftTrapEditorFocus);

        const actionHandlers = {
            'garbage-clear-month': gClearMonth,
            'garbage-today': () => openJournalToday('garbage'),
            'go-today': () => showCalendarDate(new Date()),
            'refresh-data': refreshData,
        };
        document.getElementById('elevator-add-form')?.addEventListener('submit', saveElevatorVisit);
        document.getElementById('elevator-list')?.addEventListener('click', (event) => {
            const button = event.target.closest('[data-action="elevator-delete"]');
            if (!button) return;
            void elevatorController.remove(button.dataset.elevatorId);
        });
        document.querySelectorAll('[data-action]').forEach((button) => {
            const handler = actionHandlers[button.dataset.action];
            if (handler) button.addEventListener('click', handler);
        });

        document.querySelector('[data-lightbox-backdrop]')?.addEventListener('click', (event) => {
            if (event.target === event.currentTarget || event.target.id === 'lightbox-img') closeLightbox();
        });
        document.querySelectorAll('[data-lightbox-action]').forEach((button) => {
            const handlers = { prev: lightboxPrev, next: lightboxNext, close: closeLightbox };
            const handler = handlers[button.dataset.lightboxAction];
            if (handler) button.addEventListener('click', handler);
        });
        document.querySelector('[data-day-detail-backdrop]')?.addEventListener('click', (event) => {
            if (event.target === event.currentTarget) closeDayDetail();
        });
        document.querySelector('[data-day-detail-close]')?.addEventListener('click', closeDayDetail);
        document.addEventListener('keydown', (event) => {
            const dayModal = document.getElementById('day-detail-modal');
            if (dayModal?.classList.contains('open')) {
                if (event.key === 'Escape') { event.preventDefault(); closeDayDetail(); }
                if (event.key === 'Tab') {
                    const focusable = [...dayModal.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex="0"]')].filter(el => el.getClientRects().length);
                    const first = focusable[0] || dayModal, last = focusable.at(-1) || dayModal;
                    if (!dayModal.contains(document.activeElement) || (event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last)) {
                        event.preventDefault(); (event.shiftKey ? last : first).focus();
                    }
                }
            }
            if (event.key === 'Escape' && document.getElementById('shift-editor')?.classList.contains('is-open')) shiftCloseEditor();
        });
    }

    function bindOsbbPhotoActions() {
        document.addEventListener('click', (event) => {
            const trigger = event.target.closest('[data-photo-action]');
            if (!trigger) return;
            event.preventDefault();
            if (trigger.dataset.photoAction === 'open') {
                openLightbox(trigger.dataset.photoUrl || '');
                return;
            }
            if (trigger.dataset.photoAction === 'delete') {
                deletePhoto(
                    trigger.dataset.photoId,
                    trigger.dataset.photoUrl,
                    Number(trigger.dataset.photoDay),
                    trigger.dataset.photoRole
                );
            }
        });
        // Завантаження фото з day-detail-modal (диспетчер/сміття рендерять свої
        // поля <input type="file" data-journal-action="photo-upload-mobile"> всередині неї).
        document.getElementById('day-detail-body')?.addEventListener('change', (event) => {
            const field = event.target.closest('[data-journal-action="photo-upload-mobile"]');
            if (!field) return;
            const day = Number(field.dataset.day);
            const role = field.dataset.role;
            Array.from(field.files || []).forEach((file) => uploadPhotoMobile(day, role, file));
            field.value = '';
        });
    }

    function formatTimeMaskInput(input) {
        input.value = formatTimeMaskValue(input.value);
    }

    function bindGarbageEntryActions() {
        // att-body (Табель) теж використовує масковані ГГ:ХХ поля (data-time-mask) —
        // додано сюди лише заради спільного input/blur форматування, не g-специфічної логіки.
        ['g-days-list', 'day-detail-body', 'att-body', 'att-calendar', 'att-mobile-list'].forEach((id) => {
            const container = document.getElementById(id);
            if (!container) return;
            container.addEventListener('input', (event) => {
                if (event.target.matches('[data-time-mask]')) formatTimeMaskInput(event.target);
            });
            container.addEventListener('blur', (event) => {
                const field = event.target;
                if (!field.matches?.('[data-time-mask]')) return;
                if (field.value && !isCompleteTimeValue(field.value)) field.value = '';
            }, true);
            container.addEventListener('change', (event) => {
                const field = event.target.closest('[data-g-action]');
                if (!field) return;
                const day = field.dataset.gDay;
                const type = field.dataset.gType;
                if (field.dataset.gAction === 'row-update') {
                    gUpdateRow(day, field.dataset.gField, field.value);
                }
                if (field.dataset.gAction === 'type-toggle') {
                    const countInput = document.getElementById(`g-cnt-${day}-${type}`);
                    const nextValue = field.checked
                        ? (field.dataset.gHasCount === '1' ? (countInput?.value || 1) : 1)
                        : 0;
                    gUpdateType(day, type, nextValue);
                }
                if (field.dataset.gAction === 'type-count') {
                    gUpdateType(day, type, field.value);
                }
                refreshOpenDayDetail('garbage', day);
            });
        });
    }

    const savedTheme = loadOsbbTheme(localStorage);
    changeTheme(savedTheme);

    setTimeout(() => {
        const splash = document.getElementById('intro-splash');
        if(splash) splash.addEventListener('animationend', () => splash.classList.add('hidden'));
    }, 100);

    (function() {
        let sx = 0, sy = 0, moving = false;
        const hint = document.getElementById('swipe-hint');
        let hintTimer = null;

        function showHint(text) {
            hint.textContent = text;
            hint.classList.add('show');
            clearTimeout(hintTimer);
            hintTimer = setTimeout(() => hint.classList.remove('show'), 900);
        }

        document.addEventListener('touchstart', e => {
            if (document.getElementById('lightbox').classList.contains('open')) return;
            if (currentTab === 'tabel') { moving = false; return; }
            sx = e.touches[0].clientX;
            sy = e.touches[0].clientY;
            moving = false;
        }, { passive: true });

        document.addEventListener('touchmove', e => {
            if (document.getElementById('lightbox').classList.contains('open')) return;
            if (currentTab === 'tabel') return;
            const dx = e.touches[0].clientX - sx;
            const dy = e.touches[0].clientY - sy;
            if (!moving && Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 15) moving = true;
        }, { passive: true });

        document.addEventListener('touchend', e => {
            if (document.getElementById('lightbox').classList.contains('open')) return;
            if (currentTab === 'tabel') return;
            if (!moving) return;
            const dx = e.changedTouches[0].clientX - sx;
            const dy = e.changedTouches[0].clientY - sy;
            if (Math.abs(dx) < 60 || Math.abs(dy) > Math.abs(dx)) return;
            if (dx < 0) { showHint('Наступний місяць'); stepMonth(1); }
            else         { showHint('Попередній місяць'); stepMonth(-1); }
        }, { passive: true });
    })();

    // Розреєструвати тільки SW журналу і не чіпати shell/склад.
    if ('serviceWorker' in navigator) {
        try {
            navigator.serviceWorker.register('/Osbb/sw.js?v=10', { scope: '/Osbb/', updateViaCache: 'none' })
                .then(registration => registration.update()).catch(() => {});
            navigator.serviceWorker.getRegistrations().then(regs => {
                regs.forEach(r => {
                    const scopePath = new URL(r.scope).pathname;
                    if (scopePath.startsWith('/Osbb/osbb/')) r.unregister();
                });
            }).catch(() => {});
            if ('caches' in window) {
                caches.keys().then(keys => keys
                    .filter(k => k.startsWith('osbb-journal'))
                    .forEach(k => caches.delete(k))
                ).catch(() => {});
            }
        } catch(e) {}
    }

    // ==========================================
    // ЖУРНАЛ ВИВОЗУ СМІТТЯ
    // Таблиця Supabase: garbage (month_key TEXT PK, data JSONB)
    // ==========================================


    const garbageController = createOsbbGarbageController({
        document, storage:localStorage, isPreview:IS_PREVIEW,
        getMonth:() => ({ year:currentYear, month:currentMonth }), getCurrentTab:() => currentTab,
        readOffline:readOsbbOfflineValue, writeOffline:writeOsbbOfflineValue, removeOffline:removeOsbbOfflineValue,
        fetchMonth:async monthKey => db.from('garbage').select('data').eq('month_key', monthKey).single(),
        upsertMonth:row => db.from('garbage').upsert(row), fetchYear:() => db.from('garbage').select('month_key,data'),
        saveDay:(args, requestOptions) => db.rpcResult('save_garbage_day', args, requestOptions),
        resetMonth:args => db.rpc('reset_month', args),
        requestResetPin:callback => showPinModal('Скидання сміття', 'PIN для очищення місяця', callback, true),
        render:() => { gData = garbageController.getData(); gRender(); },
    });
    let gData = garbageController.getData();
    // Незбережені дні сміття дописуємо на сервер, коли сторінку згортають/закривають
    // або коли повертається мережа (див. flush у osbb-garbage-controller).
    const flushGarbage = () => { garbageController.flush().catch(error => console.warn('garbage flush failed:', error)); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushGarbage(); });
    window.addEventListener('pagehide', flushGarbage);
    window.addEventListener('online', () => { garbageController.flush({ keepalive:false }).catch(error => console.warn('garbage flush failed:', error)); });
    const gInitTab = () => garbageController.init();
    const gUpdateRow = (day, field, value) => garbageController.updateRow(day, field, value);
    const gUpdateType = (day, type, value) => garbageController.updateType(day, type, value);

    function gRender() {
        gRenderDaysList();
        gRenderStats();
        gRenderChart();
    }

    // Незалежне завантаження даних сміття для дашборду (без перемикання вкладки) —
    // прогріває gData заздалегідь, щоб вкладка "Сміття" відкривалась без затримки.
    const gInitDashboard = () => garbageController.initDashboard();

    function gBuildDayBodyHtml(day) {
        const row = gData[day] || { time:'', worker:'', types:{} };
        const types = row.types || {};
        return `
            <div class="garbage-field-grid">
                <div>
                    <div class="garbage-field-label"><span class="material-symbols-rounded journal-inline-icon" aria-hidden="true">schedule</span>Час</div>
                    <input type="text" inputmode="numeric" maxlength="5" placeholder="ГГ:ХХ" value="${escapeAttr(row.time||'')}" data-g-action="row-update" data-g-day="${day}" data-g-field="time" data-time-mask aria-label="Час вивозу сміття за день ${day}"
                        class="garbage-field-input">
                </div>
                <div>
                    <div class="garbage-field-label"><span class="material-symbols-rounded journal-inline-icon" aria-hidden="true">person</span>Працівник</div>
                    <select data-g-action="row-update" data-g-day="${day}" data-g-field="worker" aria-label="Працівник сміття за день ${day}"
                        class="garbage-field-input">
                        <option value="">—</option>
                        ${Object.entries(gWorkerNames).map(([k,v]) => `<option value="${k}" ${row.worker===k?'selected':''}>${v}</option>`).join('')}
                    </select>
                </div>
            </div>
            <div class="garbage-types-heading">
                <span>Що вивезли</span>
                <span class="garbage-types-support">Можна вибрати кілька типів</span>
            </div>
            <div class="garbage-type-grid">
                ${Object.entries(gTypeLabels).map(([k,label]) => {
                    const checked = (parseInt(types[k]) || 0) > 0;
                    const val = types[k] || '';
                    const hasCount = k === 'bins';
                    const meta = gTypeMeta[k];
                    return `
                    <div class="garbage-type-card">
                        <label class="garbage-type-select md-state-layer">
                            <input type="checkbox" ${checked?'checked':''} class="garbage-type-input sr-only"
                                data-g-action="type-toggle" data-g-day="${day}" data-g-type="${k}" data-g-has-count="${hasCount ? '1' : '0'}"
                                aria-label="${label}, відмітити вивіз за день ${day}">
                            <span class="garbage-type-icon" aria-hidden="true"><span class="material-symbols-rounded">${meta.icon}</span></span>
                            <span class="garbage-type-copy">
                                <strong>${label}</strong>
                                <small>${meta.description}</small>
                            </span>
                            <span class="garbage-type-indicator" aria-hidden="true"><span class="material-symbols-rounded">check</span></span>
                        </label>
                        ${hasCount ? `<label class="garbage-bin-count">
                            <span>Кількість баків</span>
                            <input id="g-cnt-${day}-${k}" type="number" min="1" max="99" placeholder="0" value="${escapeAttr(String(val))}"
                                data-g-action="type-count" data-g-day="${day}" data-g-type="${k}" aria-label="Кількість баків за день ${day}"
                                ${checked ? '' : 'disabled'}>
                        </label>` : ''}
                    </div>`;
                }).join('')}
            </div>`;
    }

    function gOpenDayDetail(day) {
        const modal = document.getElementById('day-detail-modal');
        const titleEl = document.getElementById('day-detail-title');
        const bodyEl = document.getElementById('day-detail-body');
        if (!modal || !titleEl || !bodyEl) return;
        const wasOpen = modal.classList.contains('open');
        const focusedField = document.activeElement?.dataset?.gField;
        const d = parseInt(day, 10);
        const dateObj = new Date(currentYear, currentMonth, d);
        const dayName = dateObj.toLocaleDateString('uk-UA', { weekday: 'long' });
        const isWeekend = dateObj.getDay() === 0 || dateObj.getDay() === 6;
        titleEl.innerHTML = `${day} <span class="${isWeekend ? 'day-detail-weekend' : ''}">${dayName}</span>`;
        bodyEl.innerHTML = gBuildDayBodyHtml(day);
        bodyEl.querySelectorAll('select[data-g-field="worker"]').forEach((sel) => enhanceSelect(sel));
        modal.dataset.day = day;
        modal.dataset.context = 'garbage';
        modal.classList.add('open');
        if (!wasOpen) {
            dayDetailOpener = document.activeElement;
            for (const element of document.body.children) {
                if (element === modal || element.tagName === 'SCRIPT' || element.id === 'ios-toast') continue;
                dayDetailBackground.set(element, element.inert); element.inert = true;
            }
            modal.querySelector('input')?.focus({ preventScroll: true });
        } else if (focusedField) bodyEl.querySelector(`[data-g-field="${focusedField}"]`)?.focus({ preventScroll: true });
    }

    // Календарна сітка сміття — той самий вигляд, що й у Журналі: квадрати днів,
    // клік відкриває day-detail-modal з часом/працівником/типами сміття за цей день.
    function gRenderDaysList() {
        const container = document.getElementById('g-days-list');
        if (!container) return;
        container.innerHTML = '';
        const daysInMonth = calendarMonthDays(currentYear, currentMonth);
        const firstDow = sundayFirstDayOffset(currentYear, currentMonth);
        const leadingBlanks = (firstDow + 6) % 7;

        const weekdayRow = document.createElement('div');
        weekdayRow.className = 'month-grid-weekdays';
        weekdayRow.innerHTML = ['Пн','Вт','Ср','Чт','Пт','Сб','Нд'].map(w => `<span>${w}</span>`).join('');
        container.appendChild(weekdayRow);

        const grid = document.createElement('div');
        grid.className = 'month-grid';
        container.appendChild(grid);

        for (let i = 0; i < leadingBlanks; i++) {
            const blank = document.createElement('div');
            blank.className = 'month-grid-cell is-empty';
            blank.setAttribute('aria-hidden', 'true');
            grid.appendChild(blank);
        }

        for (let d = 1; d <= daysInMonth; d++) {
            const day = String(d).padStart(2,'0');
            const row = gData[day] || { time:'', worker:'', types:{} };
            const types = row.types || {};
            const dateObj = new Date(currentYear, currentMonth, d);
            const isWeekend = dateObj.getDay() === 0 || dateObj.getDay() === 6;
            const isToday2 = d === todayDay && currentMonth === todayMonth && currentYear === todayYear;
            const activeTypes = Object.entries(types).filter(([, value]) => (parseInt(value) || 0) > 0);
            const hasAny = activeTypes.length > 0;
            const typeSummary = activeTypes.map(([type, value]) => {
                const count = parseInt(value) || 0;
                const label = gTypeLabels[type] || type;
                return type === 'bins' && count > 0 ? `${label}: ${count}` : label;
            }).join(', ');
            const typeDots = activeTypes.map(([type]) => `<span class="month-grid-dot month-grid-dot-garbage-${escapeAttr(type)}" aria-hidden="true"></span>`).join('');
            const dowLabel = dateObj.toLocaleDateString('uk-UA', { weekday: 'long' });

            const cell = document.createElement('button');
            cell.type = 'button';
            cell.className = 'month-grid-cell' + (isWeekend ? ' is-weekend' : '') + (isToday2 ? ' is-today' : '') + (hasAny ? ' has-shifts' : '');
            cell.setAttribute('aria-label', `${d} ${dowLabel}${hasAny ? `, є вивіз сміття: ${typeSummary}` : ', порожньо'} — відкрити день`);
            cell.setAttribute('aria-haspopup', 'dialog');
            cell.innerHTML = `<span class="month-grid-day">${d}</span><span class="month-grid-dots">${typeDots}</span>`;
            cell.addEventListener('click', () => gOpenDayDetail(day));
            grid.appendChild(cell);
        }
    }

    function gRenderStats() {
        const daysInMonth = calendarMonthDays(currentYear, currentMonth);
        let total = 0, days = 0, plasticDays = 0, glassDays = 0;
        for (let d = 1; d <= daysInMonth; d++) {
            const day = String(d).padStart(2,'0');
            const row = gData[day];
            if (!row || !row.types) continue;
            const dayTotal = parseInt(row.types.bins) || 0;
            if (dayTotal > 0) { total += dayTotal; days++; }
            if ((parseInt(row.types.plastic) || 0) > 0) plasticDays++;
            if ((parseInt(row.types.glass) || 0) > 0) glassDays++;
        }
        const totalEl = document.getElementById('g-total-month');
        const daysEl = document.getElementById('g-total-days');
        const plasticEl = document.getElementById('g-total-plastic');
        const glassEl = document.getElementById('g-total-glass');
        if (totalEl) totalEl.textContent = total;
        if (daysEl) daysEl.textContent = days;
        if (plasticEl) plasticEl.textContent = plasticDays;
        if (glassEl) glassEl.textContent = glassDays;
    }

    async function gRenderChart() {
        const container = document.getElementById('g-chart');
        if (!container) return;

        await garbageController.loadYear(currentYear);
        const monthlyTotals = garbageController.monthlyTotals(currentYear);

        const maxVal = Math.max(...monthlyTotals, 1);
        container.innerHTML = monthlyTotals.map((val, i) => {
            const h = Math.max(4, Math.round((val / maxVal) * 68));
            const isCur = i === currentMonth;
            return `<div class="g-chart-col">
                <div class="g-chart-value${isCur ? ' is-current' : ''}">${val||''}</div>
                <div class="g-chart-bar${isCur ? ' is-current' : ''}" style="height:${h}px"></div>
                <div class="g-chart-label">${gMonths[i].slice(0,3)}</div>
            </div>`;
        }).join('');
    }

    const gClearMonth = () => garbageController.clearMonth();
    // ==========================================
    // PIN MODAL
    // ==========================================
    function showPinModal(title, sub, callback, danger = false, verifyRpc = 'verify_reset_pin') {
        pinModalController.show(callback, { title, subtitle: sub, danger, verifyRpc });
    }

    const defaultOperatorName = 'Керування';
    // ЛІФТЕР: короткий журнал відміток у вкладці «Виконані роботи».
    // Один рядок на місяць у elevator_visits,
    // data — масив {id, day, text, createdAt, createdBy}.
    // ==========================================

    const elevatorController = createOsbbElevatorController({
        document, storage:localStorage, isPreview:IS_PREVIEW,
        getMonth:()=>({year:currentYear,month:currentMonth}), getAuthor:()=>staffSession?.name || defaultOperatorName,
        readOffline:readOsbbOfflineValue, writeOffline:writeOsbbOfflineValue,
        fetchMonth:async key=>db.from('elevator_visits').select('data,updated_at').eq('month_key',key).maybeSingle(),
        writeMonth:async (row, previous)=>{
            if (previous === null) {
                const { error } = await db.from('elevator_visits').insert(row);
                return { error, conflict: error?.code === '23505' || error?.message?.includes('"code":"23505"') };
            }
            const updatedAt = new Date(Math.max(Date.now(), Date.parse(previous) + 1)).toISOString();
            const { data, error } = await db.from('elevator_visits').update({data:row.data,updated_at:updatedAt})
                .eq('month_key',row.month_key).eq('updated_at',previous);
            return { error, conflict: !error && data?.length === 0 };
        }, render:elevatorRender, showToast,
        onEntriesChanged:value=>{elevatorData=value;},
    });

    let elevatorFormMonth = '';

    async function elevatorInitTab() {
        return elevatorController.init();
    }

    async function saveElevatorVisit(event) {
        event.preventDefault();
        const form = event.currentTarget;
        const dateInput = document.getElementById('elevator-new-date');
        const textInput = document.getElementById('elevator-new-text');
        const button = form.querySelector('button[type="submit"]');
        if (button.disabled) return;
        const visibleMonth = zeroBasedMonthKey(currentYear, currentMonth);
        const draftDate = dateInput.value;
        const draftText = textInput.value;
        button.disabled = true;
        try {
            const visit = await elevatorController.add(draftDate, draftText);
            if (!visit) return;
            if (textInput.value === draftText && dateInput.value === draftDate) textInput.value = '';
            if (currentTab === 'completed-work' && visibleMonth === zeroBasedMonthKey(currentYear, currentMonth)
                && !isCalendarMonth(currentYear, currentMonth, visit)) {
                elevatorFormMonth = zeroBasedMonthKey(visit.getFullYear(), visit.getMonth());
                await showCalendarDate(visit);
            }
        } finally {
            button.disabled = false;
        }
    }

    function elevatorRender() {
        const dateInput = document.getElementById('elevator-new-date');
        const list = document.getElementById('elevator-list');
        if (!dateInput || !list) return;
        const monthKey = zeroBasedMonthKey(currentYear, currentMonth);
        if (elevatorFormMonth !== monthKey) {
            elevatorFormMonth = monthKey;
            if (!document.getElementById('elevator-new-text').value.trim()) {
                dateInput.value = completedWorkDefaultDate(currentYear, currentMonth);
            }
        }
        document.getElementById('elevator-list-month').textContent = `${monthNames[currentMonth]} ${currentYear}`;

        const sorted = sortElevatorEntries(elevatorData);
        list.innerHTML = sorted.length ? sorted.map(entry => `
            <div class="elevator-entry">
                <span class="elevator-entry-day">${String(entry.day).padStart(2, '0')}</span>
                <span class="elevator-entry-text">${escapeHtml(entry.text)}</span>
                <button type="button" class="journal-icon-btn md-state-layer" data-tip="Видалити" data-action="elevator-delete" data-elevator-id="${escapeAttr(entry.id)}" aria-label="Видалити запис"><span class="material-symbols-rounded" aria-hidden="true">delete</span></button>
            </div>
        `).join('') : '<div class="staff-login-loading">Записів цього місяця ще немає</div>';
    }

    // ==========================================
    // ОНОВИТИ ДАНІ (примусовий refresh)
    // ==========================================
    async function refreshData() {
        const btn = document.getElementById('btn-refresh');
        if (btn) { btn.style.animation = 'spin 0.6s linear'; btn.disabled = true; }
        garbageController.resetLoaded();
        await initCalendar();
        if (btn) { btn.style.animation = ''; btn.disabled = false; }
        showToast('Дані оновлено');
    }

    // ==========================================
    // ============================================================
    // iOS TOAST повідомлення
    // ============================================================
    let toastTimer = null;
    const TOAST_ICON_CHECK = '<span class="material-symbols-rounded journal-inline-icon" aria-hidden="true">done</span>';
    const TOAST_ICON_WARN  = '<span class="material-symbols-rounded journal-inline-icon" aria-hidden="true">warning</span>';
    const TOAST_ICON_TRASH = '<span class="material-symbols-rounded journal-inline-icon" aria-hidden="true">delete</span>';
    const TOAST_ICON_ERROR = '<span class="material-symbols-rounded journal-inline-icon" aria-hidden="true">close</span>';
    function showToast(msg, icon = TOAST_ICON_CHECK, duration = 2500) {
        const el = document.getElementById('ios-toast');
        if (!el) return;
        const isError = icon === TOAST_ICON_ERROR || icon === TOAST_ICON_WARN
            || (icon === TOAST_ICON_CHECK && /(^|\s)(не\s|немає|помилк|недоступн)/iu.test(msg));
        if (isError && icon === TOAST_ICON_CHECK) icon = TOAST_ICON_ERROR;
        el.innerHTML = `<span class="toast-icon-badge"${isError ? ' data-error' : ''}>${icon}</span>${escapeHtml(msg)}`;
        el.style.opacity = '1';
        el.style.transform = 'translateX(-50%) translateY(0)';
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
            el.style.opacity = '0';
            el.style.transform = 'translateX(-50%) translateY(20px)';
        }, duration);
    }

    // Виклик toast при збереженні — перехопити setSyncStatus 'ok'
    const _origSetSyncStatus = setSyncStatus;
    setSyncStatus = function(type, text) {
        _origSetSyncStatus(type, text);
        if (type === 'ok' && text.includes('Синхронізовано')) showToast('Дані оновлено', TOAST_ICON_CHECK);
    };

    // ============================================================
    // ВИКОНАНІ РОБОТИ — окремий факт виконання
    // ============================================================
    const completedWorkRoleLabels = { electrician:'Електрик', janitor:'Двірник', plumber:'Сантехнік', security:'Охорона' };
    let selectedCompletedWorkId = '';
    let revealCompletedWork = false;
    const completedWorkStatus = type => {
        const el = document.getElementById('completed-work-status'); if (!el) return;
        const states = { loading:['is-loading','Синхронізація…'], ok:['is-ok','Синхронізовано'], error:['is-error','Помилка'] };
        const [className,label] = states[type] || states.ok; el.className = `journal-status-chip ${className}`; el.textContent = label;
    };
    function completedWorkScope() {
        if (selectedCompletedWorkId) return `work:${selectedCompletedWorkId}`;
        return document.getElementById('completed-work-search')?.value.trim()
            ? 'history' : `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}`;
    }
    async function loadCompletedWorkRows(scope) {
        const fields = 'id,work_date,worker_role,description,note';
        if (scope.startsWith('work:')) return db.from('completed_work').select(fields).eq('id', scope.slice(5)).limit(1);
        const pageSize = 200;
        const rows = [];
        for (let offset = 0; ; offset += pageSize) {
            const query = db.from('completed_work').select(fields)
                .order('work_date', {ascending:false}).order('id', {ascending:false}).limit(pageSize).offset(offset);
            if (scope !== 'history') {
                const [year, month] = scope.split('-').map(Number);
                query.gte('work_date', `${scope}-01`).lte('work_date', `${scope}-${calendarMonthDays(year, month - 1)}`);
            }
            const {data, error} = await query;
            if (error) return {data:null,error};
            rows.push(...data);
            if (data.length < pageSize || scope !== completedWorkScope()) return {data:rows,error:null};
        }
    }
    function revealCompletedWorkResult(list) {
        if (!revealCompletedWork || currentTab !== 'completed-work' || !list.getClientRects().length) return;
        revealCompletedWork = false;
        const target = list.querySelector('[data-completed-work-id]') ?? list;
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'center' });
    }
    function completedWorkRender(entries = completedWorkController.getEntries()) {
        const list = document.getElementById('completed-work-list'); if (!list) return;
        document.getElementById('completed-work-back').classList.toggle('hidden', !selectedCompletedWorkId);
        const status = completedWorkController.getStatus();
        if (status === 'loading' || status === 'idle') {
            if (selectedCompletedWorkId && list.contains(document.activeElement)
                && document.activeElement?.matches('[data-completed-work-id]')) revealCompletedWork = true;
            list.setAttribute('aria-busy', 'true');
            list.innerHTML = '<div class="completed-work-empty" aria-hidden="true"><span class="skel"></span></div>';
            return;
        }
        list.removeAttribute('aria-busy');
        const query = document.getElementById('completed-work-search')?.value.trim();
        const filtered = filterCompletedWork(entries, query, document.getElementById('completed-work-filter')?.value || 'all');
        if (!filtered.length) {
            const message = status === 'error' ? 'Не вдалося завантажити роботи. Спробуйте оновити журнал.'
                : selectedCompletedWorkId ? 'Виконаний запис більше недоступний'
                : query ? 'За всі місяці робіт за цим запитом не знайдено'
                : entries.length ? 'За цими фільтрами робіт не знайдено' : 'За цей місяць записів немає';
            list.innerHTML = `<div class="completed-work-empty"><span class="material-symbols-rounded" aria-hidden="true">task_alt</span><p>${message}</p></div>`;
            revealCompletedWorkResult(list);
            return;
        }
        const dateOptions = query || selectedCompletedWorkId ? {day:'2-digit',month:'short',year:'numeric'} : {day:'2-digit',month:'short'};
        list.innerHTML = filtered.map(entry => `<article class="completed-work-card" data-completed-work-id="${escapeAttr(entry.id)}">
            <div class="completed-work-meta"><strong>${escapeHtml(new Date(`${entry.workDate}T00:00:00`).toLocaleDateString('uk-UA',dateOptions))}</strong><span>${escapeHtml(completedWorkRoleLabels[entry.workerRole])}</span></div>
            <div class="completed-work-copy"><h3>${escapeHtml(entry.description)}</h3>${entry.note ? `<p>${escapeHtml(entry.note)}</p>` : ''}</div>
            <div class="completed-work-card-actions"><button type="button" class="journal-icon-btn md-state-layer" data-completed-work-action="edit" data-tip="Редагувати" aria-label="Редагувати запис"><span class="material-symbols-rounded" aria-hidden="true">edit</span></button><button type="button" class="journal-icon-btn md-state-layer" data-completed-work-action="delete" data-tip="Видалити" aria-label="Видалити запис"><span class="material-symbols-rounded" aria-hidden="true">delete</span></button></div>
        </article>`).join('');
        revealCompletedWorkResult(list);
    }
    const completedWorkController = createOsbbCompletedWorkController({
        getScope:completedWorkScope, loadRows:loadCompletedWorkRows,
        saveRow:args=>db.rpc('save_completed_work',args), deleteRow:args=>db.rpc('delete_completed_work',args),
        getSession:()=>staffSession, getPin:()=>staffPinCache, clearPin:()=>{staffPinCache=null;}, requestReauth:requestStaffReauth,
        render:completedWorkRender, setStatus:completedWorkStatus, showToast,
    });
    const completedWorkInitTab = () => completedWorkController.load();
    function clearCompletedWorkEntry() {
        selectedCompletedWorkId = '';
        revealCompletedWork = false;
    }
    function completedWorkSearchChanged() {
        clearCompletedWorkEntry();
        const status = completedWorkController.getStatus();
        if (status === 'idle' || status === 'error') void completedWorkInitTab();
        else completedWorkRender();
    }
    function openCompletedWorkSearch(query) {
        const input = document.getElementById('completed-work-search');
        const role = document.getElementById('completed-work-filter');
        input.value = query;
        role.value = 'all';
        refreshEnhancedSelect(role);
        completedWorkSearchChanged();
        if (window.frameElement?.classList.contains('active')) {
            input.focus({ preventScroll: true });
            input.scrollIntoView({ block: 'center' });
        }
    }
    function openCompletedWorkEntry(id) {
        selectedCompletedWorkId = id;
        revealCompletedWork = true;
        document.getElementById('completed-work-search').value = '';
        const role = document.getElementById('completed-work-filter');
        role.value = 'all';
        refreshEnhancedSelect(role);
        void completedWorkInitTab();
    }
    function completedWorkResetForm() {
        document.getElementById('completed-work-form')?.reset();
        document.getElementById('completed-work-id').value = '';
        document.getElementById('completed-work-date').value = completedWorkDefaultDate(currentYear,currentMonth);
        document.getElementById('completed-work-submit-label').textContent = 'Зберегти роботу';
        document.getElementById('completed-work-cancel').classList.add('hidden');
        refreshEnhancedSelect(document.getElementById('completed-work-role'));
    }
    function bindCompletedWorkActions() {
        const form = document.getElementById('completed-work-form'); if (!form) return;
        completedWorkResetForm();
        form.addEventListener('submit', async event => { event.preventDefault(); const saved = await completedWorkController.save({
            id:document.getElementById('completed-work-id').value || null, workDate:document.getElementById('completed-work-date').value,
            workerRole:document.getElementById('completed-work-role').value, description:document.getElementById('completed-work-description').value, note:document.getElementById('completed-work-note').value,
        }); if (saved) { completedWorkResetForm(); showToast('Роботу збережено'); } });
        document.getElementById('completed-work-cancel').addEventListener('click', completedWorkResetForm);
        document.getElementById('completed-work-back').addEventListener('click', () => {
            completedWorkSearchChanged();
            document.getElementById('completed-work-search').focus({preventScroll:true});
        });
        document.getElementById('completed-work-search').addEventListener('input',completedWorkSearchChanged);
        document.getElementById('completed-work-filter').addEventListener('change',completedWorkSearchChanged);
        document.getElementById('completed-work-list').addEventListener('click', async event => {
            const action = event.target.closest('[data-completed-work-action]'); if (!action) return;
            const card = action.closest('[data-completed-work-id]'); const entry = completedWorkController.getEntries().find(item=>item.id===card?.dataset.completedWorkId); if (!entry) return;
            if (action.dataset.completedWorkAction === 'delete') {
                if (action.dataset.confirmDelete !== '1') { action.dataset.confirmDelete='1'; action.setAttribute('aria-label','Підтвердити видалення'); action.innerHTML='<span class="material-symbols-rounded" aria-hidden="true">delete_forever</span>'; showToast('Натисніть видалити ще раз для підтвердження'); setTimeout(()=>{ if(action.isConnected){delete action.dataset.confirmDelete;action.setAttribute('aria-label','Видалити запис');action.innerHTML='<span class="material-symbols-rounded" aria-hidden="true">delete</span>';} },4000); return; }
                await completedWorkController.remove(entry.id); return;
            }
            document.getElementById('completed-work-id').value=entry.id; document.getElementById('completed-work-date').value=entry.workDate;
            document.getElementById('completed-work-role').value=entry.workerRole; refreshEnhancedSelect(document.getElementById('completed-work-role'));
            document.getElementById('completed-work-description').value=entry.description; document.getElementById('completed-work-note').value=entry.note;
            document.getElementById('completed-work-submit-label').textContent='Зберегти зміни'; document.getElementById('completed-work-cancel').classList.remove('hidden'); form.scrollIntoView({behavior:'smooth',block:'start'});
        });
    }

    // ============================================================
    // ONLINE / OFFLINE ІНДИКАТОР
    // ============================================================
    function updateNetworkBadge() {
        return runtimeController.updateNetworkBadge();
    }
    // ============================================================
    // AUTO-LOCK — блокування через 30 хвилин бездіяльності
    // ============================================================
    function triggerAutoLock() {
        lockController.show();
    }

    const autoLockController = createAutoLockController(triggerAutoLock);

    // Скидати таймер на будь-яку активність користувача
    ['click','touchstart','keydown','scroll','mousemove'].forEach(evt =>
        document.addEventListener(evt, () => {
            if (localStorage.getItem('osbb_pin_enabled') !== '0' && localStorage.getItem('osbb_auto_lock_enabled') !== '0') autoLockController.reset();
            else autoLockController.stop();
        }, { passive: true })
    );
    if (localStorage.getItem('osbb_pin_enabled') !== '0' && localStorage.getItem('osbb_auto_lock_enabled') !== '0') autoLockController.reset();

    // CSS для спін-анімації кнопки refresh
    const styleEl = document.createElement('style');
    styleEl.textContent = '@keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }';
    document.head.appendChild(styleEl);

    function updateContextualJournalControls(tab) {
        const calendarRow = document.getElementById('journal-calendar-row');
        if (calendarRow) calendarRow.classList.toggle('hidden', tab === 'shifts');
    }

    // Запускаємо початкове завантаження лише після ініціалізації всіх
    // lexical state bindings, які читають активні вкладки.
    runtimeController = createOsbbRuntimeController({
        document, window, navigator, isPreview:IS_PREVIEW, tabs:ALL_TABS, initialTab:currentTab,
        isTabAllowed:isTabAllowedForSession,
        requestShiftPin:callback=>showPinModal('PIN розділу «Зміни»','Введіть окремий PIN для доступу',callback,false,'verify_work_shifts_pin'),
        onShiftAuthorized:attempt=>{shiftPinCache=attempt;},
        getSelectedMonth:()=>({year:Number.parseInt(yearSelect.value,10),month:Number.parseInt(monthSelect.value,10)}),
        onMonthChanged:month=>{if(month.year!==currentYear||month.month!==currentMonth)clearCompletedWorkEntry();currentYear=month.year;currentMonth=month.month;},
        onTabChanged:tab=>{if(tab!=='shifts')shiftPinCache='';if(tab!=='completed-work')clearCompletedWorkEntry();currentTab=tab;updateContextualJournalControls(tab);renderEmbeddedSectionTitle(tab);notifyShellSection(tab);},
        loadPhotos:async()=>{photosCache=null;if(!IS_PREVIEW)await loadAllPhotosForMonth();}, updateToday:updateTodayBtn,
        loadDashboard:gInitDashboard,
        loaders:{garbage:gInitTab,'completed-work':async()=>{await completedWorkInitTab();await elevatorInitTab();},shifts:shiftInitTab,tabel:attInitTab},
        setSyncStatus:type=>setSyncStatus(type,type==='loading'?'<span class="status-label">Завантаження…</span>':'<span class="status-label">Синхронізовано</span>'),
        createRealtimeClient:()=>createClient(SUPABASE_URL,SUPABASE_KEY),
        subscriptions:[
            {tab:'garbage',filter:{event:'*',schema:'public',table:'garbage'},load:gInitTab},
            {tab:'completed-work',filter:{event:'*',schema:'public',table:'elevator_visits'},load:elevatorInitTab},
            {tab:'completed-work',filter:{event:'*',schema:'public',table:'completed_work'},load:completedWorkInitTab},
            {tab:'shifts',filter:{event:'*',schema:'public',table:'work_shifts'},load:shiftLoadMonth},
            {tab:'shifts',filter:{event:'*',schema:'public',table:'work_shift_settings'},load:shiftLoadSettings},
        ], showToast, onlineIcon:TOAST_ICON_CHECK, offlineIcon:TOAST_ICON_WARN,
    });
    runtimeController.bindNetwork();
    bindOsbbStaticControls();
    bindOsbbPhotoActions();
    bindGarbageEntryActions();
    bindCompletedWorkActions();
    bindDayDetailSwipe();
    setTab(currentTab, { load: false });
    if (URL_SECTION === 'shifts') requestTab('shifts');
    const openTodayOnLoad = URL_FOCUS === 'today' && TODAY_SECTIONS.includes(currentTab) && isTabAllowedForSession(currentTab);
    if (URL_FOCUS && !openTodayOnLoad) setTimeout(() => focusJournalTarget(URL_FOCUS), 300);
    window.addEventListener('message', event => {
        if (event.origin !== window.location.origin || event.source !== window.parent) return;
        if (event.data?.type !== 'osbb:navigate' || !ALL_TABS.includes(event.data.section)) return;
        const { section, focus, query } = event.data;
        if (focus === 'today' && TODAY_SECTIONS.includes(section) && isTabAllowedForSession(section)) {
            setTab(section, { load: false });
            void openJournalToday(section);
            return;
        }
        if (section === 'completed-work' && focus === 'work' && isUuid(query) && isTabAllowedForSession(section)) {
            setTab(section, {load:false});
            openCompletedWorkEntry(query);
            return;
        }
        clearCompletedWorkEntry();
        const requested = requestTab(section);
        if (requested && section === 'completed-work' && focus === 'search' && typeof query === 'string' && query.trim()) {
            openCompletedWorkSearch(query.trim().slice(0, 160));
        }
        // «Зміни» спершу питають PIN: повертаємо shell фактичний розділ, щоб меню не підсвічувало чужий.
        notifyShellSection(currentTab);
        if (event.data.focus) setTimeout(() => focusJournalTarget(event.data.focus), 150);
    });
    if (openTodayOnLoad) void openJournalToday(currentTab);
    else void initCalendar();
    initRealtime();
