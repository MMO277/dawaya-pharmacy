import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  normalizePaymentMethods, enabledPaymentMethods, orderPaymentOf,
  normalizeEgyptianMobile, normalizeInstapayId,
  PAYMENT_STATUS_LABELS, isPaymentProofReviewable, isTransferDispatchBlocked,
  normalizePaymentProof, validatePaymentProofDecision,
  PAYMENT_PROOF_IMAGE_MAX_CHARS,
} from '../src/paymentMethods.ts';
import { paymentConfirmViaTrustedWorker } from '../src/trustedOrderAcceptClient.ts';

test('legacy pharmacy defaults to cash only; transfer flags are strict booleans', () => {
  assert.deepEqual(normalizePaymentMethods(null), { cash: true, vodafone_cash: false, instapay: false });
  assert.deepEqual(normalizePaymentMethods({ cash: false, vodafone_cash: true, instapay: 'yes' }),
    { cash: false, vodafone_cash: true, instapay: false });
  assert.deepEqual(enabledPaymentMethods({ cash: true, instapay: true }, false), ['instapay']);
});

test('identifier validation matches the rules/server contract', () => {
  assert.equal(normalizeEgyptianMobile('+20 101 234 5678'), '01012345678');
  assert.equal(normalizeEgyptianMobile('01312345678'), '');
  assert.equal(normalizeInstapayId('pharmacy@instapay'), 'pharmacy@instapay');
  assert.equal(normalizeInstapayId('https://evil.example/x'), '');
  const pay = orderPaymentOf({ payment: { method: 'instapay', status: 'transfer_reported', identifier: 'x' } } as any);
  assert.equal((pay as any).identifier, undefined);
});

