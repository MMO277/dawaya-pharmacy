import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  baseTabletsForRule,
  resolveUnitRules,
  sanitizeConversionRules,
  unitRulesMirrorPatch,
} from '../src/unitRules.ts';
import { planOrderAction } from '../src/orderTransaction.ts';

// Custom pack used across these tests: 3 strips x 7 tablets = 21/box,
// deliberately different from the 2x10 fallback in both dimensions.
const CUSTOM = { stripsPerBox: 3, tabsPerStrip: 7 };
const CUSTOM_RETAIL = { boxPrice: 90, looseBoxBase: 99, ...CUSTOM, allowStrip: true, allowTablet: true };

test('sanitize keeps conversion only, drops prices and invalid entries', () => {
  assert.deepEqual(
    sanitizeConversionRules({
      'med-a': CUSTOM_RETAIL,
      'med-b': { boxPrice: 10, stripsPerBox: 0, tabsPerStrip: 10 },
      'med-c': { stripsPerBox: 'x', tabsPerStrip: 10 },
      'med-d': null,
    }),
    { 'med-a': CUSTOM },
  );
  assert.deepEqual(sanitizeConversionRules(undefined), {});
  assert.deepEqual(sanitizeConversionRules(null), {});
});

test('resolve merges per medicine: public wins, private-only medicine survives', () => {
  const resolved = resolveUnitRules(
    { 'med-a': CUSTOM_RETAIL },
    {
      'med-a': { stripsPerBox: 2, tabsPerStrip: 10 },
      'med-b': { stripsPerBox: 4, tabsPerStrip: 5 },
    },
  );
  assert.equal(resolved['med-a'].stripsPerBox, 3);
  assert.equal(resolved['med-a'].tabsPerStrip, 7);
  assert.equal(resolved['med-a'].boxPrice, 90);
  assert.deepEqual(resolved['med-b'], { stripsPerBox: 4, tabsPerStrip: 5 });
});

test('resolve falls back to the mirror when the public conversion is unusable', () => {
  const resolved = resolveUnitRules(
    { 'med-a': { boxPrice: 90, stripsPerBox: 0, tabsPerStrip: -1 } },
    { 'med-a': CUSTOM },
  );
  assert.equal(resolved['med-a'].stripsPerBox, 3);
  assert.equal(resolved['med-a'].tabsPerStrip, 7);
  assert.equal(resolved['med-a'].boxPrice, 90);
});

test('mirror patch: absent public map never wipes a legacy private mirror', () => {
  assert.equal(unitRulesMirrorPatch(undefined, { 'med-a': CUSTOM }), null);
  assert.equal(unitRulesMirrorPatch(null, { 'med-a': CUSTOM }), null);
});

test('mirror patch: stale, missing, deleted and price-carrying mirrors are repaired sanitized', () => {
  // Missing mirror (legacy public-only rules).
  assert.deepEqual(unitRulesMirrorPatch({ 'med-a': CUSTOM_RETAIL }, undefined), { 'med-a': CUSTOM });
  // Stale conversion.
  assert.deepEqual(
    unitRulesMirrorPatch({ 'med-a': CUSTOM_RETAIL }, { 'med-a': { stripsPerBox: 2, tabsPerStrip: 10 } }),
    { 'med-a': CUSTOM },
  );
  // Medicine deleted from the canonical map leaves the mirror too.
  assert.deepEqual(
    unitRulesMirrorPatch({}, { 'med-a': CUSTOM }),
    {},
  );
  // Legacy private map carrying retail prices is rewritten conversion-only.
  assert.deepEqual(
    unitRulesMirrorPatch({ 'med-a': CUSTOM_RETAIL }, { 'med-a': CUSTOM_RETAIL }),
    { 'med-a': CUSTOM },
  );
  // Already in step: no write.
  assert.equal(unitRulesMirrorPatch({ 'med-a': CUSTOM_RETAIL }, { 'med-a': CUSTOM }), null);
});

test('custom box/strip/tablet conversion, with 2x10 only as the no-rule default', () => {
  assert.equal(baseTabletsForRule(CUSTOM, 'box', 1), 21);
  assert.equal(baseTabletsForRule(CUSTOM, 'strip', 2), 14);
  assert.equal(baseTabletsForRule(CUSTOM, 'tablet', 3), 3);
  assert.equal(baseTabletsForRule(undefined, 'box', 1), 20);
  assert.equal(baseTabletsForRule(undefined, 'strip', 1), 10);
});


const NOW = 1_700_000_000_000;
const entry = (shelfUnits: number) => ({ shelfUnits, warehouseBoxes: 7, outOfStock: false, costPrice: 42 });
const mixedOrder = () => ({
  id: 'o1', pharmacyId: 'ph-1', status: 'pending', deducted: false,
  items: [
    { medId: 'med-a', medName: 'دواء', unit: 'box', qty: 1, unitPrice: 90 },
    { medId: 'med-a', medName: 'دواء', unit: 'strip', qty: 2, unitPrice: 30 },
    { medId: 'med-a', medName: 'دواء', unit: 'tablet', qty: 3, unitPrice: 5 },
  ],
});
const plan = (privateData: any, publicPharmacy: any, action: any = 'accepted', order: any = mixedOrder()) =>
  planOrderAction({ order, privateData, publicPharmacy, action, expectedPharmacyId: 'ph-1', now: NOW });

test('accept converts custom box+strip+tablet from public-only rules (21+14+3=38)', () => {
  // Regression: the pharmacy planner used to read the private doc only,
  // so rules authored in main Dawaya (public doc) fell back to 2x10 and
  // this order needed 43 tablets instead of 38.
  const r = plan(
    { inventories: { 'med-a': entry(40) } },
    { unitRules: { 'med-a': CUSTOM_RETAIL } },
  );
  assert.equal(r.inventoryEntries['med-a'].shelfUnits, 2);
  assert.equal(r.inventoryEntries['med-a'].costPrice, undefined); // cost split out of shared doc
});

test('accept converts from the private mirror when the public map lacks the medicine', () => {
  const r = plan(
    { inventories: { 'med-a': entry(40) }, unitRules: { 'med-a': CUSTOM } },
    { unitRules: { 'med-other': { stripsPerBox: 2, tabsPerStrip: 10 } } },
  );
  assert.equal(r.inventoryEntries['med-a'].shelfUnits, 2);
});

test('accept blocks when the custom conversion exceeds the shelf', () => {
  assert.throws(
    () => plan(
      { inventories: { 'med-a': entry(37) } },
      { unitRules: { 'med-a': CUSTOM_RETAIL } },
    ),
    (e: any) => e.code === 'insufficient-stock',
  );
});

test('restore after customer decline returns the custom-converted amount', () => {
  const order = { ...mixedOrder(), status: 'customer_declined', deducted: true };
  const r = plan(
    { inventories: { 'med-a': entry(2) } },
    { unitRules: { 'med-a': CUSTOM_RETAIL } },
    'rejected',
    order,
  );
  assert.equal(r.inventoryEntries['med-a'].shelfUnits, 40);
});
