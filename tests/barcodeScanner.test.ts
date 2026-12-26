// Staging-only camera barcode scanner (2026-12-26): native
// BarcodeDetector, manual fallback, permission-denied handling.
// Production button must stay disabled exactly as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  normalizeBarcode, pickBarcode, scannerErrorMessage,
  barcodeDetectorSupported,
} from '../src/barcodeScanner.ts';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('normalize: digits 8-14, separators stripped, junk rejected', () => {
  assert.equal(normalizeBarcode('6223001234567').ok, true);
  assert.equal(normalizeBarcode('6223 0012-34567').value, '6223001234567');
  assert.equal(normalizeBarcode('').ok, false);
  assert.equal(normalizeBarcode('abc12345678').ok, false);
  assert.equal(normalizeBarcode('1234567').ok, false);
  assert.equal(normalizeBarcode('1'.repeat(15)).ok, false);
});

test('EAN-13 checksum is reported, not silently trusted', () => {
  // 4006381333931 is a valid EAN-13; flipping the check digit breaks it.
  assert.equal(normalizeBarcode('4006381333931').checksumOk, true);
  assert.equal(normalizeBarcode('4006381333932').checksumOk, false);
  assert.equal(normalizeBarcode('123456789').checksumOk, null);
});

test('pickBarcode takes the first usable detector result', () => {
  assert.equal(pickBarcode([{ rawValue: 'junk' }, { rawValue: '6223001234567' }])?.value,
    '6223001234567');
  assert.equal(pickBarcode([]), null);
  assert.equal(pickBarcode(null), null);
});

test('camera errors map to plain Arabic with manual fallback', () => {
  for (const name of ['NotAllowedError', 'NotFoundError', 'NotReadableError',
    'OverconstrainedError', 'SecurityError', 'BarcodeDetectorUnsupported', 'Whatever']) {
    const msg = scannerErrorMessage(Object.assign(new Error(name), { name }));
    assert.ok(msg.includes('يدويًا'), name);
  }
  assert.ok(scannerErrorMessage({ name: 'NotAllowedError' }).includes('إذن الكاميرا اترفض'));
});

test('support detection requires BarcodeDetector and getUserMedia', () => {
  assert.equal(barcodeDetectorSupported({}), false);
  assert.equal(barcodeDetectorSupported({
    BarcodeDetector: function () {},
    navigator: { mediaDevices: { getUserMedia: async () => null } },
  }), true);
});

test('scanner is staging-flagged; production button unchanged', () => {
  const logic = read('src/barcodeScanner.ts');
  assert.ok(logic.includes("VITE_APP_ENV === 'staging'"));
  assert.ok(logic.includes('VITE_BARCODE_SCANNER_STAGING'));
  const app = read('src/App.tsx');
  assert.ok(app.includes('BARCODE_SCANNER_STAGING_ENABLED'));
  assert.ok(app.includes('مسح باركود (غير متاح بعد)'));
  const component = read('src/BarcodeScanner.tsx');
  assert.ok(component.includes('BarcodeDetector'));
  assert.ok(component.includes("facingMode: 'environment'"));
  assert.ok(component.includes('إدخال الباركود يدويًا'));
  assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(component), 'no emoji icons');
});
