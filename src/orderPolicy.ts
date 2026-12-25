/*
 * Fake-order policy support (data layer only — no UI in this module).
 *
 * The policy itself (cancellation by stage, address edits, warnings /
 * restrictions / prepayment / bans after review, phone confirmation,
 * order limits, Rx confirmation, delivery-fee liability) is enforced by
 * main Dawaya's trusted endpoints and Firestore rules. This app must
 * never decide a sanction locally: it only (a) reads the structured
 * fields the server stamps on commerceOrders, tolerating the alias
 * spellings already present in shared documents, and (b) validates and
 * shapes the structured reports it sends back (failed delivery with a
 * reason code, courier assignment). Unknown/absent data reads as
 * empty/false — never as "verified", "warned" or "customer at fault".
 */

export type DeliveryFailureReasonCode =
  | 'customer_unreachable'
  | 'customer_absent'
  | 'customer_refused'
  | 'wrong_address'
  | 'address_inaccessible'
  | 'pharmacy_error'
  | 'courier_error'
  | 'other';

export const DELIVERY_FAILURE_REASONS: Record<DeliveryFailureReasonCode, string> = {
  customer_unreachable: 'العميل ما ردش على المكالمات',
  customer_absent: 'العميل مش موجود في العنوان',
  customer_refused: 'العميل رفض الاستلام',
  wrong_address: 'العنوان غلط أو ناقص',
  address_inaccessible: 'العنوان صعب الوصول ليه',
  pharmacy_error: 'غلط من الصيدلية',
  courier_error: 'غلط من المندوب',
  other: 'سبب تاني',
};

export function isDeliveryFailureReasonCode(v: unknown): v is DeliveryFailureReasonCode {
  return typeof v === 'string' && v in DELIVERY_FAILURE_REASONS;
}

/** Who the delivery fee is proposed to fall on. This is a proposal for
 *  server review, not a charge: the trusted endpoint decides, and a
 *  customer-fault code alone never proves a fake order. */
export type DeliveryFeeResponsibility = 'customer' | 'pharmacy' | 'review';

export function proposedFeeResponsibility(
  code: DeliveryFailureReasonCode,
): DeliveryFeeResponsibility {
  switch (code) {
    case 'customer_unreachable':
    case 'customer_absent':
    case 'customer_refused':
    case 'wrong_address':
      return 'customer';
    case 'pharmacy_error':
    case 'courier_error':
      return 'pharmacy';
    default:
      return 'review';
  }
}

export interface FailedDeliveryInput {
  reasonCode: DeliveryFailureReasonCode;
  note?: string;
  /** How many times the courier/pharmacy actually tried to reach the
   *  customer. Required evidence for customer_unreachable/absent. */
  contactAttempts: number;
}

export const FAILED_DELIVERY_NOTE_MAX = 500;
export const CONTACT_ATTEMPTS_MAX = 20;

/** Arabic error message, or null when the report may be sent. */
export function validateFailedDeliveryInput(input: {
  reasonCode?: unknown;
  note?: unknown;
  contactAttempts?: unknown;
}): string | null {
  if (!isDeliveryFailureReasonCode(input.reasonCode)) {
    return 'اختار سبب فشل التوصيل من القائمة قبل ما تبعت.';
  }
  const note = String(input.note || '').trim();
  if (input.reasonCode === 'other' && !note) {
    return 'اكتب سبب فشل التوصيل لما تختار «سبب تاني».';
  }
  if (note.length > FAILED_DELIVERY_NOTE_MAX) {
    return `ملحوظة فشل التوصيل طويلة — أقصى حد ${FAILED_DELIVERY_NOTE_MAX} حرف.`;
  }
  const attempts = Number(input.contactAttempts);
  if (!Number.isInteger(attempts) || attempts < 0 || attempts > CONTACT_ATTEMPTS_MAX) {
    return 'اكتب عدد محاولات التواصل الفعلية مع العميل (رقم صحيح).';
  }
  if (
    (input.reasonCode === 'customer_unreachable' || input.reasonCode === 'customer_absent') &&
    attempts < 1
  ) {
    return 'ما ينفعش تسجل إن العميل ما ردش أو مش موجود من غير محاولة تواصل واحدة على الأقل.';
  }
  return null;
}

