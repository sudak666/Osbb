import test from 'node:test';
import assert from 'node:assert/strict';

import { createShellSettings, normalizeShellTheme, THEME_KEY } from '../src/shell-settings.js';

function makeEnv(initial = {}) {
  const store = new Map(Object.entries(initial));
  const listeners = {};
  const on = (target) => (name, handler) => { (target[name] ??= []).push(handler); };
  const classes = new Set(['theme-light']);
  const meta = { attrs: {}, setAttribute(name, value) { this.attrs[name] = value; } };
  const makeInput = (key) => {
    const row = { classes: new Set(), classList: { toggle(name, on) { if (on) row.classes.add(name); else row.classes.delete(name); } } };
    const input = { key, checked: false, disabled: false, handlers: {}, addEventListener(name, fn) { this.handlers[name] = fn; }, closest: () => row, row };
    return input;
  };
  const inputs = {
    '[data-shell-theme]': [makeInput('theme'), makeInput('theme')],
  };
  const docListeners = {};
  const document = {
    body: { classList: { add: (n) => classes.add(n), remove: (...ns) => ns.forEach((n) => classes.delete(n)) } },
    querySelector: (sel) => (sel === 'meta[name="theme-color"]' ? meta : null),
    querySelectorAll: (sel) => inputs[sel] ?? [],
    getElementById: () => null,
    addEventListener: on(docListeners),
  };
  const window = {
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
    addEventListener: on(listeners),
  };
  return { store, listeners, classes, meta, inputs, document, window };
}

test('normalizeShellTheme falls back to light', () => {
  assert.equal(normalizeShellTheme('theme-dark'), 'theme-dark');
  assert.equal(normalizeShellTheme('whatever'), 'theme-light');
  assert.equal(normalizeShellTheme(null), 'theme-light');
});

test('theme switches reflect the stored theme', () => {
  const env = makeEnv({ [THEME_KEY]: 'theme-dark' });
  createShellSettings({ document: env.document, window: env.window }).bind();
  assert.ok(env.inputs['[data-shell-theme]'].every((i) => i.checked));
});

test('theme switch applies and stores the theme', () => {
  const env = makeEnv();
  createShellSettings({ document: env.document, window: env.window }).bind();
  const theme = env.inputs['[data-shell-theme]'][1];
  theme.checked = true;
  theme.handlers.change();
  assert.equal(env.store.get(THEME_KEY), 'theme-dark');
  assert.ok(env.classes.has('theme-dark') && !env.classes.has('theme-light'));
  assert.equal(env.meta.attrs.content, '#121214');
  assert.ok(env.inputs['[data-shell-theme]'][0].checked, 'the other copy of the switch follows');
});

test('theme changed in the journal (storage event) resyncs the shell', () => {
  const env = makeEnv();
  createShellSettings({ document: env.document, window: env.window }).bind();
  env.store.set(THEME_KEY, 'theme-dark');
  env.listeners.storage.forEach((fn) => fn({ key: THEME_KEY, newValue: 'theme-dark' }));
  assert.ok(env.classes.has('theme-dark'));
  assert.ok(env.inputs['[data-shell-theme]'].every((i) => i.checked));
});
