import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync as readRawFile } from 'node:fs';

// Згенеровані з TypeScript src/*.js перевіряємо за їх джерелом src/*.ts.
function readFileSync(url, encoding) {
  const text = readRawFile(url, encoding);
  if (!text.startsWith('// Згенеровано з src/')) return text;
  const tsUrl = new URL(String(url).replace(/\.js$/, '.ts'));
  return existsSync(tsUrl) ? readRawFile(tsUrl, encoding) : text;
}

const normalizeNewlines = value => value.replace(/\r\n?/g, '\n');
const skladHtml = normalizeNewlines(readFileSync(new URL('../sklad/index.html', import.meta.url), 'utf8'));
const skladApp = normalizeNewlines(readFileSync(new URL('../src/sklad-app.js', import.meta.url), 'utf8'));
const skladAuditController = normalizeNewlines(readFileSync(new URL('../src/sklad-audit-controller.js', import.meta.url), 'utf8'));
const skladClientState = normalizeNewlines(readFileSync(new URL('../src/sklad-client-state.js', import.meta.url), 'utf8'));
const skladDeleteConfirmController = normalizeNewlines(readRawFile(new URL('../src/sklad-delete-confirm-controller.ts', import.meta.url), 'utf8'));
const skladDataController = normalizeNewlines(readFileSync(new URL('../src/sklad-data-controller.js', import.meta.url), 'utf8'));
const skladItemCrudController = normalizeNewlines(readFileSync(new URL('../src/sklad-item-crud-controller.js', import.meta.url), 'utf8'));
const skladMovementsController = normalizeNewlines(readFileSync(new URL('../src/sklad-movements-controller.js', import.meta.url), 'utf8'));
const osbbHtml = normalizeNewlines(readFileSync(new URL('../osbb/index.html', import.meta.url), 'utf8'));
const osbbApp = normalizeNewlines(readFileSync(new URL('../src/osbb-app.js', import.meta.url), 'utf8'));
const osbbConfirmModalController = normalizeNewlines(readRawFile(new URL('../src/osbb-confirm-modal-controller.ts', import.meta.url), 'utf8'));

function assertIncludes(source, snippet, message) {
  assert.notEqual(source.indexOf(snippet), -1, message);
}

test('Sklad issue flow uses a real guarded form submit path', () => {
  assert.match(skladHtml, /<form id="issueForm"[^>]*>/u);
  assert.match(skladHtml, /<button type="submit"[^>]*>[^<]*<span[^>]*>check_circle<\/span> Видати зі складу<\/button>/u);
  assertIncludes(skladApp, "document.getElementById('issueForm')?.addEventListener('submit',(event)=>{", 'issue form submit listener is missing');
  assertIncludes(skladApp, 'event.preventDefault();', 'issue submit must prevent page reload');
  assertIncludes(skladApp, 'void doIssue(event.submitter);', 'issue submit must call guarded issue handler');
});

test('Sklad refill and new-item submits remain centrally bound actions', () => {
  assert.match(skladHtml, /data-sklad-action="refill-submit"/u);
  assert.match(skladHtml, /data-sklad-action="add-new-submit"/u);
  assert.match(skladHtml, /data-sklad-action="resume-item-creation"/u);
  assertIncludes(skladApp, "'resume-item-creation':(button)=>itemCrudController.resumeCreation(button)", 'creation retry action is not registered');
  assertIncludes(skladApp, "'refill-submit':(button)=>doRefill(button)", 'refill submit action is not registered');
  assertIncludes(skladApp, "'add-new-submit':(button)=>doAddNew(button)", 'new item submit action is not registered');
  assertIncludes(skladApp, "document.querySelectorAll('[data-sklad-action]').forEach(button=>{", 'central action binder is missing');
});

test('Sklad audit flow keeps dynamic controls delegated from the list container', () => {
  assertIncludes(skladAuditController, 'data-audit-input data-item-id="${item.id}"', 'audit quantity inputs need delegated hooks');
  assertIncludes(skladAuditController, 'name="audit_${item.id}"', 'audit quantity inputs must have names');
  assertIncludes(skladAuditController, 'aria-label="Фактичний залишок: ${name}"', 'audit quantity inputs must have accessible labels');
  assertIncludes(skladAuditController, 'data-audit-clear data-item-id="${item.id}"', 'audit clear buttons need delegated hooks');
  assertIncludes(skladApp, "list.addEventListener('input',(event)=>{", 'audit input delegation is missing');
  assertIncludes(skladApp, "list.addEventListener('click',(event)=>{", 'audit clear delegation is missing');
  assertIncludes(skladApp, 'onAuditInput(Number(input.dataset.itemId),input.value);', 'audit input must route through parser boundary');
});