/** Exactly the fields the trusted endpoint accepts — nothing smuggled. */
export function buildFailedDeliveryPayload(input: FailedDeliveryInput): {
  reasonCode: DeliveryFailureReasonCode;
  note: string;
  contactAttempts: number;
  feeResponsibility: DeliveryFeeResponsibility;
} {
  return {
    reasonCode: input.reasonCode,
    note: String(input.note || '').trim(),
    contactAttempts: Math.trunc(Number(input.contactAttempts) || 0),
    feeResponsibility: proposedFeeResponsibility(input.reasonCode),
  };
}

/** Failed delivery is only reportable once the order is out for
 *  delivery. Remote statuses; unknown statuses fail closed. */
export function canReportFailedDelivery(remoteStatus: string): boolean {
  return ['picked_up', 'delivery'].includes(String(remoteStatus || '').trim());
}

/** A courier may be assigned once the pharmacy accepted and before the
 *  order closes. Unknown/closed statuses fail closed. */
export function canAssignCourier(remoteStatus: string): boolean {
  return ['accepted', 'ready', 'partial_ready', 'preparing', 'picked_up', 'delivery']
    .includes(String(remoteStatus || '').trim());
}

export function validateCourierAssignment(input: { courierId?: unknown }): string | null {
  const id = String(input.courierId || '').trim();
  if (!id) return 'اختار المندوب الأول.';
  if (id.length > 128 || /[\s/]/.test(id)) return 'كود المندوب مش صالح.';
  return null;
}

/* ------------------------------------------------------------------ */
/* Reading the server-stamped policy fields off a commerceOrders doc  */
/* ------------------------------------------------------------------ */

export interface OrderContacts {
  phone: string;
  altPhone: string;
  address: string;
  area: string;
  notes: string;
  /** Address version / last edit stamp, when the server records it. */
  addressVersion: number | null;
  addressUpdatedAt: number | null;
  phoneVerified: boolean;
}

export interface OrderCancelledBy {
  /** 'patient' | 'pharmacy' | 'admin' | 'system' | '' when unrecorded. */
  by: string;
  reason: string;
  at: number | null;
  /** Remote status the order was in when cancelled, when recorded. */
  stage: string;
}

export interface OrderNotReceived {
  reported: boolean;
  reasonCode: DeliveryFailureReasonCode | '';
  reasonLabel: string;
  note: string;
  at: number | null;
  reportedBy: string;
  contactAttempts: number | null;
  feeResponsibility: string;
  feeAmount: number | null;
}

export interface OrderCourier {
  id: string;
  name: string;
  phone: string;
  assignedAt: number | null;
}

