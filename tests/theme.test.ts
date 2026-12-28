import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeAppearance, resolveTheme, APPEARANCE_OPTIONS } from '../src/theme.ts';

const read = (p: string) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('appearance defaults to light until the user changes it', () => {
  assert.equal(normalizeAppearance(null), 'light');
  assert.equal(normalizeAppearance(undefined), 'light');
  assert.equal(normalizeAppearance(''), 'light');
  assert.equal(normalizeAppearance('nonsense'), 'light');
  // Even on a dark device, no saved choice means light.
  assert.equal(resolveTheme(normalizeAppearance(null), true), 'light');
});

test('explicit choices are honoured; system only when chosen', () => {
  assert.equal(normalizeAppearance('dark'), 'dark');
  assert.equal(normalizeAppearance('system'), 'system');
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('dark', false), 'dark');
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');
  assert.deepEqual(APPEARANCE_OPTIONS.map((o) => o.label), ['فاتح', 'داكن', 'حسب الجهاز']);
});

test('warm-sandy identity replaces navy/teal on every surface', () => {
  const css = read('src/styles.css');
  const layer = css.slice(css.indexOf('رملي دافي'));
  assert.ok(layer.length > 1000, 'sandy layer present');
  for (const token of ['#fbf3e9', '#a63d21', '#1d120c', '#2a1b12', '#f7ead9', '#c9ae97', '#b84a26', '#f0a173']) {
    assert.ok(layer.toLowerCase().includes(token), token);
  }
  for (const selector of ['.splash', '.login', '.topbar', '.bottom-nav', '.card', '.sheet', '.dawaya-smart-select-sheet', '.thread', '.bubble', '.team-member']) {
    assert.ok(layer.includes(selector), selector);
  }
  assert.ok(!/#101e36|#0d1f38|#0097a7|#00bfd0/i.test(layer), 'no navy/teal in sandy layer');
});

test('splash/manifest/404/capacitor use sandy, original logo untouched', () => {
  const index = read('index.html');
  assert.match(index, /theme-color" content="#FBF3E9"/);
  assert.match(index, /theme-init\.js/);
  assert.match(read('public/theme-init.js'), /dawaya-pharmacy-appearance/);
  const manifest = JSON.parse(read('public/manifest.webmanifest'));
  assert.equal(manifest.background_color, '#FBF3E9');
  assert.equal(manifest.theme_color, '#3A2113');
  assert.ok(!read('public/404.html').includes('#101e36'));
  const cap = read('capacitor.config.ts');
  assert.ok(!cap.includes('#101E36'));
  assert.ok(cap.includes("'#FBF3E9'"));
});

test('service worker bumped so the installed app receives the update', () => {
  const sw = read('public/sw.js');
  assert.match(sw, /SHELL_CACHE = CACHE_PREFIX \+ 'v3'/);
});