test('Sklad opens without a PIN screen (owner decision, December 2026)', () => {
  assert.doesNotMatch(skladHtml, /id="authScreen"|data-auth-pin-key|sklad-auth\.js|data-delete-pin-key/u);
  assert.doesNotMatch(skladApp, /isAuthSessionValid|authScreen/u);
});

test('Sklad date fields use the rounded custom date picker instead of the native popup', () => {
  assertIncludes(skladHtml, '/Osbb/shared/enhance-date.js', 'custom date enhancer script is missing');
  assertIncludes(skladHtml, 'id="issueDateI"', 'issue date field is missing');
  assertIncludes(skladHtml, 'label for="issueDateI"', 'issue date label must be explicitly associated');
  assertIncludes(skladHtml, 'inputmode="none" autocomplete="off" pattern="\\d{4}-\\d{2}-\\d{2}" class="inp" id="issueDateI" name="issue_date"', 'issue date field must not use native date popup');
  assertIncludes(skladApp, "['issueDateI','refillDateI','editLogDate','editReceiptDate'].forEach(id=>window.enhanceDateInput?.(document.getElementById(id)));", 'date fields must be enhanced at startup');
});


test('Sklad exposes both movement retry actions and removes the pre-009 fallback', () => {
  assertIncludes(skladClientState, "PURCHASE_PRICE_RPC_UNAVAILABLE_KEY = 'sklad_purchase_price_rpc_unavailable_v1'", 'legacy fallback key is still needed for cleanup');
  assertIncludes(skladApp, 'try{localStorage.removeItem(PURCHASE_PRICE_RPC_UNAVAILABLE_KEY);}catch(e){}', 'stale fallback flag must be cleared on startup');
  assert.equal(skladMovementsController.includes('getPurchasePriceRpcAvailable'), false, 'receipts must always send the purchase price');
  for (const kind of ['issue', 'receipt']) {
    assertIncludes(skladHtml, `data-sklad-action="resume-${kind}"`, `missing ${kind} retry button`);
    assertIncludes(skladApp, `'resume-${kind}':(button)=>movementsController.resumeMovement('${kind}',button)`, `missing ${kind} retry handler`);
  }
  assert.equal(skladApp.includes('notifyTelegram'), false, 'Telegram notifications are sent by DB triggers, not the client');
});

test('Sklad movement history distinguishes transport errors from empty results', () => {
  assertIncludes(skladApp, "if(error){\n    console.warn('recent issues load failed',error);", 'recent issues must handle transport errors');
  assertIncludes(skladApp, 'Не вдалося завантажити останні видачі', 'recent issues must show a load error');
  assertIncludes(skladApp, "console.warn('item history load failed',error);", 'item history must handle transport errors');
  assertIncludes(skladApp, "toast('Не вдалося завантажити історію товару','error');", 'item history must report a load error');
});

test('Sklad receipt load errors escape transport text before HTML rendering', () => {
  assertIncludes(skladDataController, "const message = iconHtml('warning') + ' ' + escapeHtml(text) +", 'receipt error HTML must escape its text');
  assert.equal(skladDataController.includes('escapeHtml(error.message)'), false, 'raw transport text must not be rendered');
});

test('Sklad delete RPC flow handles returned and thrown transport errors', () => {
  assertIncludes(skladApp, 'const runDeleteInventoryRpc=(name,args)=>movementsController.runDelete(name,args);', 'delete RPC wrapper is missing');
  assertIncludes(skladMovementsController, 'return deleteInventoryResultFromRpcResponse(data);', 'delete RPC response must pass the typed boundary');
  assertIncludes(skladMovementsController, "return { ok: false, reason: 'network' };", 'delete RPC transport errors must remain retryable');
  assertIncludes(skladMovementsController, "runDelete('delete_inventory_log'", 'log deletion must use the guarded RPC wrapper');
  assertIncludes(skladMovementsController, "runDelete('delete_inventory_receipt'", 'receipt deletion must use the guarded RPC wrapper');
  assertIncludes(skladItemCrudController, "runDeleteRpc('delete_inventory_item'", 'item deletion must use the guarded RPC wrapper');
});

