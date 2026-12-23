import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { can, permissionsFor } from '../src/permissions.ts';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('employee is counter-only: no decisions, prices, payment, linking, discounts', () => {
  for (const p of ['decideOrders', 'confirmPaymentReceipt', 'sendChat', 'verifyRx',
    'editInventoryPrices', 'editInventoryClinical', 'manageDiscounts',
    'manageOperating', 'manageDeliveryFee', 'viewReports',
    'managePaymentSettings', 'manageLinking', 'platformAdmin'] as const) {
    assert.equal(can('pharmacy_employee', p), false, p);
  }
  for (const p of ['viewOrders', 'progressOrders', 'viewChat', 'viewInventory'] as const) {
    assert.equal(can('pharmacy_employee', p), true, p);
  }
});

test('pharmacist is clinical-only: no prices, payment, linking, discounts, reports', () => {
  for (const p of ['editInventoryPrices', 'confirmPaymentReceipt', 'manageDiscounts',
    'manageDeliveryFee', 'viewReports', 'managePaymentSettings', 'manageLinking'] as const) {
    assert.equal(can('pharmacist', p), false, p);
  }
  for (const p of ['decideOrders', 'sendChat', 'verifyRx', 'editInventoryClinical', 'manageOperating'] as const) {
    assert.equal(can('pharmacist', p), true, p);
  }
});

test('manager runs the pharmacy but cannot rotate linking keys or verify Rx identity', () => {
  for (const p of ['decideOrders', 'editInventoryPrices', 'manageDiscounts',
    'manageDeliveryFee', 'confirmPaymentReceipt', 'managePaymentSettings', 'viewReports'] as const) {
    assert.equal(can('pharmacy_manager', p), true, p);
  }
  assert.equal(can('pharmacy_manager', 'manageLinking'), false);
  assert.equal(can('pharmacy_manager', 'verifyRx'), false);
});

test('owner has every pharmacy permission; platform admin has none of them', () => {
  assert.equal(can('pharmacy_owner', 'manageLinking'), true);
  assert.equal(can('pharmacy_owner', 'platformAdmin'), false);
  for (const role of ['owner', 'super_admin', 'admin']) {
    assert.deepEqual(permissionsFor(role), ['platformAdmin'], role);
  }
});

test('chain/regional/unknown roles fail closed', () => {
  for (const role of ['chain_owner', 'regional_manager', 'customer', '', 'pharmacy']) {
    assert.deepEqual(permissionsFor(role), [], role);
  }
});

test('App gates payment/linking fetches and order actions by permission', () => {
  const app = read('src/App.tsx');
  assert.ok(app.includes("can(staffRole, 'managePaymentSettings')"));
  assert.ok(app.includes("can(staffRole, 'manageLinking')"));
  assert.ok(app.includes("can(staffRole, 'decideOrders')"));
  assert.ok(app.includes("can(staffRole, 'confirmPaymentReceipt')"));
  // Platform admin gets no pharmacy binding / private listeners.
  assert.ok(app.includes("if (ADMIN_ROLES.includes(r)) { setPharmacyId('')"));
  assert.ok(app.includes('const isPharmacy = role === \'pharmacy\' && !!pharmacyId'));
  const actions = read('src/orderActions.ts');
  assert.ok(actions.includes('ACTION_PERMISSION'));
  assert.ok(actions.includes("can(staffRole, 'confirmPaymentReceipt')"));
});
