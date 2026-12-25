import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ORDER_STATUS_LABEL, buildDecisionPayload, canDecideLines, canReject, canReturn,
  isPartialDecision, mapRemoteOrderStatus, parseCatalogue, rankInventoryAlternatives,
  resolveReason, searchCatalogue, validateLineChoices,
} from '../src/orderDecisions.ts';

const lines = [
  { itemId: 'eg-1', name: 'دواء أ' },
  { itemId: 'eg-2', name: 'دواء ب' },
];

test('decision payload: one entry per line, alternativeMedId only on alternative lines', () => {
  assert.deepEqual(
    buildDecisionPayload(lines, {
      0: { availability: 'available' },
      1: { availability: 'alternative', alternativeId: 'eg-9', alternativeName: 'بديل', alternativePrice: 50 },
    }),
    { decisions: [
      { medId: 'eg-1', availability: 'available' },
      { medId: 'eg-2', availability: 'alternative', alternativeMedId: 'eg-9' },
    ] });
  assert.deepEqual(
    buildDecisionPayload(lines, { 0: { availability: 'unavailable', alternativeId: 'eg-9' }, 1: { availability: 'available' } }),
    { decisions: [
      { medId: 'eg-1', availability: 'unavailable' },
      { medId: 'eg-2', availability: 'available' },
    ] });
});

test('validate: alternative needs a chosen different medicine; all-unavailable blocks accept', () => {
  assert.match(validateLineChoices(lines, { 0: { availability: 'alternative' }, 1: { availability: 'available' } })!, /اختار البديل/);
  assert.match(validateLineChoices(lines, { 0: { availability: 'alternative', alternativeId: 'eg-1' }, 1: { availability: 'available' } })!, /نفس الدواء/);
  assert.match(validateLineChoices(lines, { 0: { availability: 'unavailable' }, 1: { availability: 'unavailable' } })!, /ارفض الطلب بسبب/);
  assert.equal(validateLineChoices(lines, { 0: { availability: 'unavailable' }, 1: { availability: 'available' } }), null);
  assert.equal(isPartialDecision({ 0: { availability: 'available' } }), false);
  assert.equal(isPartialDecision({ 0: { availability: 'alternative', alternativeId: 'x' } }), true);
});

test('status mapping: awaiting/seen distinct, returned is never delivered', () => {
  assert.equal(mapRemoteOrderStatus('pending'), 'new');
  assert.equal(mapRemoteOrderStatus('seen'), 'seen');
  assert.equal(mapRemoteOrderStatus('awaiting_customer'), 'awaiting_customer');
  assert.equal(ORDER_STATUS_LABEL.awaiting_customer, 'مستني موافقة العميل على البديل');
  assert.equal(mapRemoteOrderStatus('ready'), 'preparing');
  assert.equal(mapRemoteOrderStatus('accepted'), 'accepted');
  assert.equal(mapRemoteOrderStatus('returned'), 'returned');
  assert.equal(ORDER_STATUS_LABEL.returned, 'مرتجع — رجع للمخزون');
  assert.equal(mapRemoteOrderStatus('partial_return'), 'partial_return');
  assert.notEqual(ORDER_STATUS_LABEL.partial_return, ORDER_STATUS_LABEL.delivered);
  assert.equal(mapRemoteOrderStatus('cancelled'), 'cancelled');
  assert.equal(mapRemoteOrderStatus('customer_declined'), 'customer_declined');
});

test('reject only pre-acceptance; return only after deduction states', () => {
  assert.equal(canReject('new'), true);
  assert.equal(canReject('seen'), true);
  for (const s of ['awaiting_customer', 'accepted', 'preparing', 'delivery', 'delivered', 'returned'] as const) {
    assert.equal(canReject(s), false, s);
  }
  for (const s of ['accepted', 'preparing', 'delivery', 'delivered'] as const) {
    assert.equal(canReturn(s), true, s);
  }
  assert.equal(canReturn('new'), false);
  assert.equal(canDecideLines('awaiting_customer'), false);
});

test('reason resolution: custom wins, empty stays empty (required)', () => {
  assert.equal(resolveReason('سبب جاهز', ''), 'سبب جاهز');
  assert.equal(resolveReason('سبب جاهز', '  سبب مكتوب  '), 'سبب مكتوب');
  assert.equal(resolveReason('', '   '), '');
});

test('inventory alternatives: same ingredient first, in-stock first, original excluded', () => {
  const items = [
    { id: 'eg-1', name: 'الأصلي', ingredient: 'Paracetamol', price: 30, qty: 5 },
    { id: 'eg-3', name: 'بديل خلصان', ingredient: 'paracetamol', price: 25, qty: 0 },
    { id: 'eg-4', name: 'بديل متوفر', ingredient: 'Paracetamol', price: 28, qty: 7 },
    { id: 'eg-5', name: 'دواء تاني', ingredient: 'Ibuprofen', price: 40, qty: 9 },
  ];
  const ranked = rankInventoryAlternatives(items, '', 'Paracetamol', 'eg-1');
  assert.deepEqual(ranked.map((c) => c.id), ['eg-4', 'eg-3']);
  assert.equal(ranked[0].sameIngredient, true);
  assert.equal(ranked[0].stock, 7);
  assert.equal(ranked[0].source, 'inventory');
  const byQuery = rankInventoryAlternatives(items, 'تاني', 'Paracetamol', 'eg-1');
  assert.deepEqual(byQuery.map((c) => c.id), ['eg-5']);
});

test('catalogue: parse index rows, search caps results, same ingredient first, inventory ids skipped', () => {
  const entries = parseCatalogue([
    { i: 'eg-1', n: 'Panadol 500', a: 'بانادول', g: 'Paracetamol', p: 45 },
    { i: 'eg-2', n: 'Adol 500', a: 'أدول', g: 'Paracetamol', p: 40 },
    { i: 'eg-3', n: 'Brufen', a: 'بروفين', g: 'Ibuprofen', p: 60 },
    { n: 'no id row' },
  ]);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].name, 'بانادول');
  const hits = searchCatalogue(entries, '500', 'Paracetamol', new Set(['eg-1']));
  assert.deepEqual(hits.map((h) => h.id), ['eg-2']);
  assert.equal(hits[0].sameIngredient, true);
  assert.equal(hits[0].price, 40);
  const sameOnly = searchCatalogue(entries, '', 'Ibuprofen', new Set());
  assert.deepEqual(sameOnly.map((h) => h.id), ['eg-3']);
});

test('unknown/missing status fails closed, never a fresh actionable order', async () => {
  const { canDecideLines: decide, canReject: reject, canReturn: ret } =
    await import('../src/orderDecisions.ts');
  for (const raw of ['', 'bogus_status', 'PENDING']) {
    assert.equal(mapRemoteOrderStatus(raw), 'unknown', raw);
    assert.equal(decide(mapRemoteOrderStatus(raw)), false, raw);
    assert.equal(reject(mapRemoteOrderStatus(raw)), false, raw);
    assert.equal(ret(mapRemoteOrderStatus(raw)), false, raw);
  }
  assert.equal(mapRemoteOrderStatus('failed_delivery'), 'delivery_failed');
  assert.equal(mapRemoteOrderStatus('not_received'), 'delivery_failed');
  assert.equal(canReject('delivery_failed'), false);
  assert.equal(canDecideLines('delivery_failed'), false);
});
