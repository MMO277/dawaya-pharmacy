/*
 * Manual pharmacy payment methods (no gateway, no charge by Dawaya):
 * cash on delivery, Vodafone Cash transfer, InstaPay transfer.
 *
 * Privacy split, enforced in firestore.rules + the trusted endpoints:
 *  - commercePharmacies/{id}.paymentMethods holds ONLY on/off flags
 *    (signed-in readable, no account identifiers ever).
 *  - commercePharmacyPaymentPrivate/{id} holds the account identifiers
 *    (strict pharmacy members only; never public, never admin-alone,
 *    never a courier, never a patient).
 *  - A patient sees an identifier only through the trusted
 *    payment-instructions endpoint, for their own accepted order, and
 *    the server snapshots it per order so a later settings change can
 *    never re-point a payment already in flight.
 *  - The order document carries only { method, status, stamps } — the
 *    identifier itself never rides on the order.
 *  - A transfer patient must upload a proof screenshot with «حوّلت»;
 *    it lives only in commerceOrderPaymentProofs/{orderId} (contract
 *    at the bottom of this file), never on the order, and the order
 *    must not dispatch before the pharmacy confirms receipt from it.
 */

export type PaymentMethod = 'cash' | 'vodafone_cash' | 'instapay';

export type PaymentStatus =
  | 'due_on_delivery'
  | 'awaiting_transfer'
  | 'transfer_reported'
  | 'proof_rejected'
  | 'proof_needs_clearer'
  | 'receipt_confirmed';

export interface PharmacyPaymentMethods {
  cash: boolean;
  vodafone_cash: boolean;
  instapay: boolean;
}

export interface OrderPayment {
  method: PaymentMethod;
  status: PaymentStatus;
  /** Patient reported the transfer (server stamp). */
  reportedAt?: number;
  /** Last digits of the transfer reference the patient chose to share. */
  referenceLast?: string;
  /** Pharmacy/courier confirmed receipt (server stamp). */
  confirmedAt?: number;
  confirmedByRole?: 'pharmacy' | 'courier';
  /** Order total at confirmation time (server snapshot). */
  amountConfirmed?: number;
  /*
   * Payment-proof metadata mirrored on the order by the server. The
   * screenshot itself NEVER rides on the order: it lives only in
   * commerceOrderPaymentProofs/{orderId} (see PaymentProof below),
   * readable by the patient and the assigned pharmacy owner/manager.
   */
  proofStatus?: PaymentProofStatus;
  proofSubmittedAt?: number;
  /** Reason the pharmacy sent the patient on reject / needs-clearer. */
  proofDecisionReason?: string;
  proofDecidedAt?: number;
}

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'كاش عند الاستلام',
  vodafone_cash: 'فودافون كاش',
  instapay: 'إنستاباي (InstaPay)',
};

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  due_on_delivery: 'الدفع عند الاستلام',
  awaiting_transfer: 'بانتظار التحويل',
  transfer_reported: 'العميل رفع صورة إثبات التحويل — بانتظار مراجعة الصيدلية',
  proof_rejected: 'إثبات التحويل اترفض — مستني العميل يرفع صورة جديدة',
  proof_needs_clearer: 'طلبنا صورة أوضح — مستني العميل يرفعها',
  receipt_confirmed: 'تم تأكيد استلام المبلغ',
};

/** Legacy pharmacies (no paymentMethods yet) keep today's behaviour: cash only. */
export function normalizePaymentMethods(raw: unknown): PharmacyPaymentMethods {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  return {
    cash: r.cash !== false,
    vodafone_cash: r.vodafone_cash === true,
    instapay: r.instapay === true,
  };
}

/**
 * Methods a patient may actually pick for this pharmacy. The platform
 * cash switch stays a master kill-switch for cash only; a pharmacy that
 * enabled a transfer method keeps it even if platform cash is off.
 */
