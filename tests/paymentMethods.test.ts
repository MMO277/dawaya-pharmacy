import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  normalizePaymentMethods, enabledPaymentMethods, orderPaymentOf,
  normalizeEgyptianMobile, normalizeInstapayId,
} from '../src/paymentMethods.ts';
import { paymentConfirmViaTrustedWorker } from '../src/trustedOrderAcceptClient.ts';

test('legacy pharmacy defaults to cash only; transfer flags are strict booleans', () => {
  assert.deepEqual(normalizePaymentMethods(null), { cash: true, vodafone_cash: false, instapay: false });
  assert.deepEqual(normalizePaymentMethods({ cash: false, vodafone_cash: true, instapay: 'yes' }),
    { cash: false, vodafone_cash: true, instapay: false });
  assert.deepEqual(enabledPaymentMethods({ cash: true, instapay: true }, false), ['instapay']);
});

test('identifier validation matches the rules/server contract', () => {
  assert.equal(normalizeEgyptianMobile('+20 101 234 5678'), '01012345678');
  assert.equal(normalizeEgyptianMobile('01312345678'), '');
  assert.equal(normalizeInstapayId('pharmacy@instapay'), 'pharmacy@instapay');
  assert.equal(normalizeInstapayId('https://evil.example/x'), '');
  const pay = orderPaymentOf({ payment: { method: 'instapay', status: 'transfer_reported', identifier: 'x' } } as any);
  assert.equal((pay as any).identifier, undefined);
});

test('payment confirm posts empty body to the trusted endpoint, fail-closed', async () => {
  let seen: any;
  const ok = await paymentConfirmViaTrustedWorker({
    orderId: 'o/1', idToken: 'tok', baseUrl: 'https://staging.example/',
    fetchFn: (async (url: any, opts: any) => {
      seen = { url, opts };
      return { ok: true, status: 200, json: async () => ({ ok: true, paymentStatus: 'receipt_confirmed', message: 'تم' }) };
    }) as any,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.paymentStatus, 'receipt_confirmed');
  assert.equal(seen.url, 'https://staging.example/api/orders/o%2F1/payment-confirm');
  assert.deepEqual(JSON.parse(seen.opts.body), {});

  const denied = await paymentConfirmViaTrustedWorker({
    orderId: 'o1', idToken: 'tok', baseUrl: 'https://staging.example',
    fetchFn: (async () => ({ ok: false, status: 403, json: async () => ({ ok: false, error: 'FORBIDDEN', message: 'مش مسموح' }) })) as any,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.error, 'FORBIDDEN');
});

test('identifiers are never persisted on the device by the settings UI', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const start = app.indexOf('function PaymentSettings');
  const end = app.indexOf('// ---- Pharmacy-system linking', start);
  const section = app.slice(start, end);
  assert.ok(start > 0 && end > start);
  assert.doesNotMatch(section, /localStorage|save\('dp-|load\('dp-/);
  assert.match(section, /commercePharmacyPaymentPrivate/);
  // Identifiers + flags land in ONE atomic batch, never two writes
  // that could half-publish.
  assert.match(section, /const batch = writeBatch\(db\);/);
  assert.match(section, /batch\.set\(doc\(db, 'commercePharmacyPaymentPrivate'/);
  assert.match(section, /batch\.set\(doc\(db, 'commercePharmacies'/);
  assert.match(section, /await batch\.commit\(\);/);
  assert.doesNotMatch(section, /await setDoc\(doc\(db, 'commercePharmacy/);
});
