import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// Mostafa's rule (2026-12-26): one dropdown style (SmartChoiceSelect) in
// Dawaya and Dawaya Pharmacies — never the native Android <select> sheet.
const srcDir = new URL('../src/', import.meta.url);

test('no native <select> anywhere in the pharmacy app', () => {
  const offenders = readdirSync(srcDir)
    .filter((f) => f.endsWith('.tsx') && f !== 'SmartChoiceSelect.tsx')
    .filter((f) => /<select[\s>]/.test(readFileSync(new URL(f, srcDir), 'utf8')));
  assert.deepEqual(offenders, []);
});

test('retention setting uses SmartChoiceSelect', () => {
  const app = readFileSync(new URL('App.tsx', srcDir), 'utf8');
  assert.match(app, /import SmartChoiceSelect from '.\/SmartChoiceSelect'/);
  assert.match(app, /<SmartChoiceSelect disabled/);
});