export function enabledPaymentMethods(
  raw: unknown,
  platformCashEnabled: boolean,
): PaymentMethod[] {
  const m = normalizePaymentMethods(raw);
  const out: PaymentMethod[] = [];
  if (m.cash && platformCashEnabled) out.push('cash');
  if (m.vodafone_cash) out.push('vodafone_cash');
  if (m.instapay) out.push('instapay');
  return out;
}

export function initialOrderPayment(method: PaymentMethod): OrderPayment {
  return {
    method,
    status: method === 'cash' ? 'due_on_delivery' : 'awaiting_transfer',
  };
}

/** Orders created before payment methods existed are cash-on-delivery. */
export function orderPaymentOf(order: { payment?: unknown } | null | undefined): OrderPayment {
  const p = order?.payment && typeof order.payment === 'object' && !Array.isArray(order.payment)
    ? (order.payment as Record<string, unknown>)
    : {};
  const method: PaymentMethod =
    p.method === 'vodafone_cash' || p.method === 'instapay' ? p.method : 'cash';
  const status: PaymentStatus =
    p.status === 'awaiting_transfer' || p.status === 'transfer_reported'
      || p.status === 'proof_rejected' || p.status === 'proof_needs_clearer'
      || p.status === 'receipt_confirmed'
      ? p.status
      : method === 'cash'
        ? 'due_on_delivery'
        : 'awaiting_transfer';
  const out: OrderPayment = { method, status };
  if (typeof p.reportedAt === 'number' && Number.isFinite(p.reportedAt)) out.reportedAt = p.reportedAt;
  if (typeof p.referenceLast === 'string' && p.referenceLast) out.referenceLast = referenceTail(p.referenceLast);
  if (typeof p.confirmedAt === 'number' && Number.isFinite(p.confirmedAt)) out.confirmedAt = p.confirmedAt;
  if (p.confirmedByRole === 'pharmacy' || p.confirmedByRole === 'courier') {
    out.confirmedByRole = p.confirmedByRole;
  }
  if (typeof p.amountConfirmed === 'number' && Number.isFinite(p.amountConfirmed)) {
    out.amountConfirmed = p.amountConfirmed;
  }
  // Proof metadata only — an imageDataUrl or identifier smuggled onto the
  // order payment is dropped here, never rendered or persisted.
  if (p.proofStatus === 'submitted' || p.proofStatus === 'rejected'
    || p.proofStatus === 'needs_clearer' || p.proofStatus === 'confirmed') {
    out.proofStatus = p.proofStatus;
  }
  if (typeof p.proofSubmittedAt === 'number' && Number.isFinite(p.proofSubmittedAt)) {
    out.proofSubmittedAt = p.proofSubmittedAt;
  }
  if (typeof p.proofDecisionReason === 'string' && p.proofDecisionReason.trim()) {
    out.proofDecisionReason = p.proofDecisionReason.trim().slice(0, PAYMENT_PROOF_REASON_MAX);
  }
  if (typeof p.proofDecidedAt === 'number' && Number.isFinite(p.proofDecidedAt)) {
    out.proofDecidedAt = p.proofDecidedAt;
  }
  return out;
}

export function isTransferMethod(method: PaymentMethod): boolean {
  return method === 'vodafone_cash' || method === 'instapay';
}

/**
 * A transfer order must not dispatch before the pharmacy confirmed
 * receipt from the patient's proof screenshot. Cash is unaffected
 * (collected at the door). The server + rules enforce the same gate;
 * this drives the disabled «طلع للتوصيل» button and its explanation.
 */
export function isTransferDispatchBlocked(payment: OrderPayment): boolean {
  return isTransferMethod(payment.method) && payment.status !== 'receipt_confirmed';
}

/** A proof screenshot is waiting for owner/manager review right now. */
export function isPaymentProofReviewable(payment: OrderPayment): boolean {
  return isTransferMethod(payment.method) && payment.status === 'transfer_reported';
}

