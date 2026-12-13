import test from 'node:test';
import assert from 'node:assert/strict';

import {
  attendanceToday, formatLongDate, formatMoney, garbageToday, latestElevatorVisit, renderDashboard, stockSummary,
} from '../src/shell-dashboard.js';

test('attendanceToday reports who is at work, who finished and who is not marked', () => {
  const rows = attendanceToday({
    15: {
      janitor: { checkIn: '06:00', checkOut: '10:30' },
      plumber: { checkIn: '12:00' },
    },
  }, 15);
  assert.deepEqual(rows.map((row) => [row.role, row.status]), [['electrician', 'none'], ['janitor', 'done'], ['plumber', 'working']]);
  assert.match(rows[1].text, /^06:00–10:30 · /);
  assert.equal(rows[2].text, 'На роботі з 12:00');
  assert.equal(attendanceToday(null, 1).every((row) => row.status === 'none'), true);
  const withBreak = attendanceToday({ 16: { plumber: { checkIn: '11:00', breakStart: '12:00', breakEnd: '14:00', checkOut: '16:00' } } }, 16);
  assert.equal(withBreak[2].text, '11:00–16:00 · 3 год');
  assert.equal(withBreak[2].absence, 'відсутність 12:00–14:00');
  assert.equal(withBreak[0].absence, '');
});

test('garbageToday reads zero-padded day keys and month totals', () => {
  const month = { '02': { time: '06:00', types: { bins: 9 } }, '15': { time: '06:10', worker: 'maksym', types: { bins: 3 } }, '16': { worker: 'хтось', types: { plastic: 1 } } };
  assert.deepEqual(garbageToday(month, 15), { recorded: true, bins: 3, plastic: false, glass: false, time: '06:10', worker: 'maksym', monthDays: 3, monthBins: 12 });
  assert.equal(garbageToday(month, 16).plastic, true);
  assert.equal(garbageToday(month, 16).glass, false);
  assert.equal(garbageToday(month, 16).worker, '', 'unknown worker keys are dropped');
  assert.equal(garbageToday(month, 3).recorded, false);
  assert.equal(garbageToday(month, 16).recorded, true);
});

test('stockSummary separates out-of-stock from low stock and skips internal items', () => {
  const items = [
    { id: 1, quantity: 0, price_unit: 100 },
    { id: 2, quantity: 2, price_unit: 50 },
    { id: 3, quantity: 10, price_unit: 10 },
    { id: 4, quantity: 0, is_internal: true },
  ];
  const summary = stockSummary(items, [{ item_id: 2, quantity: 3 }, { item_id: 99, quantity: 1 }]);
  assert.deepEqual(summary, { available: 2, outOfStock: 1, low: 1, value: 200, monthIssues: 2, monthSpend: 150 });
  // Один заданий мінімум не вимикає поріг «≤ 3» для решти товарів (було: 0 при десятках низьких залишків).
  const mixed = stockSummary([
    { id: 1, quantity: 2, min_quantity: 5 },
    { id: 2, quantity: 9, min_quantity: 5 },
    { id: 3, quantity: 1 },
    { id: 4, quantity: 7 },
    { id: 5, quantity: 0 },
  ], []);
  assert.equal(mixed.low, 2);
  assert.equal(mixed.outOfStock, 1);
});

test('latestElevatorVisit picks the newest past visit across two months', () => {
  const now = new Date(2026, 10, 15);
  const visit = latestElevatorVisit(
    [{ id: 'a', day: 20, text: 'майбутнє', createdAt: '', createdBy: '' }, { id: 'b', day: 3, text: 'огляд', createdAt: '', createdBy: '' }],
    [{ id: 'c', day: 28, text: 'жовтень', createdAt: '', createdBy: '' }],
    now,
  );
  assert.equal(visit.text, 'огляд');
  assert.equal(latestElevatorVisit([], [], now), null);
});

test('dashboard formatting and rendering escape user text', () => {
  assert.equal(formatMoney(124070.4), '124 070 грн');
  assert.equal(formatLongDate(new Date(2026, 10, 15)), 'неділя, 15 листопада');
  const html = renderDashboard({
    attendance: { state: 'loading' },
    garbage: { state: 'error' },
    stock: { state: 'ok', value: { summary: stockSummary([], []), recent: [
      { item_id: 1, item_name: '<img src=x>', quantity: 1, unit: 'м', issued_to: '  монтажники CCTV  ', issued_at: '2026-11-01T10:00:00Z' },
      { item_id: null, quantity: 3, issued_to: null },
    ] } },
    works: { state: 'ok', value: { monthCount: 0, recent: [] } },
    elevator: { state: 'ok', value: null },
  }, new Date(2026, 0, 15));
  assert.match(html, /Монтажники CCTV/);
  assert.match(html, /−1 м</);
  assert.match(html, /−3<\/span>/);
  assert.match(html, /data-dashboard-report="2026-01">січень 2026/);
  assert.match(html, /data-dashboard-report="2025-12">грудень 2025/);
  assert.equal(html.includes('<img src=x>'), false);
  assert.equal(html.includes('&lt;img src=x&gt;'), true);
  assert.equal(html.includes('data-dashboard-go="completed-work"'), true);
  assert.equal(html.includes('Не вдалося завантажити'), true);
});

