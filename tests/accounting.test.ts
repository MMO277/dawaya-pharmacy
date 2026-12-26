import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  accountingEnabled, buildMovementPayload, validateMovementInput,
  postMovement, fetchSales,
} from '../src/accounting.ts';

test('accounting panel is staging-only: both flags required', () => {
  assert.equal(accountingEnabled({}), false);
  assert.equal(accountingEnabled({ VITE_ACCOUNTING_STAGING: '1' }), false);
  assert.equal(accountingEnabled({ VITE_APP_ENV: 'staging' }), false);
  assert.equal(accountingEnabled(
    { VITE_APP_ENV: 'production', VITE_ACCOUNTING_STAGING: '1' }), false);
  assert.equal(accountingEnabled(
    { VITE_APP_ENV: 'staging', VITE_ACCOUNTING_STAGING: '1' }), true);
});

test('movement payload carries exactly the endpoint fields', () => {
  const payload = buildMovementPayload({
    pharmacyId: 'ph1', medId: 'eg-1', medName: 'دواء', type: 'supply',
    deltaBoxes: 5, reason: ' توريد ', idempotencyKey: 'k1',
    batchNo: 'B2', expiryDate: '2028-01-01', costPrice: 55,
    reorderPoint: null,
  });
  assert.deepEqual(Object.keys(payload).sort(), [
    'batchNo', 'costPrice', 'deltaBoxes', 'expiryDate', 'idempotencyKey',
    'medId', 'medName', 'pharmacyId', 'reason', 'type',
  ]);
  assert.equal(payload.reason, 'توريد');
});

test('movement validation: sign rules and mandatory reason', () => {
  const base = { pharmacyId: 'ph1', medId: 'eg-1', reason: 'توريد',
    idempotencyKey: 'k1' };
  assert.match(validateMovementInput(
    { ...base, type: 'damage', deltaBoxes: 1 }) || '', /سالبة/);
  assert.match(validateMovementInput(
    { ...base, type: 'supply', deltaBoxes: -1 }) || '', /موجبة/);
  assert.match(validateMovementInput(
    { ...base, type: 'supply', deltaBoxes: 1, reason: '' }) || '', /سبب/);
  assert.equal(validateMovementInput(
    { ...base, type: 'supply', deltaBoxes: 1 }), null);
});

test('client posts to trusted endpoint with bearer token, fail-closed', async () => {
  const seen: any[] = [];
  const fetchFn = async (url: string, opts: any) => {
    seen.push({ url, opts });
    return { ok: true, status: 200,
      json: async () => ({ ok: true, message: 'اتسجلت الحركة.' }) };
  };
  const r = await postMovement({
    pharmacyId: 'ph1', medId: 'eg-1', type: 'supply', deltaBoxes: 5,
    reason: 'توريد', idempotencyKey: 'k1',
  }, 'tok', { baseUrl: 'https://staging.example', fetchFn: fetchFn as any });
  assert.equal(r.ok, true);
  assert.equal(seen[0].url, 'https://staging.example/api/pharmacy/inventory/movement');
  assert.equal(seen[0].opts.headers.Authorization, 'Bearer tok');
  const denied = await fetchSales({ pharmacyId: 'ph1' }, 'tok', {
    baseUrl: 'https://staging.example',
    fetchFn: (async () => ({ ok: false, status: 403,
      json: async () => ({ ok: false, error: 'FORBIDDEN', message: 'ممنوع' }) })) as any,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.error, 'FORBIDDEN');
  const noToken = await postMovement({
    pharmacyId: 'ph1', medId: 'eg-1', type: 'supply', deltaBoxes: 5,
    reason: 'توريد', idempotencyKey: 'k1',
  }, '', { baseUrl: 'https://staging.example', fetchFn: fetchFn as any });
  assert.equal(noToken.ok, false);
  assert.equal(seen.length, 1); // never sent without a token
});
