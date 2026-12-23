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
 */

export type PaymentMethod = 'cash' | 'vodafone_cash' | 'instapay';

export type PaymentStatus =
  | 'due_on_delivery'
  | 'awaiting_transfer'
  | 'transfer_reported'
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
}

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'كاش عند الاستلام',
  vodafone_cash: 'فودافون كاش',
  instapay: 'إنستاباي (InstaPay)',
};

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  due_on_delivery: 'الدفع عند الاستلام',
  awaiting_transfer: 'بانتظار التحويل',
  transfer_reported: 'العميل بلّغ بالتحويل — بانتظار تأكيد الصيدلية',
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
    p.status === 'awaiting_transfer' || p.status === 'transfer_reported' || p.status === 'receipt_confirmed'
      ? p.status
      : method === 'cash'
        ? 'due_on_delivery'
        : 'awaiting_transfer';
  const out: OrderPayment = { method, status };
  if (typeof p.reportedAt === 'number') out.reportedAt = p.reportedAt;
  if (typeof p.referenceLast === 'string' && p.referenceLast) out.referenceLast = p.referenceLast;
  if (typeof p.confirmedAt === 'number') out.confirmedAt = p.confirmedAt;
  if (p.confirmedByRole === 'pharmacy' || p.confirmedByRole === 'courier') {
    out.confirmedByRole = p.confirmedByRole;
  }
  if (typeof p.amountConfirmed === 'number') out.amountConfirmed = p.amountConfirmed;
  return out;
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
