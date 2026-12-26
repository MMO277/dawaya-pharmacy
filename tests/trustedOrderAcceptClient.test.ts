import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TRUSTED_BASE_URL, acceptOrderViaTrustedWorker, cancelOrderViaTrustedWorker,
  assignCourierViaTrustedWorker, failedDeliveryViaTrustedWorker,
  mapTrustedCustomDecisions, mapTrustedDecisions, paymentProofDecisionViaTrustedWorker,
  returnOrderViaTrustedWorker, trustedAcceptEnabled, trustedBaseUrl,
} from '../src/trustedOrderAcceptClient.ts';

test('no env flag => base defaults to https://dawaya.online (no direct fallback)', () => {
  assert.equal(trustedBaseUrl(), DEFAULT_TRUSTED_BASE_URL);
  assert.equal(DEFAULT_TRUSTED_BASE_URL, 'https://dawaya.online');
  assert.equal(trustedAcceptEnabled(), true);
});

test('decisions stripped to medId/availability/alternativeMedId, alt only on alternative lines', () => {
  assert.deepEqual(
    mapTrustedDecisions([
      { medId: 'a', availability: 'alternative', alternativeMedId: ' b ', qty: 9 } as any,
      { medId: 'c', availability: 'unavailable', alternativeMedId: 'x' },
      { medId: 'd', availability: 'bogus' },
    ]),
    [
      { medId: 'a', availability: 'alternative', alternativeMedId: 'b' },
      { medId: 'c', availability: 'unavailable' },
      { medId: 'd', availability: 'available' },
    ]);
  assert.deepEqual(mapTrustedDecisions(undefined), []);
});

const fakeResp = (ok: boolean, status: number, data: any) => ({ ok, status, json: async () => data }) as Response;

test('accept posts {mode:partial,decisions} with bearer ID token to encoded order path', async () => {
  let seen: any;
  const r = await acceptOrderViaTrustedWorker({
    orderId: 'o/1', idToken: 'tok', baseUrl: 'https://staging.example/',
    decisions: [
      { medId: 'a', availability: 'available' },
      { medId: 'b', availability: 'alternative', alternativeMedId: 'c' },
    ],
    fetchFn: (async (url: any, opts: any) => { seen = { url, opts }; return fakeResp(true, 200, { ok: true, status: 'awaiting_customer', message: 'done' }); }) as any,
  });
  assert.equal(seen.url, 'https://staging.example/api/pharmacy/orders/o%2F1/accept');
  assert.equal(seen.opts.headers.Authorization, 'Bearer tok');
  assert.deepEqual(JSON.parse(seen.opts.body), {
    mode: 'partial',
    decisions: [
      { medId: 'a', availability: 'available' },
      { medId: 'b', availability: 'alternative', alternativeMedId: 'c' },
    ],
  });
  assert.deepEqual([r.ok, r.status, r.already], [true, 'awaiting_customer', false]);
});

test('cancel and return post {reason} to their endpoints', async () => {
  const seen: any[] = [];
  const fetchFn = (async (url: any, opts: any) => {
    seen.push({ url, body: JSON.parse(opts.body) });
    return fakeResp(true, 200, { ok: true, status: url.endsWith('/cancel') ? 'cancelled' : 'returned' });
  }) as any;
  const c = await cancelOrderViaTrustedWorker({ orderId: 'o1', idToken: 'tok', reason: '  البديل خلص  ', baseUrl: 'https://s.example', fetchFn });
  const r = await returnOrderViaTrustedWorker({ orderId: 'o1', idToken: 'tok', reason: 'العميل لم يستلم', baseUrl: 'https://s.example', fetchFn });
  assert.deepEqual(seen, [
    { url: 'https://s.example/api/pharmacy/orders/o1/cancel', body: { reason: 'البديل خلص' } },
    { url: 'https://s.example/api/pharmacy/orders/o1/return', body: { reason: 'العميل لم يستلم' } },
  ]);
  assert.deepEqual([c.ok, c.status, r.ok, r.status], [true, 'cancelled', true, 'returned']);
});

test('already-processed maps to ok+already (caller noop, no re-deduct/restore)', async () => {
  const r = await returnOrderViaTrustedWorker({
    orderId: 'o1', idToken: 'tok', reason: 'x', baseUrl: 'https://s.example',
    fetchFn: (async () => fakeResp(true, 200, { ok: true, already: true, status: 'returned', message: 'already' })) as any,
  });
  assert.deepEqual([r.ok, r.already, r.status], [true, true, 'returned']);
});

