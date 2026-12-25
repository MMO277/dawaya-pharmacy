import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPartialReturnSelection, canAdvanceDelivery, readDeliverySync,
} from '../src/deliverySync.ts';
import {
  courierReturnViaTrustedWorker, deliveryProgressViaTrustedWorker,
} from '../src/trustedOrderAcceptClient.ts';

test('stage labels: picked_up/arrived/delivered read the same everywhere', () => {
  assert.equal(readDeliverySync({ status: 'picked_up' }).label, 'خرج مع المندوب');
  assert.equal(readDeliverySync({ status: 'picked_up', deliveryStage: 'arrived', arrivedAt: 5 }).label, 'المندوب وصل');
  assert.equal(readDeliverySync({ status: 'delivered', deliveryStage: 'delivered' }).label, 'تم التسليم');
  assert.equal(readDeliverySync({ status: 'partial_return' }).label, 'تسليم جزئي');
  assert.equal(readDeliverySync({ status: 'ready' }).label, null);
  assert.equal(readDeliverySync(null).stage, null);
  assert.equal(readDeliverySync({ status: 'bogus', deliveryStage: 'bogus' }).stage, null);
});

test('arrivedAt proves arrived even before deliveryStage catches up', () => {
  const d = readDeliverySync({ status: 'picked_up', pickedUpAt: 100, arrivedAt: 200 });
  assert.deepEqual([d.stage, d.pickedUpAt, d.arrivedAt], ['arrived', 100, 200]);
  assert.deepEqual(d.timeline.map((t) => [t.stage, t.done]), [
    ['picked_up', true], ['arrived', true], ['delivered', false],
  ]);
});

test('timeline timestamps from server entries and Timestamp-like values', () => {
  const d = readDeliverySync({
    status: 'delivered',
    timeline: [{ stage: 'picked_up', at: 10 }, { stage: 'arrived', at: 20 }],
    deliveredAt: { seconds: 30, nanoseconds: 0 },
  });
  assert.deepEqual(d.timeline.map((t) => t.at), [10, 20, 30000]);
  assert.ok(d.timeline.every((t) => t.done));
});

test('partial return: returned items, refund_due and cash due are read, not guessed', () => {
  const d = readDeliverySync({
    status: 'partial_return',
    items: [
      { medId: 'a', medName: 'دواء أ', qty: 2, returnedQty: 1 },
      { medId: 'b', medName: 'دواء ب', qty: 1, returnedQty: 0 },
    ],
    payment: { method: 'instapay', refund: { state: 'refund_due', amount: 50 } },
    cashDue: 0,
  });
  assert.equal(d.partial, true);
  assert.deepEqual(d.returnedItems, [{ index: 0, medId: 'a', name: 'دواء أ', qty: 1 }]);
  assert.deepEqual(d.refund, { state: 'refund_due', amount: 50, due: true });
  assert.equal(d.cashDue, 0);
  // A settled/zero refund is not "due"; absent data stays absent.
  assert.equal(readDeliverySync({ payment: { refund: { state: 'refunded', amount: 50 } } }).refund?.due, false);
  assert.equal(readDeliverySync({}).refund, null);
  assert.deepEqual(readDeliverySync({}).returnedItems, []);
});

test('explicit returnedItems win over per-line returnedQty', () => {
  const d = readDeliverySync({
    status: 'partial_return',
    returnedItems: [{ medId: 'a', medName: 'دواء أ', returnedQty: 2 }],
    items: [{ medId: 'a', medName: 'دواء أ', qty: 3, returnedQty: 1 }],
  });
  assert.deepEqual(d.returnedItems, [{ medId: 'a', name: 'دواء أ', qty: 2 }]);
});

test('canAdvanceDelivery: forward only, closed orders fail closed', () => {
  assert.equal(canAdvanceDelivery({ status: 'ready' }, 'picked_up'), true);
  assert.equal(canAdvanceDelivery({ status: 'pending' }, 'picked_up'), false);
  assert.equal(canAdvanceDelivery({ status: 'picked_up' }, 'arrived'), true);
  assert.equal(canAdvanceDelivery({ status: 'ready' }, 'arrived'), false);
  assert.equal(canAdvanceDelivery({ status: 'picked_up', deliveryStage: 'arrived' }, 'delivered'), true);
  assert.equal(canAdvanceDelivery({ status: 'delivered' }, 'arrived'), false);
  assert.equal(canAdvanceDelivery({ status: 'partial_return' }, 'delivered'), false);
  assert.equal(canAdvanceDelivery({ status: 'cancelled' }, 'picked_up'), false);
  // Repeating the current stage is allowed (server answers already/noop).
  assert.equal(canAdvanceDelivery({ status: 'picked_up' }, 'picked_up'), true);
});

