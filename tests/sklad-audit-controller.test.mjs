import test from 'node:test';
import assert from 'node:assert/strict';
import { createSkladAuditController } from '../src/sklad-audit-controller.js';

function makeElement(value = '') {
  return {
    value, textContent: '', innerHTML: '', style: {}, attributes: {},
    setAttribute(name, next) { this.attributes[name] = next; },
    focus() {},
  };
}

function makeController(inventory, overrides = {}) {
  const elements = new Map([
    ['auditDate', makeElement()], ['auditSearch', makeElement()], ['auditStats', makeElement()],
    ['auditProgressFill', makeElement()], ['auditProgress', makeElement()], ['auditList', makeElement()],
    ['auditSummary', makeElement()], ['auditNote', makeElement()],
  ]);
  const messages = [];
  const document = { activeElement: null, getElementById: id => elements.get(id) ?? null };
  const controller = createSkladAuditController({
    db: {}, document, getItems: () => inventory,
    itemMatchesSearch: (item, search) => item.name.includes(search), updateResultSummary() {},
    categoryBadges: {}, categoryIcons: {}, defaultCategoryIcon: '<i>box</i>',
    toast: (...args) => messages.push(args), openModal() {}, closeModal() {}, loadItems: async () => {}, ...overrides,
  });
  return { controller, document, elements, messages };
}

test('audit controller initializes progress and renders escaped inventory rows', () => {
  const { controller, elements } = makeController([{ id: 1, name: '<Кабель>', category: 'Ремонт', quantity: 2, unit: 'м' }]);
  controller.init();
  assert.match(elements.get('auditDate').textContent, /^Розпочато:/);
  assert.match(elements.get('auditStats').textContent, /0\/1/);
  assert.match(elements.get('auditList').innerHTML, /&lt;Кабель&gt;/);
  assert.equal(elements.get('auditProgress').attributes['aria-valuenow'], '0');
});

test('audit controller fills current quantities and exposes a confirmation summary', () => {
  const { controller, elements, messages } = makeController([{ id: 1, name: 'Кабель', category: null, quantity: 2, unit: 'м' }]);
  controller.init();
  controller.fillCurrent();
  controller.openConfirm();
  assert.match(elements.get('auditList').innerHTML, /value="2"/);
  assert.match(elements.get('auditSummary').innerHTML, /audit-summary-value counted">1/);
  assert.deepEqual(messages[0], ['Підставлено поточні залишки', 'success']);
});


test('audit draft survives navigation and a new controller after reload', () => {
  const values = new Map(); const storage={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)};
  const items=[{id:1,name:'Cable',quantity:10}];
  const first=makeController(items,{storage}); first.controller.init();first.controller.input(1,'8');first.controller.init();
  assert.match(first.elements.get('auditList').innerHTML,/value="8"/);
  const second=makeController(items,{storage});second.controller.init();
  assert.match(second.elements.get('auditList').innerHTML,/value="8"/);
});

test('failed atomic audit keeps draft and retries the same request exactly once', async () => {
  let succeed=false;const calls=[];
  const db={rpc:async(name,args)=>{calls.push({name,args});return succeed?{data:5,error:null}:{data:null,error:{message:'offline'}}}};
  const f=makeController([{id:1,name:'Cable',quantity:10}],{db,createRequestId:()=> '11111111-1111-4111-8111-111111111111'});
  f.controller.init();f.controller.input(1,'8');await f.controller.confirm();
  f.controller.render();assert.match(f.elements.get('auditList').innerHTML,/value="8"/);
  assert.equal(f.messages.at(-1)[1],'error');
  succeed=true;await f.controller.confirm();
  assert.deepEqual(calls[0],calls[1]);assert.equal(calls[0].name,'complete_inventory_audit');
  assert.match(f.elements.get('auditStats').textContent,/0\/1/);
});

test('double confirmation shares a single in-flight audit request',async()=>{
  let finish;let calls=0;const gate=new Promise(resolve=>{finish=resolve});
  const f=makeController([{id:1,name:'Cable',quantity:10}],{db:{rpc:async()=>{calls++;await gate;return {data:1,error:null}}}});
  f.controller.init();f.controller.input(1,'8');const first=f.controller.confirm();await f.controller.confirm();
  assert.equal(calls,1);finish();await first;
});

