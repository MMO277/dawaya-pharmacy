// Cost-price separation (2026-12-26): costs live in
// commercePharmacyCostPrivate (owner/manager only), never in the
// member-readable commercePharmacyPrivate inventories.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  canSeePharmacyCost, mergeCostsIntoInventories, splitInventoriesCost,
} from '../src/pharmacyCostPrivate.ts';
import { can } from '../src/permissions.ts';
import { mergeInventoryEntry } from '../src/pharmacyOps.ts';

test('split strips cost keys; merge back restores for manager display', () => {
  const { inventories, costs, hadLegacyCost } = splitInventoriesCost({
    a: { warehouseBoxes: 3, costPrice: 42, cost: 40, netUnitCostEgp: 39 },
    b: { warehouseBoxes: 1 },
  });
  assert.equal(hadLegacyCost, true);
  assert.deepEqual(inventories.a, { warehouseBoxes: 3 });
  assert.deepEqual(costs.a, { costPrice: 42, cost: 40, netUnitCostEgp: 39 });
  assert.equal(mergeCostsIntoInventories(inventories, costs).a.costPrice, 42);
});

test('viewCostPrices is owner/manager only', () => {
  assert.equal(can('pharmacy_owner', 'viewCostPrices'), true);
  assert.equal(can('pharmacy_manager', 'viewCostPrices'), true);
  for (const role of ['pharmacist', 'pharmacy_employee', 'employee', 'admin', 'owner', 'super_admin', 'chain_owner', ''])
    assert.equal(can(role, 'viewCostPrices'), false, role);
  assert.equal(canSeePharmacyCost('pharmacist'), false);
});

test('sheet merge never writes cost back into the shared document', () => {
  const merged = mergeInventoryEntry(
    { shelfUnits: 40, costPrice: 30, cost: 28, barcode: '123' },
    { medId: 'med1', name: 'دواء أ', ingredient: '', price: 55, qty: 2 },
    999,
  );
  assert.equal(merged.costPrice, undefined);
  assert.equal(merged.cost, undefined);
  assert.equal(merged.barcode, '123');
});

test('app wiring: cost doc only behind viewCostPrices / sheet-apply manager gate', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /COL_PHARMACY_COST_PRIVATE/);
  assert.match(app, /can\(staffRole, 'viewCostPrices'\)/);
  // Sheet apply (owner/manager-only) splits costs in the same transaction.
  assert.match(app, /splitInventoriesCost\(inventories\)/);
});