export interface OrderPolicyFields {
  contacts: OrderContacts;
  cancelledBy: OrderCancelledBy;
  notReceived: OrderNotReceived;
  courier: OrderCourier;
  /** Server-side customer standing, read-only here: never computed or
   *  escalated by this app. '' / false when the server has not said. */
  customerStanding: string;
  prepaidRequired: boolean;
  deliveryAttempts: number | null;
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const firstStr = (...vs: unknown[]): string => {
  for (const v of vs) {
    const s = str(v);
    if (s) return s;
  }
  return '';
};
const numOrNull = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const obj = (v: unknown): Record<string, any> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {};

export function readOrderPolicyFields(d: Record<string, any> | null | undefined): OrderPolicyFields {
  const doc = obj(d);
  const contact = obj(doc.contact ?? doc.contacts ?? doc.deliveryContact);
  const addressObj = obj(doc.deliveryAddress ?? doc.address);
  const cancelled = obj(doc.cancelledBy ?? doc.canceledBy ?? doc.cancellation);
  const notReceivedRaw = doc.notReceived ?? doc.deliveryFailure ?? doc.failedDelivery;
  const notReceived = obj(notReceivedRaw);
  const courier = obj(doc.courier ?? doc.assignedCourier);
  const standing = obj(doc.customerStanding ?? doc.fakeOrderPolicy);

  const reasonCodeRaw = firstStr(
    notReceived.reasonCode, notReceived.code, doc.notReceivedReasonCode,
    doc.deliveryFailureReasonCode,
  );
  const reasonCode = isDeliveryFailureReasonCode(reasonCodeRaw) ? reasonCodeRaw : '';

  return {
    contacts: {
      phone: firstStr(contact.phone, doc.savedPhone, doc.customerPhone, doc.phone, doc.contactPhone),
      altPhone: firstStr(contact.altPhone, contact.alternatePhone, doc.altPhone, doc.alternatePhone),
      address: firstStr(
        contact.address, addressObj.text, addressObj.detailedAddressAr, addressObj.address,
        doc.savedAddress, doc.deliveryAddressText,
        typeof doc.address === 'string' ? doc.address : '',
      ),
      area: firstStr(contact.area, addressObj.area, addressObj.district, doc.area, doc.district),
      notes: firstStr(contact.notes, addressObj.notes, doc.deliveryNotes, doc.addressNotes),
      addressVersion: numOrNull(addressObj.version ?? doc.addressVersion),
      addressUpdatedAt: numOrNull(addressObj.updatedAt ?? doc.addressUpdatedAt),
      phoneVerified:
        contact.phoneVerified === true || doc.phoneVerified === true ||
        doc.customerPhoneVerified === true,
    },
    cancelledBy: {
      by: firstStr(
        typeof doc.cancelledBy === 'string' ? doc.cancelledBy : '',
        cancelled.by, cancelled.actor, cancelled.role, doc.cancelledByRole,
      ).toLowerCase(),
      reason: firstStr(cancelled.reason, doc.cancelReason, doc.cancellationReason),
      at: numOrNull(cancelled.at ?? doc.cancelledAt),
      stage: firstStr(cancelled.stage, cancelled.fromStatus, doc.cancelledFromStatus),
    },
    notReceived: {
      reported:
        notReceivedRaw === true || Object.keys(notReceived).length > 0 ||
        ['failed_delivery', 'delivery_failed', 'not_received', 'customer_not_received']
          .includes(String(doc.status || '')),
      reasonCode,
      reasonLabel: reasonCode ? DELIVERY_FAILURE_REASONS[reasonCode] : '',
      note: firstStr(notReceived.note, doc.notReceivedNote),
      at: numOrNull(notReceived.at ?? notReceived.reportedAt ?? doc.notReceivedAt),
      reportedBy: firstStr(notReceived.reportedBy, notReceived.by),
      contactAttempts: numOrNull(notReceived.contactAttempts),
      feeResponsibility: firstStr(notReceived.feeResponsibility, doc.deliveryFeeResponsibility),
      feeAmount: numOrNull(notReceived.feeAmount ?? doc.deliveryFeeLiability),
    },
    courier: {
      id: firstStr(courier.id, courier.uid, doc.courierId, doc.courierUid, doc.assignedCourierId),
      name: firstStr(courier.name, doc.courierName),
      phone: firstStr(courier.phone, doc.courierPhone),
      assignedAt: numOrNull(courier.assignedAt ?? doc.courierAssignedAt),
    },
    customerStanding: firstStr(
      typeof doc.customerStanding === 'string' ? doc.customerStanding : '',
      standing.level, standing.status, doc.fakeOrderStanding,
    ).toLowerCase(),
    prepaidRequired:
      standing.prepaidRequired === true || doc.prepaidRequired === true ||
      doc.requiresPrepayment === true,
    deliveryAttempts: numOrNull(doc.deliveryAttempts ?? notReceived.attempts),
  };
}