test('stock refresh redraws the audit without changing the recorded baseline or note', async () => {
  let inventory = [{ id: 1, name: 'Лампа', quantity: 10, unit: 'шт.' }];
  const calls = [];
  const f = makeController([], {
    getItems: () => inventory,
    db: { rpc: async (_name, args) => {
      calls.push(args);
      return { data: null, error: { message: 'inventory_changed' } };
    } },
  });
  f.controller.init();
  f.controller.input(1, '9');
  f.elements.get('auditNote').value = 'Перерахунок';
  let blur;
  f.document.activeElement = {
    matches: () => true,
    addEventListener(type, handler) { assert.equal(type, 'blur'); blur = handler; },
  };
  inventory = [{ ...inventory[0], quantity: 7 }];
  f.controller.refreshStock();
  assert.match(f.elements.get('auditList').innerHTML, /<b>10 шт\.<\/b>/);
  f.controller.input(1, '8');
  await f.controller.confirm();
  assert.deepEqual(calls[0].p_rows, [{ item_id: 1, qty_before: 10, qty_actual: 8 }]);

  f.document.activeElement = null;
  blur();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.match(f.elements.get('auditList').innerHTML, /<b>7 шт\.<\/b>/);
  assert.match(f.elements.get('auditList').innerHTML, /value="8"/);
  assert.equal(f.elements.get('auditNote').value, 'Перерахунок');
  await f.controller.confirm();
  assert.deepEqual(calls[1], calls[0]);

  f.controller.input(1, '6');
  await f.controller.confirm();
  assert.deepEqual(calls[2].p_rows, [{ item_id: 1, qty_before: 7, qty_actual: 6 }]);
});

function draftStorage(entries = []) {
  const records = new Map(entries);
  return {
    get length() { return records.size; },
    key(index) { return [...records.keys()][index] ?? null; },
    getItem(key) { return records.get(key) ?? null; },
    setItem(key, value) { records.set(key, value); },
    removeItem(key) { records.delete(key); },
    entries() { return [...records.entries()]; },
  };
}

test('audit tabs keep independent drafts and a closed tab can be recovered', () => {
  const inventory = [{ id: 1, name: 'Лампа', quantity: 10 }, { id: 2, name: 'Фільтр', quantity: 5 }];
  const backups = draftStorage();
  const storageA = draftStorage();
  const storageB = draftStorage();
  const open = storage => makeController(inventory, { storage, backupStorage: backups });
  const active = storage => JSON.parse(storage.getItem('sklad_audit_active_v2'));
  const a = open(storageA);
  const b = open(storageB);
  a.controller.init();
  b.controller.init();
  a.elements.get('auditNote').value = 'Чернетка А';
  a.controller.input(1, '9');
  b.elements.get('auditNote').value = 'Чернетка Б';
  b.controller.input(2, '4');
  const keyA = active(storageA).key;
  const keyB = active(storageB).key;
  assert.notEqual(keyA, keyB);
  assert.equal(active(storageA).draft.data[1], 9);
  assert.equal(active(storageB).draft.data[2], 4);

  const duplicateStorage = draftStorage(storageA.entries());
  const duplicate = open(duplicateStorage);
  duplicate.controller.init();
  assert.notEqual(active(duplicateStorage).key, keyA);
  duplicate.controller.fillZeros();
  assert.ok(backups.getItem(keyA));

  a.controller.closeDraft();
  const reloaded = open(storageA);
  reloaded.controller.init();
  assert.equal(active(storageA).key, keyA);
  assert.match(reloaded.elements.get('auditList').innerHTML, /id="audit_1"[^>]+value="9"/);
  b.controller.fillZeros();
  assert.equal(backups.getItem(keyB), null);
  assert.equal(reloaded.elements.get('auditNote').value, 'Чернетка А');

  reloaded.controller.closeDraft();
  const reopenedStorage = draftStorage();
  const reopened = open(reopenedStorage);
  reopened.controller.init();
  assert.match(reopened.elements.get('auditList').innerHTML, /id="audit_1"[^>]+value=""/);
  reopened.controller.restoreDraft(keyA);
  assert.match(reopened.elements.get('auditList').innerHTML, /id="audit_1"[^>]+value="9"/);
  assert.equal(reopened.elements.get('auditNote').value, 'Чернетка А');
  assert.equal(backups.getItem(keyA), null);
  assert.ok(backups.getItem(active(reopenedStorage).key));
});