/** "+20 101 234 5678" / "00201012345678" -> "01012345678"; '' when unusable. */
export function normalizeEgyptianMobile(raw: unknown): string {
  let s = String(raw ?? '').replace(/[\s\-()]/g, '');
  if (s.startsWith('+20')) s = '0' + s.slice(3);
  else if (s.startsWith('0020')) s = '0' + s.slice(4);
  else if (/^20\d{10}$/.test(s)) s = '0' + s.slice(2);
  return /^01[0125]\d{8}$/.test(s) ? s : '';
}

export function isValidVodafoneCashNumber(raw: unknown): boolean {
  return normalizeEgyptianMobile(raw) !== '';
}

/**
 * InstaPay identifier: an IPA (name@instapay), a username, or the mobile
 * number registered on InstaPay. Bounded charset, no spaces/URLs.
 */
export function normalizeInstapayId(raw: unknown): string {
  const s = String(raw ?? '').trim();
  const mobile = normalizeEgyptianMobile(s);
  if (mobile) return mobile;
  return /^[A-Za-z0-9][A-Za-z0-9._@+\-]{2,63}$/.test(s) ? s : '';
}

export function isValidInstapayId(raw: unknown): boolean {
  return normalizeInstapayId(raw) !== '';
}

/** Only the tail of a transfer reference is ever stored/shown. */
export function referenceTail(raw: unknown): string {
  const s = String(raw ?? '').replace(/[^A-Za-z0-9]/g, '');
  return s.slice(-6);
}

/*
 * Payment-proof screenshot (Vodafone Cash / InstaPay).
 *
 * Shared contract with main Dawaya: the patient must upload a transfer
 * screenshot with «حوّلت»; the server writes
 * commerceOrderPaymentProofs/{orderId} (client list/write denied;
 * get only for the own patient or the assigned pharmacy owner/manager).
 * The assigned pharmacy confirms receipt, rejects with a reason, or
 * asks for a clearer image; the patient is notified and can re-upload.
 * The order must not dispatch before receipt confirmation. The image
 * is private: on reject / needs-clearer the server deletes it at once,
 * and after confirmation it is deleted 24h after settlement
 * (expiresAt = confirmedAt + 24h, retention sweep server-side).
 *
 * This app fetches the proof document by order id only, only for a
 * transfer order in transfer_reported, and only when the staff role
 * holds confirmPaymentReceipt (owner/manager). The image is kept in
 * component state only — never localStorage, never the offline
 * snapshot — and cleared on decision, logout, pharmacy/role switch
 * and when the order leaves transfer_reported.
 */
export type PaymentProofStatus = 'submitted' | 'rejected' | 'needs_clearer' | 'confirmed';
export type PaymentProofDecision = 'reject' | 'needs_clearer';

export interface PaymentProof {
  orderId: string;
  pharmacyId: string;
  method: 'vodafone_cash' | 'instapay';
  amountDue: number;
  referenceLast?: string;
  /**
   * JPEG data URL, present only while status is 'submitted'. The
   * normalizer strips it for every other status (privacy
   * minimization: after a decision this app has no reason to hold
   * the patient's screenshot in memory).
   */
  imageDataUrl: string;
  status: PaymentProofStatus;
  submittedAt: number;
  updatedAt?: number;
  decisionReason?: string;
  decidedAt?: number;
  confirmedAt?: number;
  expiresAt?: number;
}

/** Server cap for the stored JPEG data URL. */
export const PAYMENT_PROOF_IMAGE_MAX_CHARS = 350_000;
export const PAYMENT_PROOF_REASON_MAX = 300;

const PROOF_IMAGE_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;
const PROOF_STATUSES: readonly string[] = ['submitted', 'rejected', 'needs_clearer', 'confirmed'];

function finitePositive(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
}