test('Sklad delete flow blocks concurrent actions and catches handler failures', () => {
  assertIncludes(skladDeleteConfirmController, 'let busy = false;', 'delete flow needs a busy state');
  assertIncludes(skladDeleteConfirmController, 'if (busy) return false;', 'delete flow must block concurrent actions');
  assertIncludes(skladDeleteConfirmController, "warn('delete action failed', caught);", 'delete action failures must be handled');
  assertIncludes(skladDeleteConfirmController, 'finally { busy = false; }', 'delete action must always leave busy state');
  assertIncludes(skladApp, 'createSkladDeleteConfirmController({', 'Sklad runtime must use the delete confirm controller');
  assert.match(skladHtml, /id="delConfirmModal"/u);
});



test('Sklad runtime normalizes field names and label associations', () => {
  assertIncludes(skladApp, 'function normalizeSkladFieldMetadata(root=document){', 'field metadata normalizer is missing');
  assertIncludes(skladApp, "field.setAttribute('name',field.id);", 'fields with IDs must receive fallback names');
  assertIncludes(skladApp, "label.setAttribute('for',field.id);", 'labels must be associated with nearby fields');
  assertIncludes(skladApp, 'normalizeSkladFieldMetadata();', 'field metadata normalizer must run at startup');
});

test('Shared custom select search inputs keep accessible names', () => {
  const enhanceSelect = readFileSync(new URL('../shared/enhance-select.js', import.meta.url), 'utf8');
  assertIncludes(enhanceSelect, "searchInput.name = `${select.id || select.name || 'select'}_search`;", 'custom select search input must have a name');
  assertIncludes(enhanceSelect, "searchInput.setAttribute('aria-label'", 'custom select search input must have aria-label');
});

test('Sklad movement edit modals keep centralized save actions', () => {
  assert.match(skladHtml, /data-sklad-action="edit-log-confirm"/u);
  assert.match(skladHtml, /data-sklad-action="edit-receipt-confirm"/u);
  assertIncludes(skladApp, "'edit-log-confirm':confirmEditLog", 'issue edit save action is not registered');
  assertIncludes(skladApp, "'edit-receipt-confirm':confirmEditReceipt", 'receipt edit save action is not registered');
  assertIncludes(skladMovementsController, 'async function saveEditLog()', 'issue edit handler is missing');
  assertIncludes(skladMovementsController, 'async function saveEditReceipt()', 'receipt edit handler is missing');
});

test('Sklad controllers initialize only after data loader bindings', () => {
  const dataBindings = skladApp.indexOf('}=createSkladDataController({');
  const movementsInit = skladApp.indexOf('movementsController=createSkladMovementsController({');
  const photoInit = skladApp.indexOf('photoController=createSkladPhotoController({');
  const itemCrudInit = skladApp.indexOf('itemCrudController=createSkladItemCrudController({');
  assert.ok(dataBindings >= 0, 'data controller bindings are missing');
  assert.ok(movementsInit > dataBindings, 'movements controller must not read loadItems in its temporal dead zone');
  assert.ok(photoInit > dataBindings, 'photo controller must not read loadItems in its temporal dead zone');
  assert.ok(itemCrudInit > dataBindings, 'item CRUD controller must not read loadItems in its temporal dead zone');
});

test('OSBB has no request UI: Jira tab and local dispatcher are removed', () => {
  assert.doesNotMatch(osbbHtml, /id="section-dispatcher"|data-disp-search|section-my-tickets|data-osbb-tab="my-tickets"|data-jira-access-toggle/u);
  assert.doesNotMatch(osbbApp, /createOsbbDispatcherController|db\.from\('dispatcher'\)|jira-issues|myTicketsInitTab/u);
});

test('OSBB management session loads the single profile without a PIN', () => {
  assert.doesNotMatch(osbbHtml, /id="staff-login-modal"|data-staff-pin-digit|id="app-lock-screen"/u);
  assertIncludes(osbbApp, "rows = await db.rpc('list_osbb_staff', {});", 'staff list must load through RPC');
  assertIncludes(osbbApp, "isDispatcherStaffSession(candidate)", 'app must pick only a management profile');
});

test('OSBB destructive actions use a confirm dialog instead of a PIN modal', () => {
  assert.match(osbbHtml, /id="confirm-modal"/u);
  assert.doesNotMatch(osbbHtml, /data-pin-modal-digit|id="pin-modal"/u);
  assertIncludes(osbbApp, "confirmOverlay?.addEventListener('keydown', confirmModalController.handleKeydown);", 'confirm dialog focus trap binding is missing');
  assertIncludes(osbbConfirmModalController, "requestFrame(() => element('confirm-modal-cancel')?.focus({ preventScroll: true }));", 'confirm dialog must focus the safe action');
});