test('the legacy draft restores its original request id and baseline', async () => {
  const rows = [{ item_id: 1, qty_before: 10, qty_actual: 8 }];
  const note = 'Підрахунок зі старої версії';
  const id = '10000000-0000-4000-8000-000000000003';
  const draft = { data: { 1: 8 }, baseline: { 1: 10 }, startedAt: '2026-12-02T07:00:00Z',
    request: { key: JSON.stringify({ rows, note }), id }, note };
  const backups = draftStorage([['sklad_audit_draft_v1', JSON.stringify(draft)]]);
  const calls = [];
  const f = makeController([{ id: 1, name: 'Лампа', quantity: 10 }], {
    storage: draftStorage(), backupStorage: backups,
    db: { rpc: async (_name, args) => { calls.push(args); return { data: 1, error: null }; } },
  });
  f.controller.init();
  f.controller.restoreDraft('sklad_audit_draft_v1');
  assert.match(f.elements.get('auditList').innerHTML, /value="8"/);
  assert.equal(f.elements.get('auditNote').value, note);
  assert.equal(backups.getItem('sklad_audit_draft_v1'), null);
  await f.controller.confirm();
  assert.deepEqual(calls, [{ p_rows: rows, p_note: note, p_client_request_id: id }]);
  assert.equal(backups.length, 0);
});

test('a pending retry locks edits and preserves the sent rows until the server rejects it', async () => {
  const storage = draftStorage();
  const calls = [];
  const initialId = '10000000-0000-4000-8000-000000000011';
  const changedId = '10000000-0000-4000-8000-000000000012';
  const ids = [initialId, changedId];
  const options = {
    storage,
    createRequestId: () => ids.shift(),
    db: { rpc: async (_name, args) => {
      calls.push(args);
      return { data: null, error: { message: calls.length === 2 ? 'inventory_changed' : 'offline' } };
    } },
  };
  const lamp = { id: 2, name: 'Лампа', quantity: 10 };
  const filter = { id: 1, name: 'Фільтр', quantity: 5 };
  const first = makeController([lamp, filter], options);
  first.controller.init();
  first.controller.input(2, '9');
  first.controller.input(1, '4');
  first.elements.get('auditNote').value = 'Дві позиції';
  await first.controller.confirm();
  assert.deepEqual(calls[0], {
    p_rows: [{ item_id: 2, qty_before: 10, qty_actual: 9 }, { item_id: 1, qty_before: 5, qty_actual: 4 }],
    p_note: 'Дві позиції',
    p_client_request_id: initialId,
  });

  const reloaded = makeController([filter, { ...lamp, name: 'Якір' }], options);
  reloaded.controller.init();
  assert.equal(reloaded.elements.get('auditNote').readOnly, true);
  assert.match(reloaded.elements.get('auditList').innerHTML, /readonly/);
  reloaded.controller.input(2, '8');
  reloaded.controller.clear(1);
  reloaded.controller.fillZeros();
  reloaded.controller.fillCurrent();
  assert.match(reloaded.elements.get('auditList').innerHTML, /value="9"/);
  await reloaded.controller.confirm();
  assert.deepEqual(calls[1], calls[0]);
  assert.equal(reloaded.elements.get('auditNote').readOnly, false);

  reloaded.controller.input(2, '8');
  await reloaded.controller.confirm();
  assert.deepEqual(calls[2], {
    p_rows: [{ item_id: 1, qty_before: 5, qty_actual: 4 }, { item_id: 2, qty_before: 10, qty_actual: 8 }],
    p_note: 'Дві позиції',
    p_client_request_id: changedId,
  });
});

test('confirming an older pending request preserves edits already saved in its draft', async () => {
  const storage = draftStorage();
  const requestId = '10000000-0000-4000-8000-000000000021';
  const original = { rows: [{ item_id: 1, qty_before: 10, qty_actual: 9 }], note: 'Початкова примітка' };
  storage.setItem('sklad_audit_active_v2', JSON.stringify({
    key: null,
    draft: {
      data: { 1: 8 }, baseline: { 1: 10 }, note: 'Уточнений підрахунок', startedAt: '2026-12-02T08:00:00Z',
      request: { key: JSON.stringify(original), id: requestId },
    },
  }));
  const requests = [];
  const f = makeController([{ id: 1, name: 'Лампа', quantity: 9 }], {
    storage,
    db: { rpc: async (_name, args) => {
      requests.push(args);
      return { data: 1, error: null };
    } },
  });
  f.controller.init();
  assert.equal(f.elements.get('auditNote').readOnly, true);
  await f.controller.confirm();
  assert.deepEqual(requests, [{ p_rows: original.rows, p_note: original.note, p_client_request_id: requestId }]);
  const { draft } = JSON.parse(storage.getItem('sklad_audit_active_v2'));
  assert.equal(draft.request, null);
  assert.equal(draft.data[1], 8);
  assert.equal(draft.note, 'Уточнений підрахунок');
  assert.equal(f.elements.get('auditNote').readOnly, false);
});