/**
 * Validate a raw commerceOrderPaymentProofs document. Fails closed
 * (null) on anything off-contract: unknown method/status, a non-JPEG
 * or oversized image, a submitted proof without its screenshot, or an
 * order id that does not match the order being reviewed. patientUid
 * is deliberately not retained — this app never displays it.
 */
export function normalizePaymentProof(
  raw: unknown,
  expectedOrderId?: string,
): PaymentProof | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const orderId = typeof r.orderId === 'string' ? r.orderId.trim() : '';
  const pharmacyId = typeof r.pharmacyId === 'string' ? r.pharmacyId.trim() : '';
  if (!orderId || !pharmacyId) return null;
  if (expectedOrderId && orderId !== expectedOrderId) return null;
  if (r.method !== 'vodafone_cash' && r.method !== 'instapay') return null;
  if (typeof r.status !== 'string' || !PROOF_STATUSES.includes(r.status)) return null;
  const status = r.status as PaymentProofStatus;
  const amountDue = typeof r.amountDue === 'number' && Number.isFinite(r.amountDue) && r.amountDue >= 0
    ? r.amountDue
    : undefined;
  const submittedAt = finitePositive(r.submittedAt);
  if (amountDue === undefined || submittedAt === undefined) return null;

  let imageDataUrl = '';
  if (r.imageDataUrl !== undefined && r.imageDataUrl !== null && r.imageDataUrl !== '') {
    if (typeof r.imageDataUrl !== 'string'
      || r.imageDataUrl.length > PAYMENT_PROOF_IMAGE_MAX_CHARS
      || !PROOF_IMAGE_RE.test(r.imageDataUrl)) {
      return null;
    }
    // Only a proof still awaiting review keeps its image in this app.
    if (status === 'submitted') imageDataUrl = r.imageDataUrl;
  }
  if (status === 'submitted' && !imageDataUrl) return null;

  const out: PaymentProof = {
    orderId, pharmacyId, method: r.method, amountDue,
    imageDataUrl, status, submittedAt,
  };
  const referenceLast = referenceTail(r.referenceLast);
  if (referenceLast) out.referenceLast = referenceLast;
  const updatedAt = finitePositive(r.updatedAt);
  if (updatedAt) out.updatedAt = updatedAt;
  if (typeof r.decisionReason === 'string' && r.decisionReason.trim()) {
    out.decisionReason = r.decisionReason.trim().slice(0, PAYMENT_PROOF_REASON_MAX);
  }
  const decidedAt = finitePositive(r.decidedAt);
  if (decidedAt) out.decidedAt = decidedAt;
  const confirmedAt = finitePositive(r.confirmedAt);
  if (confirmedAt) out.confirmedAt = confirmedAt;
  const expiresAt = finitePositive(r.expiresAt);
  if (expiresAt) out.expiresAt = expiresAt;
  return out;
}

/**
 * Validate a reject / needs-clearer decision before any network call.
 * Returns an Arabic error message, or null when it may be sent. The
 * reason is mandatory: it is what the patient reads before re-uploading.
 */
export function validatePaymentProofDecision(
  decision: unknown,
  reason: unknown,
): string | null {
  if (decision !== 'reject' && decision !== 'needs_clearer') {
    return 'قرار إثبات التحويل ده مش معروف، ومفيش حاجة اتغيرت.';
  }
  const r = String(reason ?? '').trim();
  if (!r) {
    return decision === 'reject'
      ? 'لازم تكتب سبب رفض الإثبات قبل ما تبعته، عشان العميل يعرف يصلّح إيه.'
      : 'لازم تكتب للعميل إيه اللي مش واضح في الصورة قبل ما تطلب صورة أوضح.';
  }
  if (r.length > PAYMENT_PROOF_REASON_MAX) {
    return `السبب طويل أوي — خليه في حدود ${PAYMENT_PROOF_REASON_MAX} حرف، ومفيش حاجة اتبعتت.`;
  }
  return null;
}
