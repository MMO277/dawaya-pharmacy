import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseRxQuoteTotal, planRxQuote, rxQuoteMessageText, validateRxQuote,
  RX_QUOTE_MAX_EGP, RX_RETENTION_MS,
} from '../src/pharmacyOps.ts';
import { can } from '../src/permissions.ts';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const NOW = 1_800_000_000_000;
const thread = (over: Record<string, any> = {}) => ({
  pharmacyId: 'ph1',
  status: 'waiting_pharmacist',
  messages: [{ id: 'm0', sender: 'patient', text: 'عايز تسعيرة الروشتة', time: 'x', sentAt: NOW - 60_000 }],
  ...over,
});

test('quoteRx is owner/manager/pharmacist only; employee and platform admin view-only/none', () => {
  for (const r of ['pharmacy_owner', 'pharmacy_manager', 'pharmacist']) {
    assert.equal(can(r, 'quoteRx'), true, r);
    assert.equal(can(r, 'sendChat'), true, r);
  }
  // Employee may view the thread but never quote, send or mark read
  // (main firestore.rules: employee may not write the thread at all).
  assert.equal(can('pharmacy_employee', 'viewChat'), true);
  for (const p of ['quoteRx', 'sendChat', 'markChatRead'] as const) {
    assert.equal(can('pharmacy_employee', p), false, p);
  }
  for (const r of ['owner', 'super_admin', 'admin', 'chain_owner', 'regional_manager', 'customer', '']) {
    assert.equal(can(r, 'quoteRx'), false, r || '(empty)');
  }
});

test('quote total parsing accepts phone-typed EGP and rejects junk', () => {
  assert.equal(parseRxQuoteTotal('250'), 250);
  assert.equal(parseRxQuoteTotal('250.50'), 250.5);
  assert.equal(parseRxQuoteTotal('٢٥٠٫٥'), 250.5);
  assert.equal(parseRxQuoteTotal('1,250'), 1250);
  assert.equal(parseRxQuoteTotal('12,5'), 12.5);
  assert.equal(parseRxQuoteTotal(' 300 '), 300);
  for (const bad of ['', ' ', 'abc', '-5', '+5', '1e3', '25a', '1.2.3', 'جنيه', '.5']) {
    assert.equal(parseRxQuoteTotal(bad), null, bad);
  }
});

test('quote validation: >0, rules cap, piastres only, bounded note', () => {
  assert.equal(validateRxQuote('250', ''), '');
  assert.equal(validateRxQuote('0.01', 'ملاحظة'), '');
  assert.equal(validateRxQuote(String(RX_QUOTE_MAX_EGP), ''), '');
  assert.notEqual(validateRxQuote('0', ''), '');
  assert.notEqual(validateRxQuote('-1', ''), '');
  assert.notEqual(validateRxQuote('', ''), '');
  assert.notEqual(validateRxQuote(String(RX_QUOTE_MAX_EGP + 1), ''), '');
  assert.notEqual(validateRxQuote('10.123', ''), '');
  assert.notEqual(validateRxQuote('250', 'x'.repeat(501)), '');
  assert.equal(validateRxQuote('250', 'x'.repeat(500)), '');
});

test('quote plan writes exactly the main-rules schema, append-only', () => {
  const t = thread();
  const plan = planRxQuote({
    thread: t, expectedPharmacyId: 'ph1', totalEgp: 250.5,
    note: 'صنف بديل بنفس المادة', now: NOW, messageId: 'm-1',
  });
  // Only keys firestore.rules allows a decider to touch on
  // commerceRxThreads, and no order/payment fields are invented.
  assert.deepEqual(Object.keys(plan).sort(), [
    'messages', 'pharmacistLastReplyAt', 'quotedTotalEgp',
    'retentionExpiresAt', 'status', 'updatedAt',
  ]);
  assert.equal(plan.status, 'quoted');
  assert.equal(plan.quotedTotalEgp, 250.5);
  assert.equal(plan.updatedAt, NOW);
  assert.equal(plan.pharmacistLastReplyAt, NOW);
  assert.equal(plan.retentionExpiresAt, NOW + RX_RETENTION_MS);
  assert.equal(plan.messages.length, 2);
  assert.deepEqual(plan.messages[0], t.messages[0]);
  assert.equal(plan.messages[1].sender, 'pharmacist');
  assert.ok(plan.messages[1].text.includes('تسعيرة الروشتة'));
  assert.ok(plan.messages[1].text.includes('صنف بديل بنفس المادة'));
  assert.ok(plan.messages[1].text.includes('مش طلب ولا دفع'));
  assert.ok(plan.messages[1].text.includes('موافق على التسعيرة'));
  for (const k of ['orderId', 'payment', 'total', 'items', 'patientUid']) {
    assert.ok(!(k in plan), k);
  }
});