test('dashboard counts open tickets and puts unassigned tickets first', () => {
  const data = {
    attendance: { state: 'loading' }, garbage: { state: 'loading' }, stock: { state: 'loading' },
    works: { state: 'loading' }, elevator: { state: 'loading' },
  };
  const row = (id, worker_role, started = false) => ({ id, worker_role, started, description: id, location: '5 секція' });
  const rows = [
    row('assigned-newer', 'janitor'), row('unassigned-newer', null),
    row('assigned-older', 'plumber', true), row('unassigned-older', null),
  ];
  const render = (tickets, worksView = 'active') =>
    renderDashboard(data, new Date(2026, 11, 1), undefined, { tickets, worksView });

  const html = render(rows);
  assert.match(html, /Відкриті · 4/);
  assert.match(html, /unassigned-newer[\s\S]*unassigned-older[\s\S]*assigned-newer[\s\S]*assigned-older/);
  assert.match(html, /Без виконавця/);
  assert.match(html, /data-ticket-reassign="assigned-newer"/);
  assert.doesNotMatch(html, /data-ticket-reassign="unassigned-newer"/);
  assert.match(html, /data-ticket-edit="assigned-newer"/);
  assert.match(html, /data-ticket-edit="unassigned-newer"/);
  assert.equal(rows[0].id, 'assigned-newer');
  assert.match(render([], 'done'), /Відкриті · 0/);
  assert.match(render(null), /Відкриті<\/span>/);
  assert.doesNotMatch(render(null), /Відкрити заявки|PIN/, 'tickets open without a PIN');
  assert.match(render(null), /home-skel/, 'tickets show a skeleton while loading');
  assert.match(renderDashboard(data, new Date(2026, 11, 1), undefined, { tickets: null, ticketsFailed: true, worksView: 'active' }), /data-tickets-retry/);
});

test('garbage card offers bins, removal time and who received it', () => {
  const base = {
    attendance: { state: 'loading' }, stock: { state: 'loading' }, works: { state: 'loading' }, elevator: { state: 'loading' },
  };
  const garbage = (value) => ({ ...base, garbage: { state: 'ok', value: { recorded: false, bins: 0, plastic: false, glass: false, time: '', worker: '', monthDays: 0, monthBins: 0, ...value } } });
  const actions = { tickets: [], worksView: 'done', lastGarbageWorker: 'oleksandr' };
  const fresh = renderDashboard(garbage({}), new Date(2026, 11, 1), undefined, actions);
  assert.match(fresh, /name="time"[^>]*data-time-mask/);
  assert.match(fresh, /Хто приймав/);
  assert.match(fresh, /value="oleksandr" checked/, 'the last worker is preselected for a new record');
  assert.doesNotMatch(fresh, /data-garbage-cancel/);
  const saved = renderDashboard(garbage({ recorded: true, bins: 4, time: '07:45', worker: 'serhiy' }), new Date(2026, 11, 1), undefined, actions);
  assert.match(saved, /<strong>4<\/strong> баки о <time>07:45<\/time>, приймав Сергій Ш\./);
  assert.match(saved, /value="serhiy" checked/);
  assert.match(saved, /value="07:45"/);
  assert.match(saved, /data-garbage-cancel/);
  assert.match(fresh, /name="plastic" value="1">/, 'plastic is offered unchecked for a new record');
  assert.match(fresh, /name="glass" value="1">/);
  const plasticOnly = renderDashboard(garbage({ recorded: true, plastic: true, time: '12:35', worker: 'maksym' }), new Date(2026, 11, 1), undefined, actions);
  assert.match(plasticOnly, /Пластик о <time>12:35<\/time>, приймав Максим А\./, 'a plastic-only day is not shown as 0 bins');
  assert.doesNotMatch(plasticOnly, /0<\/strong> баків/);
  assert.match(plasticOnly, /name="plastic" value="1" checked/);
  assert.doesNotMatch(plasticOnly, /name="bins"[^>]*value=/, 'an empty bins field instead of 0');
  const all = renderDashboard(garbage({ recorded: true, bins: 2, plastic: true, glass: true, time: '07:00' }), new Date(2026, 11, 1), undefined, actions);
  assert.match(all, /<strong>2<\/strong> баки, пластик і скло о <time>07:00<\/time>/);
});

test('attendance rows always offer a time editor', () => {
  const data = {
    attendance: { state: 'ok', value: attendanceToday({ 1: { janitor: { checkIn: '06:00', checkOut: '10:30' } } }, 1) },
    garbage: { state: 'loading' }, stock: { state: 'loading' }, works: { state: 'loading' }, elevator: { state: 'loading' },
  };
  const html = renderDashboard(data, new Date(2026, 11, 1), undefined, { tickets: [], worksView: 'active' });
  for (const role of ['electrician', 'janitor', 'plumber']) assert.match(html, new RegExp(`data-attendance-edit="${role}"`));
  assert.deepEqual(data.attendance.value[1].times, { checkIn: '06:00', breakStart: '', breakEnd: '', checkOut: '10:30' });
});

test('completed dashboard rows navigate by record ID even with identical descriptions', () => {
  const first = '123e4567-e89b-12d3-a456-426614174000';
  const second = '123e4567-e89b-12d3-a456-426614174001';
  const html = renderDashboard({
    attendance: { state: 'loading' }, garbage: { state: 'loading' }, stock: { state: 'loading' },
    elevator: { state: 'loading' },
    works: { state: 'ok', value: { monthCount: 2, recent: [first, second].map(id => ({
      id, work_date: '2026-12-01', worker_role: 'electrician', description: 'Полагодити краб',
    })) } },
  }, new Date(2026, 11, 1), undefined, { tickets: null, worksView: 'done' });
  const links = [...html.matchAll(/data-dashboard-focus="work" data-dashboard-query="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(links, [first, second]);
});
