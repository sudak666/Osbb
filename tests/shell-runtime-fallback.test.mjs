import test from 'node:test';
import assert from 'node:assert/strict';

import { isShellTabName, ShellStore, TAB_SRC } from '../src/shell-state.js';
import { SUPABASE_KEY, SUPABASE_URL } from '../src/supabase-api.js';

test('JS ShellStore fallback preserves loaded-tab state', () => {
  const store = new ShellStore();

  store.markTabLoaded('sklad');

  assert.equal(store.isTabLoaded('journal'), false);
  assert.equal(store.isTabLoaded('sklad'), true);
  assert.deepEqual(TAB_SRC, {
    journal: 'osbb/index.html?embed=1',
    sklad: 'sklad/index.html?embed=1',
  });
});

test('JS shell fallback exports the same tab guard and Supabase endpoint constants', () => {
  assert.equal(isShellTabName('journal'), true);
  assert.equal(isShellTabName('sklad'), true);
  assert.equal(isShellTabName('promin'), false);
  assert.equal(isShellTabName('settings'), false);
  assert.equal(SUPABASE_URL, 'https://vkwkyhjjjmcpmiakxohw.supabase.co');
  assert.equal(SUPABASE_KEY.startsWith('sb_publishable_'), true);
});
