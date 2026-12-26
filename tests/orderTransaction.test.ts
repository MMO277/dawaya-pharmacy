import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planOrderAction, OrderActionError } from '../src/orderTransaction.ts';

const NOW = 1_700_000_000_000;
const PH = 'ph-1';

const mainEntry = (shelfUnits: number) => ({
  shelfUnits, warehouseBoxes: 7, outOfStock: false,
  costPrice: 42, expiryDate: '2027-01-01', minShelfBoxes: 3, dailyVelocity: 1.5,
});
const appEntry = (boxes: number) => ({
  medName: 'بانادول', warehouseBoxes: boxes, shelfUnits: boxes, outOfStock: false,
  boxPrice: 65, barcode: '6224001234567', rxOnly: false, minShelfBoxes: 5,
});
const order = (over: Record<string, any> = {}) => ({
  id: 'o1', pharmacyId: PH, status: 'pending', deducted: false,
  items: [{ medId: 'med-a', medName: 'بانادول', unit: 'box', qty: 2, unitPrice: 65 }],
  ...over,
});
const priv = (inventories: Record<string, any>, unitRules: Record<string, any> = {}) => ({ inventories, unitRules });
const plan = (o: any, p: any, action: any, expected = PH) =>
  planOrderAction({ order: o, privateData: p, action, expectedPharmacyId: expected, now: NOW });

test('accept deducts base tablets from main-managed shelfUnits and preserves other fields', () => {
  // unitRules: 3 strips x 10 tabs = 30 tabs/box; 2 boxes = 60 tabs.
  const r = plan(order(), priv({ 'med-a': mainEntry(100), 'med-b': mainEntry(50) },
    { 'med-a': { stripsPerBox: 3, tabsPerStrip: 10 } }), 'accepted');
  assert.equal(r.remoteStatus, 'ready');
  assert.equal(r.orderPatch.deducted, true);
  assert.equal(r.orderPatch.stockDeductedAt, NOW);
  assert.deepEqual(Object.keys(r.inventoryEntries), ['med-a']); // med-b untouched
  assert.equal(r.inventoryEntries['med-a'].shelfUnits, 40);
  assert.equal(r.inventoryEntries['med-a'].warehouseBoxes, 7);
  assert.equal(r.inventoryEntries['med-a'].costPrice, undefined); // cost split out of shared doc
  assert.equal(r.inventoryEntries['med-a'].expiryDate, '2027-01-01');
});

test('accept converts strip and tablet lines and aggregates duplicate lines', () => {
  const o = order({ items: [
    { medId: 'med-a', medName: 'بانادول', unit: 'box', qty: 1 },
    { medId: 'med-a', medName: 'بانادول', unit: 'strip', qty: 1 },
    { medId: 'med-a', medName: 'بانادول', unit: 'tablet', qty: 5 },
  ] });
  const r = plan(o, priv({ 'med-a': mainEntry(100) }), 'accepted'); // default 2x10
  assert.equal(r.inventoryEntries['med-a'].shelfUnits, 100 - (20 + 10 + 5));
});

test('insufficient stock blocks acceptance naming the medicine, never clamps to zero', () => {
  assert.throws(
    () => plan(order(), priv({ 'med-a': mainEntry(30) }), 'accepted'),
    (e: any) => e instanceof OrderActionError && e.code === 'insufficient-stock' && e.message.includes('بانادول'),
  );
  // Missing entry while inventory is managed is also insufficient.
  assert.throws(
    () => plan(order(), priv({ 'med-b': mainEntry(30) }), 'accepted'),
    (e: any) => e.code === 'insufficient-stock',
  );
});

test('concurrent accepts: second plan against post-first stock is blocked', () => {
  const p1 = priv({ 'med-a': mainEntry(40) }); // exactly 2 boxes
  const first = plan(order(), p1, 'accepted');
  const after = priv({ 'med-a': first.inventoryEntries['med-a'] });
  assert.throws(() => plan(order({ id: 'o2' }), after, 'accepted'),
    (e: any) => e.code === 'insufficient-stock');
});

test('app-managed sheet entry deducts warehouseBoxes and keeps app fields', () => {
  const r = plan(order(), priv({ 'med-a': appEntry(10) }), 'accepted');
  assert.equal(r.inventoryEntries['med-a'].warehouseBoxes, 8);
  assert.equal(r.inventoryEntries['med-a'].shelfUnits, 8);
  assert.equal(r.inventoryEntries['med-a'].boxPrice, 65);
  assert.equal(r.inventoryEntries['med-a'].barcode, '6224001234567');
});

test('pharmacy with no inventory uploaded stays orderable, no deduction claimed', () => {
  const r = plan(order(), priv({}), 'accepted');
  assert.equal(r.remoteStatus, 'ready');
  assert.deepEqual(r.inventoryEntries, {});
  assert.equal(r.orderPatch.deducted, undefined);
  assert.equal(r.orderPatch.stockDeductionSkipped, 'no-inventory');
});

test('REGRESSION: rejecting a pending order does not increase inventory', () => {
  const r = plan(order(), priv({ 'med-a': mainEntry(100) }), 'rejected');
  assert.equal(r.remoteStatus, 'rejected');
  assert.deepEqual(r.inventoryEntries, {});
});

test('rejecting seen order without deduction does not touch inventory', () => {
  const r = plan(order({ status: 'seen' }), priv({ 'med-a': mainEntry(100) }), 'rejected');
  assert.deepEqual(r.inventoryEntries, {});
});

