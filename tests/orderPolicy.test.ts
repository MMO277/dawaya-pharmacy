import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildFailedDeliveryPayload, canAssignCourier, canReportFailedDelivery,
  proposedFeeResponsibility, readOrderPolicyFields, validateCourierAssignment,
  validateFailedDeliveryInput,
} from '../src/orderPolicy.ts';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('failed delivery: structured reason required, note for other, attempts are evidence', () => {
  assert.match(validateFailedDeliveryInput({ reasonCode: 'bogus', contactAttempts: 2 })!, /سبب فشل التوصيل/);
  assert.match(validateFailedDeliveryInput({ reasonCode: 'other', contactAttempts: 1 })!, /سبب تاني/);
  assert.equal(validateFailedDeliveryInput({ reasonCode: 'other', note: 'حادث في الطريق', contactAttempts: 0 }), null);
  // "Customer did not answer" with zero contact attempts is not evidence.
  assert.match(
    validateFailedDeliveryInput({ reasonCode: 'customer_unreachable', contactAttempts: 0 })!,
    /محاولة تواصل/);
  assert.match(
    validateFailedDeliveryInput({ reasonCode: 'customer_absent', contactAttempts: 0 })!,
    /محاولة تواصل/);
  assert.equal(
    validateFailedDeliveryInput({ reasonCode: 'customer_unreachable', contactAttempts: 3 }), null);
  assert.match(validateFailedDeliveryInput({ reasonCode: 'customer_refused', contactAttempts: 1.5 })!, /عدد محاولات/);
  assert.match(validateFailedDeliveryInput({ reasonCode: 'customer_refused', contactAttempts: 99 })!, /عدد محاولات/);
});

test('fee responsibility is only a proposal by reason code', () => {
  assert.equal(proposedFeeResponsibility('customer_refused'), 'customer');
  assert.equal(proposedFeeResponsibility('wrong_address'), 'customer');
  assert.equal(proposedFeeResponsibility('pharmacy_error'), 'pharmacy');
  assert.equal(proposedFeeResponsibility('courier_error'), 'pharmacy');
  assert.equal(proposedFeeResponsibility('address_inaccessible'), 'review');
  assert.equal(proposedFeeResponsibility('other'), 'review');
  assert.deepEqual(
    buildFailedDeliveryPayload({ reasonCode: 'customer_absent', note: '  رن الجرس مرتين  ', contactAttempts: 2 }),
    { reasonCode: 'customer_absent', note: 'رن الجرس مرتين', contactAttempts: 2, feeResponsibility: 'customer' });
});

test('stage guards fail closed on unknown/closed statuses', () => {
  assert.equal(canReportFailedDelivery('picked_up'), true);
  assert.equal(canReportFailedDelivery('delivery'), true);
  for (const s of ['pending', 'ready', 'delivered', 'cancelled', 'failed_delivery', '', 'bogus']) {
    assert.equal(canReportFailedDelivery(s), false, s);
  }
  assert.equal(canAssignCourier('ready'), true);
  assert.equal(canAssignCourier('picked_up'), true);
  for (const s of ['pending', 'awaiting_customer', 'delivered', 'returned', '', 'bogus']) {
    assert.equal(canAssignCourier(s), false, s);
  }
  assert.equal(validateCourierAssignment({ courierId: ' courier-1 ' }), null);
  assert.match(validateCourierAssignment({ courierId: '' })!, /المندوب/);
  assert.match(validateCourierAssignment({ courierId: 'a/b' })!, /مش صالح/);
});

test('reads contacts / cancelledBy / not-received / courier from server fields', () => {
  const f = readOrderPolicyFields({
    status: 'failed_delivery',
    savedPhone: '01012345678',
    contact: { altPhone: '01112345678', phoneVerified: true },
    deliveryAddress: { text: 'شارع الجمهورية 5', area: 'المنصورة', version: 2, updatedAt: 123 },
    cancelledBy: { by: 'Patient', reason: 'غيّرت رأيي', at: 99, stage: 'ready' },
    notReceived: {
      reasonCode: 'customer_unreachable', note: 'ثلاث مكالمات', at: 456,
      reportedBy: 'pharmacy', contactAttempts: 3, feeResponsibility: 'customer', feeAmount: 25,
    },
    courier: { uid: 'courier-1', name: 'محمود', phone: '01212345678', assignedAt: 100 },
    customerStanding: { level: 'warned', prepaidRequired: true },
    deliveryAttempts: 1,
  });
  assert.equal(f.contacts.phone, '01012345678');
  assert.equal(f.contacts.altPhone, '01112345678');
  assert.equal(f.contacts.address, 'شارع الجمهورية 5');
  assert.equal(f.contacts.area, 'المنصورة');
  assert.equal(f.contacts.addressVersion, 2);
  assert.equal(f.contacts.phoneVerified, true);
  assert.deepEqual(f.cancelledBy, { by: 'patient', reason: 'غيّرت رأيي', at: 99, stage: 'ready' });
  assert.equal(f.notReceived.reported, true);
  assert.equal(f.notReceived.reasonCode, 'customer_unreachable');
  assert.equal(f.notReceived.contactAttempts, 3);
  assert.equal(f.notReceived.feeAmount, 25);
  assert.equal(f.courier.id, 'courier-1');
  assert.equal(f.customerStanding, 'warned');
  assert.equal(f.prepaidRequired, true);
  assert.equal(f.deliveryAttempts, 1);
});

test('alias spellings read too; absent data never invents verification or fault', () => {
  const f = readOrderPolicyFields({
    status: 'cancelled', customerPhone: '01099999999', address: 'عنوان قديم',
    cancelledBy: 'pharmacy', cancelReason: 'الدواء خلص',
    deliveryFailure: { code: 'not_a_code' },
  });
  assert.equal(f.contacts.phone, '01099999999');
  assert.equal(f.contacts.address, 'عنوان قديم');
  assert.equal(f.cancelledBy.by, 'pharmacy');
  assert.equal(f.cancelledBy.reason, 'الدواء خلص');
  assert.equal(f.notReceived.reasonCode, '');
  const empty = readOrderPolicyFields({});
  assert.equal(empty.contacts.phoneVerified, false);
  assert.equal(empty.notReceived.reported, false);
  assert.equal(empty.customerStanding, '');
  assert.equal(empty.prepaidRequired, false);
  assert.equal(readOrderPolicyFields(null).courier.id, '');
});

test('reject reroute keeps staffRole (regression: dropped role always failed cancel)', () => {
  const actions = read('src/orderActions.ts');
  assert.ok(actions.includes(
    "return runOrderAction(orderId, 'cancel', expectedPharmacyId, { reason, staffRole: opts.staffRole });"));
  // Unknown/missing status never defaults to an actionable pending.
  assert.ok(!actions.includes("order.status || 'pending'"));
  assert.ok(!read('src/orderTransaction.ts').includes("order.status || 'pending'"));
  assert.ok(!read('src/App.tsx').includes("d.status || 'pending'"));
});