test('partial selection validates quantities and builds courier-return payload', () => {
  const lines = [{ qty: 2, name: 'أ' }, { qty: 1, name: 'ب' }];
  const ok = buildPartialReturnSelection({ lines, refused: { 0: 1 } });
  assert.ok('selection' in ok);
  if ('selection' in ok) {
    assert.deepEqual(ok.selection.lines, [{ index: 0, returnedQty: 1 }]);
    assert.equal(ok.selection.full, false);
  }
  const full = buildPartialReturnSelection({ lines, refused: { 0: 2, 1: 1 }, reason: ' رفض الكل ' });
  assert.ok('selection' in full && full.selection.full && full.selection.reason === 'رفض الكل');
  assert.ok('error' in buildPartialReturnSelection({ lines, refused: {} }));
  assert.ok('error' in buildPartialReturnSelection({ lines, refused: { 0: 3 } }));
  assert.ok('error' in buildPartialReturnSelection({ lines, refused: { 0: 1.5 } }));
  assert.ok('error' in buildPartialReturnSelection({ lines, refused: { 9: 1 } }));
  assert.ok('error' in buildPartialReturnSelection({ lines: [], refused: { 0: 1 } }));
});

const fakeResp = (ok: boolean, status: number, data: any) => ({ ok, status, json: async () => data }) as Response;

test('delivery-progress posts {stage} to the order-flow endpoint with bearer token', async () => {
  let seen: any;
  const r = await deliveryProgressViaTrustedWorker({
    orderId: 'o/1', idToken: 'tok', stage: 'arrived', baseUrl: 'https://staging.example/',
    fetchFn: (async (url: any, opts: any) => {
      seen = { url, opts };
      return fakeResp(true, 200, { ok: true, status: 'picked_up', deliveryStage: 'arrived' });
    }) as any,
  });
  assert.equal(seen.url, 'https://staging.example/api/orders/o%2F1/delivery-progress');
  assert.equal(seen.opts.headers.Authorization, 'Bearer tok');
  assert.deepEqual(JSON.parse(seen.opts.body), { stage: 'arrived' });
  assert.deepEqual([r.ok, r.deliveryStage], [true, 'arrived']);
});

test('delivery-progress fails closed: 404 (route not live yet), bad stage, no token', async () => {
  const notLive = await deliveryProgressViaTrustedWorker({
    orderId: 'o1', idToken: 'tok', stage: 'picked_up', baseUrl: 'https://s.example',
    fetchFn: (async () => fakeResp(false, 404, {})) as any,
  });
  assert.deepEqual([notLive.ok, notLive.error], [false, 'HTTP_404']);
  let calls = 0;
  const counting = (async () => { calls++; return fakeResp(true, 200, { ok: true }); }) as any;
  assert.equal((await deliveryProgressViaTrustedWorker({
    orderId: 'o1', idToken: 'tok', stage: 'bogus' as any, baseUrl: 'https://s.example', fetchFn: counting,
  })).ok, false);
  assert.equal((await deliveryProgressViaTrustedWorker({
    orderId: 'o1', idToken: '', stage: 'arrived', baseUrl: 'https://s.example', fetchFn: counting,
  })).error, 'NO_ID_TOKEN');
  assert.equal(calls, 0);
});

test('courier-return posts stripped {reason,lines}; invalid lines never reach network', async () => {
  let seen: any;
  const r = await courierReturnViaTrustedWorker({
    orderId: 'o1', idToken: 'tok', reason: ' رفض جزء ', baseUrl: 'https://s.example',
    lines: [{ index: 0, returnedQty: 1, medId: 'smuggled' } as any],
    fetchFn: (async (url: any, opts: any) => {
      seen = { url, body: JSON.parse(opts.body) };
      return fakeResp(true, 200, { ok: true, status: 'partial_return' });
    }) as any,
  });
  assert.equal(seen.url, 'https://s.example/api/orders/o1/courier-return');
  assert.deepEqual(seen.body, { reason: 'رفض جزء', lines: [{ index: 0, returnedQty: 1 }] });
  assert.deepEqual([r.ok, r.status], [true, 'partial_return']);
  let calls = 0;
  const counting = (async () => { calls++; return fakeResp(true, 200, { ok: true }); }) as any;
  assert.equal((await courierReturnViaTrustedWorker({
    orderId: 'o1', idToken: 'tok', reason: 'x', lines: [], baseUrl: 'https://s.example', fetchFn: counting,
  })).ok, false);
  assert.equal((await courierReturnViaTrustedWorker({
    orderId: 'o1', idToken: 'tok', reason: 'x', lines: [{ index: 0, returnedQty: 0 }],
    baseUrl: 'https://s.example', fetchFn: counting,
  })).ok, false);
  assert.equal(calls, 0);
});