test('fail closed: HTTP error, ok-flag missing, and network error are all not-ok', async () => {
  const base = { orderId: 'o1', idToken: 'tok', decisions: [{ medId: 'a', availability: 'available' as const }], baseUrl: 'https://s.example' };
  const httpErr = await acceptOrderViaTrustedWorker({ ...base, fetchFn: (async () => fakeResp(false, 403, { ok: true, status: 'ready' })) as any });
  assert.equal(httpErr.ok, false);
  const noOk = await acceptOrderViaTrustedWorker({ ...base, fetchFn: (async () => fakeResp(true, 200, { status: 'ready' })) as any });
  assert.equal(noOk.ok, false);
  const net = await acceptOrderViaTrustedWorker({ ...base, fetchFn: (async () => { throw new Error('down'); }) as any });
  assert.deepEqual([net.ok, net.error], [false, 'NETWORK']);
  const denied = await acceptOrderViaTrustedWorker({ ...base, fetchFn: (async () => fakeResp(false, 409, { ok: false, error: 'INSUFFICIENT_STOCK', message: 'no stock' })) as any });
  assert.deepEqual([denied.ok, denied.error, denied.message], [false, 'INSUFFICIENT_STOCK', 'no stock']);
});

test('no ID token => not-ok and fetch never called', async () => {
  let calls = 0;
  const fetchFn = (async () => { calls++; return fakeResp(true, 200, { ok: true }); }) as any;
  assert.equal((await acceptOrderViaTrustedWorker({ orderId: 'o1', idToken: '', decisions: [], baseUrl: 'https://s.example', fetchFn })).error, 'NO_ID_TOKEN');
  assert.equal((await cancelOrderViaTrustedWorker({ orderId: 'o1', idToken: '', reason: 'x', baseUrl: 'https://s.example', fetchFn })).error, 'NO_ID_TOKEN');
  assert.equal(calls, 0);
});

test('custom decisions: price only on available special lines, nothing smuggled', async () => {
  assert.deepEqual(
    mapTrustedCustomDecisions([
      { customId: 'custom-1', availability: 'available', unitPrice: '40', qty: 9 } as any,
      { customId: 'custom-2', availability: 'unavailable', unitPrice: 10 } as any,
    ]),
    [
      { customId: 'custom-1', availability: 'available', unitPrice: 40 },
      { customId: 'custom-2', availability: 'unavailable' },
    ]);
  let seen: any;
  await acceptOrderViaTrustedWorker({
    orderId: 'o1', idToken: 'tok', baseUrl: 'https://staging.example',
    decisions: [{ medId: 'a', availability: 'available' }],
    customDecisions: [{ customId: 'custom-1', availability: 'available', unitPrice: 40 }],
    fetchFn: (async (url: any, opts: any) => { seen = { url, opts }; return fakeResp(true, 200, { ok: true, status: 'awaiting_customer', message: 'done' }); }) as any,
  });
  assert.deepEqual(JSON.parse(seen.opts.body).customDecisions,
    [{ customId: 'custom-1', availability: 'available', unitPrice: 40 }]);
});

test('failed delivery posts the structured payload; invalid input never reaches network', async () => {
  let seen: any;
  const fetchFn = (async (url: any, opts: any) => {
    seen = { url, body: JSON.parse(opts.body) };
    return fakeResp(true, 200, { ok: true, status: 'failed_delivery' });
  }) as any;
  const r = await failedDeliveryViaTrustedWorker({
    orderId: 'o1', idToken: 'tok', baseUrl: 'https://s.example', fetchFn,
    input: { reasonCode: 'customer_unreachable', note: '  ثلاث مكالمات  ', contactAttempts: 3 },
  });
  assert.equal(seen.url, 'https://s.example/api/pharmacy/orders/o1/failed-delivery');
  assert.deepEqual(seen.body, {
    reasonCode: 'customer_unreachable', note: 'ثلاث مكالمات',
    contactAttempts: 3, feeResponsibility: 'customer',
  });
  assert.deepEqual([r.ok, r.status], [true, 'failed_delivery']);
  let calls = 0;
  const counting = (async () => { calls++; return fakeResp(true, 200, { ok: true }); }) as any;
  const bad = await failedDeliveryViaTrustedWorker({
    orderId: 'o1', idToken: 'tok', baseUrl: 'https://s.example', fetchFn: counting,
    input: { reasonCode: 'customer_unreachable', contactAttempts: 0 },
  });
  assert.equal(bad.ok, false);
  assert.equal(calls, 0);
});