test('rejecting awaiting_customer restores only the verified deduction, once', () => {
  const o = order({ status: 'awaiting_customer', deducted: true, items: [
    { medId: 'med-a', medName: 'بانادول', unit: 'box', qty: 2, availability: 'available' },
    { medId: 'med-b', medName: 'أوجمنتين', unit: 'box', qty: 1, availability: 'unavailable' },
  ] });
  const r = plan(o, priv({ 'med-a': mainEntry(40), 'med-b': mainEntry(0) }), 'rejected');
  assert.equal(r.inventoryEntries['med-a'].shelfUnits, 80);
  assert.equal(r.inventoryEntries['med-b'], undefined); // never deducted
  assert.equal(r.orderPatch.deducted, false);
  assert.equal(r.orderPatch.stockRestoreAppliedAt, NOW);
  // Already restored: no second restoration.
  const again = plan({ ...o, stockRestoreAppliedAt: NOW - 1 }, priv({ 'med-a': mainEntry(80) }), 'rejected');
  assert.deepEqual(again.inventoryEntries, {});
});

test('customer_declined with pending restore applies it once, same status', () => {
  const o = order({ status: 'customer_declined', deducted: true });
  const r = plan(o, priv({ 'med-a': mainEntry(40) }), 'rejected');
  assert.equal(r.remoteStatus, 'customer_declined');
  assert.equal(r.inventoryEntries['med-a'].shelfUnits, 80);
  const done = plan({ ...o, deducted: false, stockRestoreAppliedAt: NOW }, priv({ 'med-a': mainEntry(80) }), 'rejected');
  assert.equal(done.noop, true);
});

test('reject after accept is refused honestly, no local restore plan', () => {
  for (const status of ['ready', 'partial_ready', 'picked_up', 'delivered']) {
    assert.throws(
      () => plan(order({ status, deducted: true }), priv({ 'med-a': mainEntry(40) }), 'rejected'),
      (e: any) => e.code === 'reject-after-accept-unsupported',
    );
  }
});

test('duplicate accept / reject / delivery / delivered are no-ops (no double deduct)', () => {
  assert.equal(plan(order({ status: 'ready', deducted: true }), priv({ 'med-a': mainEntry(40) }), 'accepted').noop, true);
  assert.equal(plan(order({ status: 'rejected' }), priv({}), 'rejected').noop, true);
  assert.equal(plan(order({ status: 'picked_up', deducted: true }), priv({}), 'delivery').noop, true);
  assert.equal(plan(order({ status: 'delivered', deducted: true }), priv({}), 'delivered').noop, true);
});

test('accept when stock already deducted does not deduct again', () => {
  const r = plan(order({ deducted: true }), priv({ 'med-a': mainEntry(40) }), 'accepted');
  assert.equal(r.remoteStatus, 'ready');
  assert.deepEqual(r.inventoryEntries, {});
});

test("another pharmacy's order cannot be acted on", () => {
  assert.throws(() => plan(order(), priv({ 'med-a': mainEntry(100) }), 'accepted', 'ph-2'),
    (e: any) => e.code === 'other-pharmacy');
  // Platform owner (expected '') may act; inventory doc is the order's pharmacy.
  assert.equal(plan(order(), priv({ 'med-a': mainEntry(100) }), 'accepted', '').remoteStatus, 'ready');
});

test('lifecycle transitions follow Firestore rules mapping', () => {
  assert.equal(plan(order({ status: 'seen' }), priv({ 'med-a': mainEntry(100) }), 'accepted').remoteStatus, 'ready');
  assert.equal(plan(order({ status: 'ready', deducted: true }), priv({}), 'preparing').remoteStatus, 'ready');
  assert.equal(plan(order({ status: 'ready', deducted: true }), priv({}), 'delivery').remoteStatus, 'picked_up');
  assert.equal(plan(order({ status: 'picked_up', deducted: true }), priv({}), 'delivered').remoteStatus, 'delivered');
  assert.throws(() => plan(order(), priv({}), 'delivery'), (e: any) => e.code === 'invalid-transition');
  assert.throws(() => plan(order(), priv({}), 'preparing'), (e: any) => e.code === 'accept-first');
  assert.throws(() => plan(order({ status: 'awaiting_customer', deducted: true }), priv({}), 'accepted'),
    (e: any) => e.code === 'awaiting-customer');
  assert.throws(() => plan(order({ status: 'cancelled' }), priv({}), 'accepted'),
    (e: any) => e.code === 'invalid-transition');
});

test('invalid lines and unavailable lines block acceptance', () => {
  assert.throws(() => plan(order({ items: [{ medId: '', medName: 'x', qty: 1 }] }),
    priv({ 'med-a': mainEntry(100) }), 'accepted'), (e: any) => e.code === 'invalid-line');
  assert.throws(() => plan(order({ items: [{ medId: 'med-a', medName: 'بانادول', qty: 0 }] }),
    priv({ 'med-a': mainEntry(100) }), 'accepted'), (e: any) => e.code === 'invalid-line');
  assert.throws(() => plan(order({ items: [{ medId: 'med-a', medName: 'بانادول', qty: 1, availability: 'unavailable' }] }),
    priv({ 'med-a': mainEntry(100) }), 'accepted'), (e: any) => e.code === 'unavailable-line');
});

test('missing order is an honest error', () => {
  assert.throws(() => plan(null, null, 'accepted'), (e: any) => e.code === 'order-not-found');
});