test('payment confirm posts empty body to the trusted endpoint, fail-closed', async () => {
  let seen: any;
  const ok = await paymentConfirmViaTrustedWorker({
    orderId: 'o/1', idToken: 'tok', baseUrl: 'https://staging.example/',
    fetchFn: (async (url: any, opts: any) => {
      seen = { url, opts };
      return { ok: true, status: 200, json: async () => ({ ok: true, paymentStatus: 'receipt_confirmed', message: 'تم' }) };
    }) as any,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.paymentStatus, 'receipt_confirmed');
  assert.equal(seen.url, 'https://staging.example/api/orders/o%2F1/payment-confirm');
  assert.deepEqual(JSON.parse(seen.opts.body), {});

  const denied = await paymentConfirmViaTrustedWorker({
    orderId: 'o1', idToken: 'tok', baseUrl: 'https://staging.example',
    fetchFn: (async () => ({ ok: false, status: 403, json: async () => ({ ok: false, error: 'FORBIDDEN', message: 'مش مسموح' }) })) as any,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.error, 'FORBIDDEN');
});

test('identifiers are never persisted on the device by the settings UI', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const start = app.indexOf('function PaymentSettings');
  const end = app.indexOf('// ---- Pharmacy-system linking', start);
  const section = app.slice(start, end);
  assert.ok(start > 0 && end > start);
  assert.doesNotMatch(section, /localStorage|save\('dp-|load\('dp-/);
  assert.match(section, /commercePharmacyPaymentPrivate/);
  // Identifiers + flags land in ONE atomic batch, never two writes
  // that could half-publish.
  assert.match(section, /const batch = writeBatch\(db\);/);
  assert.match(section, /batch\.set\(doc\(db, 'commercePharmacyPaymentPrivate'/);
  assert.match(section, /batch\.set\(doc\(db, 'commercePharmacies'/);
  assert.match(section, /await batch\.commit\(\);/);
  assert.doesNotMatch(section, /await setDoc\(doc\(db, 'commercePharmacy/);
});

const proofImage = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
const proofDoc = {
  orderId: 'o1', pharmacyId: 'ph1', patientUid: 'patient-1',
  method: 'vodafone_cash', amountDue: 235, referenceLast: 'TX-483920',
  imageDataUrl: proofImage, status: 'submitted',
  submittedAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000,
};

test('proof statuses: labels, order metadata, image/identifier never ride the order', () => {
  for (const status of ['proof_rejected', 'proof_needs_clearer'] as const) {
    assert.ok(PAYMENT_STATUS_LABELS[status].includes('صورة'), status);
    const pay = orderPaymentOf({ payment: {
      method: 'instapay', status, proofStatus: status === 'proof_rejected' ? 'rejected' : 'needs_clearer',
      proofSubmittedAt: 111, proofDecisionReason: '  الصورة مش واضحة  ', proofDecidedAt: 222,
      imageDataUrl: proofImage, identifier: '01000000000',
    } } as any);
    assert.equal(pay.status, status);
    assert.equal(pay.proofDecisionReason, 'الصورة مش واضحة');
    assert.equal(pay.proofSubmittedAt, 111);
    assert.equal((pay as any).imageDataUrl, undefined);
    assert.equal((pay as any).identifier, undefined);
  }
  // Unknown status still fails closed to awaiting_transfer for transfers.
  assert.equal(orderPaymentOf({ payment: { method: 'instapay', status: 'paid_maybe' } } as any).status,
    'awaiting_transfer');
});

test('dispatch blocked for every unconfirmed transfer state; cash unaffected', () => {
  for (const status of ['awaiting_transfer', 'transfer_reported', 'proof_rejected', 'proof_needs_clearer'] as const) {
    assert.equal(isTransferDispatchBlocked({ method: 'vodafone_cash', status }), true, status);
    assert.equal(isTransferDispatchBlocked({ method: 'instapay', status }), true, status);
  }
  assert.equal(isTransferDispatchBlocked({ method: 'vodafone_cash', status: 'receipt_confirmed' }), false);
  assert.equal(isTransferDispatchBlocked({ method: 'cash', status: 'due_on_delivery' }), false);
  assert.equal(isPaymentProofReviewable({ method: 'instapay', status: 'transfer_reported' }), true);
  assert.equal(isPaymentProofReviewable({ method: 'instapay', status: 'proof_rejected' }), false);
  assert.equal(isPaymentProofReviewable({ method: 'cash', status: 'transfer_reported' }), false);
});

test('proof normalizer accepts a submitted JPEG proof and drops patientUid', () => {
  const proof = normalizePaymentProof(proofDoc, 'o1');
  assert.ok(proof);
  assert.equal(proof.imageDataUrl, proofImage);
  assert.equal(proof.amountDue, 235);
  assert.equal(proof.referenceLast, '483920');
  assert.equal((proof as any).patientUid, undefined);
});

test('proof normalizer fails closed on bad image/status/method/order', () => {
  const bad: any[] = [
    null, 'x', [],
    { ...proofDoc, orderId: 'other' },
    { ...proofDoc, pharmacyId: '' },
    { ...proofDoc, method: 'cash' },
    { ...proofDoc, method: 'card' },
    { ...proofDoc, status: 'pending' },
    { ...proofDoc, status: 'submitted', imageDataUrl: '' },
    { ...proofDoc, imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=' },
    { ...proofDoc, imageDataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' },
    { ...proofDoc, imageDataUrl: 'https://evil.example/proof.jpg' },
    { ...proofDoc, imageDataUrl: 'data:image/jpeg;base64,not base64!!' },
    { ...proofDoc, imageDataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(PAYMENT_PROOF_IMAGE_MAX_CHARS) },
    { ...proofDoc, amountDue: '235' },
    { ...proofDoc, submittedAt: 0 },
  ];
  for (const doc of bad) assert.equal(normalizePaymentProof(doc, 'o1'), null, JSON.stringify(doc)?.slice(0, 80));
});

test('proof normalizer strips the image once decided/confirmed (privacy minimization)', () => {
  for (const status of ['rejected', 'needs_clearer', 'confirmed'] as const) {
    const proof = normalizePaymentProof(
      { ...proofDoc, status, decisionReason: 'سبب', decidedAt: 5, confirmedAt: 6, expiresAt: 7 }, 'o1');
    assert.ok(proof, status);
    assert.equal(proof.imageDataUrl, '', status);
  }
  // Decided docs with the image already deleted server-side are valid.
  assert.ok(normalizePaymentProof({ ...proofDoc, status: 'rejected', imageDataUrl: undefined }, 'o1'));
});

test('proof decision validation: reason mandatory and bounded, decision strict', () => {
  assert.equal(validatePaymentProofDecision('reject', 'المبلغ ناقص'), null);
  assert.equal(validatePaymentProofDecision('needs_clearer', 'المرجع مش باين'), null);
  assert.ok(validatePaymentProofDecision('reject', '  '));
  assert.ok(validatePaymentProofDecision('needs_clearer', ''));
  assert.ok(validatePaymentProofDecision('confirm', 'ok'));
  assert.ok(validatePaymentProofDecision('reject', 'x'.repeat(301)));
  assert.equal(validatePaymentProofDecision('reject', 'x'.repeat(300)), null);
});
