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
  // Viewing a thread must not mark it read for the whole pharmacy.
  assert.equal(can('pharmacy_employee', 'markChatRead'), false);
  for (const r of ['pharmacy_owner', 'pharmacy_manager', 'pharmacist']) {
    assert.equal(can(r, 'markChatRead'), true, r);
  }
  const app = read('src/App.tsx');
  assert.ok(app.includes("if (!can(staffRole, 'markChatRead')) return;"));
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
  assert.ok(app.includes('if (ADMIN_ROLES.includes(r)) {'));
  assert.ok(app.includes("await clearOfflineSnapshot();\n          setPharmacyId(''); setRole('owner')"));
  assert.ok(app.includes('const isPharmacy = role === \'pharmacy\' && !!pharmacyId'));
  const actions = read('src/orderActions.ts');
  assert.ok(actions.includes('ACTION_PERMISSION'));
  assert.ok(actions.includes("can(staffRole, 'confirmPaymentReceipt')"));
});

test('linking settings live only in owner-only commercePharmacyLinkingPrivate', () => {
  const app = read('src/App.tsx');
  const start = app.indexOf('// ---- Pharmacy-system linking');
  const end = app.indexOf('function Admin(', start);
  assert.ok(start >= 0 && end > start);
  const linking = app.slice(start, end);
  // Read + write both target the owner-only document, same shape
  // { pharmacyId, linking, updatedAt } as main Dawaya PR40 rules.
  assert.ok(linking.includes("getDoc(doc(db, 'commercePharmacyLinkingPrivate', pharmacyId))"));
  assert.ok(linking.includes("setDoc(doc(db, 'commercePharmacyLinkingPrivate', pharmacyId)"));
  assert.ok(linking.includes('{ pharmacyId, linking: {'));
  assert.ok(linking.includes('updatedAt: Date.now()'));
  // Never the member-readable inventory document again.
  assert.ok(!linking.includes("'commercePharmacyPrivate'"));
  // Owner-only fetch/write: rendered only for manageLinking, and the
  // component itself re-checks before requesting or saving, so other
  // roles never fetch the document.
  assert.ok(app.includes('<LinkSettings pharmacyId={pharmacyId} staffRole={staffRole}'));
  assert.ok(linking.includes("if (!pharmacyId || !can(staffRole, 'manageLinking')) return;"));
  assert.ok(linking.includes("if (!can(staffRole, 'manageLinking'))"));
  assert.equal(can('pharmacy_owner', 'manageLinking'), true);
  for (const role of ['pharmacy_manager', 'pharmacist', 'pharmacy_employee', 'owner', 'admin', '']) {
    assert.equal(can(role, 'manageLinking'), false, role);
  }
});

test('failed-delivery evidence is decide-level; courier assignment is dispatch-level', () => {
  for (const r of ['pharmacy_owner', 'pharmacy_manager', 'pharmacist']) {
    assert.equal(can(r, 'reportFailedDelivery'), true, r);
    assert.equal(can(r, 'assignCourier'), true, r);
  }
  // Employee may dispatch a courier but may not create fake-order evidence.
  assert.equal(can('pharmacy_employee', 'assignCourier'), true);
  assert.equal(can('pharmacy_employee', 'reportFailedDelivery'), false);
  for (const r of ['owner', 'admin', 'chain_owner', '']) {
    assert.equal(can(r, 'reportFailedDelivery'), false, r);
    assert.equal(can(r, 'assignCourier'), false, r);
  }
});