test('re-quote before approval is allowed; after approval it fails closed', () => {
  const requote = planRxQuote({
    thread: thread({ status: 'quoted', quotedTotalEgp: 200 }),
    expectedPharmacyId: 'ph1', totalEgp: 180, note: '', now: NOW, messageId: 'm-2',
  });
  assert.equal(requote.status, 'quoted');
  assert.equal(requote.quotedTotalEgp, 180);
  assert.throws(
    () => planRxQuote({
      thread: thread({ status: 'approved', quotedTotalEgp: 200 }),
      expectedPharmacyId: 'ph1', totalEgp: 180, note: '', now: NOW, messageId: 'm-3',
    }),
    /rx-already-approved/,
  );
  for (const status of ['', 'pending', 'cancelled', 'delivered']) {
    assert.throws(
      () => planRxQuote({
        thread: thread({ status }), expectedPharmacyId: 'ph1',
        totalEgp: 100, note: '', now: NOW, messageId: 'm-4',
      }),
      /rx-not-quotable/, status,
    );
  }
});

test('quote plan rejects other pharmacy, bad totals, spam pace, missing thread', () => {
  assert.throws(
    () => planRxQuote({ thread: thread(), expectedPharmacyId: 'ph2', totalEgp: 100, note: '', now: NOW, messageId: 'm' }),
    /rx-other-pharmacy/,
  );
  assert.throws(
    () => planRxQuote({ thread: null, expectedPharmacyId: 'ph1', totalEgp: 100, note: '', now: NOW, messageId: 'm' }),
    /rx-not-found/,
  );
  for (const totalEgp of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, RX_QUOTE_MAX_EGP + 1, 10.123]) {
    assert.throws(
      () => planRxQuote({ thread: thread(), expectedPharmacyId: 'ph1', totalEgp, note: '', now: NOW, messageId: 'm' }),
      /rx-invalid-quote/, String(totalEgp),
    );
  }
  const recent = thread({
    messages: [{ id: 'm0', sender: 'pharmacist', text: 'أهلًا', time: 'x', sentAt: NOW - 1000 }],
  });
  assert.throws(
    () => planRxQuote({ thread: recent, expectedPharmacyId: 'ph1', totalEgp: 100, note: '', now: NOW, messageId: 'm' }),
    /rx-too-fast/,
  );
});

test('retention expiry only moves forward with the quote message', () => {
  const later = NOW + RX_RETENTION_MS + 3_600_000;
  const plan = planRxQuote({
    thread: thread({ retentionExpiresAt: later }),
    expectedPharmacyId: 'ph1', totalEgp: 100, note: '', now: NOW, messageId: 'm-5',
  });
  assert.equal(plan.retentionExpiresAt, later);
  assert.ok(rxQuoteMessageText(100, '').includes('١٠٠'));
});

test('App wiring: quote form is role-gated, transactional, fail-closed', () => {
  const app = read('src/App.tsx');
  assert.ok(app.includes("can(staffRole, 'quoteRx')"));
  assert.ok(app.includes('planRxQuote'));
  assert.ok(app.includes('validateRxQuote'));
  assert.ok(app.includes("doc(db, 'commerceRxThreads', thread.id)"));
  assert.ok(app.includes('quotedTotalEgp: typeof d.quotedTotalEgp'));
  assert.ok(app.includes('تسعيرة الروشتة من غير طلب'));
  assert.ok(app.includes('إرسال التسعيرة للعميل'));
  assert.ok(app.includes('تسعير الروشتة للمالك/المدير/الصيدلي بس، ودورك مشاهدة فقط'));
  // Permission denial is reported as not sent, never fake success.
  assert.ok(app.includes('قواعد الأمان رفضت التسعيرة'));
  assert.ok(app.includes('ومفيش تسعيرة اتبعتت'));
  // Draft is bound to its thread; approved threads get no quote form.
  assert.ok(app.includes('quoteDraft.threadId === thread.id'));
  assert.ok(app.includes("thread.status === 'waiting_pharmacist' || thread.status === 'quoted'"));
  assert.ok(app.includes('العميل وافق على التسعيرة'));
  // Quoting never creates an order or touches commerce acceptance.
  const start = app.indexOf('const sendQuote');
  const end = app.indexOf('// Read stamp is real too', start);
  assert.ok(start >= 0 && end > start);
  const quoteCode = app.slice(start, end);
  for (const bad of ['commerceOrders', 'acceptingOrders', 'setDoc', 'payment']) {
    assert.ok(!quoteCode.includes(bad), bad);
  }
});