test('assign courier posts {courierId}; empty id never reaches network', async () => {
  let seen: any;
  const fetchFn = (async (url: any, opts: any) => {
    seen = { url, body: JSON.parse(opts.body) };
    return fakeResp(true, 200, { ok: true, status: 'picked_up' });
  }) as any;
  const r = await assignCourierViaTrustedWorker({
    orderId: 'o1', idToken: 'tok', courierId: ' courier-1 ',
    baseUrl: 'https://s.example', fetchFn,
  });
  assert.equal(seen.url, 'https://s.example/api/pharmacy/orders/o1/assign-courier');
  assert.deepEqual(seen.body, { courierId: 'courier-1' });
  assert.equal(r.ok, true);
  let calls = 0;
  const counting = (async () => { calls++; return fakeResp(true, 200, { ok: true }); }) as any;
  assert.equal((await assignCourierViaTrustedWorker({
    orderId: 'o1', idToken: 'tok', courierId: '', baseUrl: 'https://s.example', fetchFn: counting,
  })).ok, false);
  assert.equal(calls, 0);
});

test('payment-proof decision posts strict {decision, reason}; invalid never reaches network', async () => {
  const seen: any[] = [];
  const fetchFn = (async (url: any, opts: any) => {
    seen.push({ url, body: JSON.parse(opts.body), auth: opts.headers.Authorization });
    return fakeResp(true, 200, { ok: true, paymentStatus: 'proof_needs_clearer', proofStatus: 'needs_clearer' });
  }) as any;
  const r = await paymentProofDecisionViaTrustedWorker({
    orderId: 'o/1', idToken: 'tok', decision: 'needs_clearer',
    reason: '  رقم المرجع مش باين  ', baseUrl: 'https://staging.example/', fetchFn,
  });
  assert.equal(seen[0].url, 'https://staging.example/api/orders/o%2F1/payment-proof-decision');
  assert.deepEqual(seen[0].body, { decision: 'needs_clearer', reason: 'رقم المرجع مش باين' });
  assert.equal(seen[0].auth, 'Bearer tok');
  assert.deepEqual([r.ok, r.paymentStatus, r.proofStatus], [true, 'proof_needs_clearer', 'needs_clearer']);
  assert.ok(r.message.includes('صورة أوضح'));

  // Server message wins when present; HTTP/ok-flag failures stay not-ok.
  const denied = await paymentProofDecisionViaTrustedWorker({
    orderId: 'o1', idToken: 'tok', decision: 'reject', reason: 'المبلغ ناقص',
    baseUrl: 'https://staging.example',
    fetchFn: (async () => fakeResp(false, 403, { ok: false, error: 'FORBIDDEN', message: 'مش مسموح' })) as any,
  });
  assert.deepEqual([denied.ok, denied.error, denied.message], [false, 'FORBIDDEN', 'مش مسموح']);
  const noOk = await paymentProofDecisionViaTrustedWorker({
    orderId: 'o1', idToken: 'tok', decision: 'reject', reason: 'المبلغ ناقص',
    baseUrl: 'https://staging.example',
    fetchFn: (async () => fakeResp(true, 200, { paymentStatus: 'proof_rejected' })) as any,
  });
  assert.equal(noOk.ok, false);

  let calls = 0;
  const counting = (async () => { calls++; return fakeResp(true, 200, { ok: true }); }) as any;
  for (const bad of [
    { decision: 'reject', reason: '   ' },
    { decision: 'needs_clearer', reason: '' },
    { decision: 'confirm', reason: 'ok' },
    { decision: 'reject', reason: 'x'.repeat(301) },
  ] as any[]) {
    const res = await paymentProofDecisionViaTrustedWorker({
      orderId: 'o1', idToken: 'tok', baseUrl: 'https://staging.example', fetchFn: counting, ...bad,
    });
    assert.equal(res.ok, false, JSON.stringify(bad).slice(0, 60));
    assert.equal(res.error, 'INVALID_PROOF_DECISION');
  }
  assert.equal(calls, 0);
});
