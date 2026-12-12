import test from 'node:test';
import assert from 'node:assert/strict';

import { isShellTabName, ShellStore, TAB_SRC } from '../src/shell-state.ts';

test('ShellStore rejects malicious tab keys', () => {
  const store = new ShellStore();
  store.markTabLoaded('__proto__');
  assert.equal(store.isTabLoaded('__proto__'), false);
  assert.deepEqual(store.snapshot().loadedTabs, {});
});

test('ShellStore tracks lazy-loaded tabs', () => {
  const store = new ShellStore();

  assert.equal(store.isTabLoaded('journal'), false);
  store.markTabLoaded('journal');

  assert.equal(store.isTabLoaded('journal'), true);
  assert.deepEqual(TAB_SRC, {
    journal: 'osbb/index.html?embed=1',
    sklad: 'sklad/index.html?embed=1',
  });
});

test('isShellTabName narrows only known shell tabs', () => {
  assert.equal(isShellTabName('journal'), true);
  assert.equal(isShellTabName('sklad'), true);
  assert.equal(isShellTabName('promin'), false);
  assert.equal(isShellTabName('deye'), false);
  assert.equal(isShellTabName(undefined), false);
});
