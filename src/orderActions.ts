import { auth, db, doc, getDoc, runTransaction } from './firebase';
import {
  acceptOrderViaTrustedWorker,
  assignCourierViaTrustedWorker,
  cancelOrderViaTrustedWorker,
  courierReturnViaTrustedWorker,
  deliveryProgressViaTrustedWorker,
  failedDeliveryViaTrustedWorker,
  returnOrderViaTrustedWorker,
  paymentConfirmViaTrustedWorker,
  paymentProofDecisionViaTrustedWorker,
  type TrustedDecision, type TrustedCustomDecision,
} from './trustedOrderAcceptClient';
import {
  isPaymentProofReviewable, isTransferDispatchBlocked, isTransferMethod,
  orderPaymentOf, validatePaymentProofDecision, type PaymentProofDecision,
} from './paymentMethods.ts';
import {
  buildPartialReturnSelection, canAdvanceDelivery,
  type DeliveryStage,
} from './deliverySync.ts';
import { planOrderAction, OrderActionError, type PharmacyAction } from './orderTransaction';
import { can, type Permission } from './permissions';
import {
  canAssignCourier, canReportFailedDelivery, validateCourierAssignment,
  validateFailedDeliveryInput, type FailedDeliveryInput,
} from './orderPolicy.ts';

/*
 * Pharmacy order-action runner.
 *
 * Stock-affecting actions NEVER write inventory directly from this app:
 *   - accept (full or partial with alternatives) -> trusted endpoint only
 *     (VITE_TRUSTED_ACCEPT_BASE_URL, default https://dawaya.online).
 *     The old silent direct-Firestore accept fallback is removed.
 *   - cancel of an awaiting_customer order, and return after deduction
 *     -> trusted endpoint only (it restores stock exactly once).
 *   - reject before acceptance -> direct status write with the reason,
 *     no stock change (nothing was deducted). If the cloud order turns
 *     out to be deducted / awaiting_customer, reject is rerouted to the
 *     trusted cancel endpoint instead of restoring stock locally.
 * Delivery stage actions (delivery=picked_up / arrived / delivered)
 * go through the trusted delivery-progress endpoint only — no direct
 * Firestore stage writes, so the customer, pharmacy and courier read
 * the same server-stamped deliveryStage/timeline. Until main Dawaya
 * serves that route they fail closed with nothing changed. Preparing
 * stays direct, as Firestore rules allow; it never touches inventory
 * (asserted below).
 *
 * Nothing is patched locally before the server/Firestore confirms:
 * callers update the UI from the Firestore listeners, and any failure
 * is thrown with an Arabic message.
 */
export type RunnerAction = PharmacyAction | 'cancel' | 'return' | 'arrived';

export interface RunnerResult {
  noop: boolean;
  remoteStatus: string;
  message: string;
}

export interface RunnerOptions {
  /** Canonical staff role; checked against permissions.ts before any
   *  write, so a UI bug cannot hand an employee a decision action. */
  staffRole?: string;
  /** Required for rejected / cancel / return. */
  reason?: string;
  /** Per-line decisions for accept; omitted = every line available. */
  decisions?: TrustedDecision[];
  /** Pricing/reject decisions for special (non-catalogue) lines. */
  customDecisions?: TrustedCustomDecision[];
}

async function requireIdToken(): Promise<string> {
  const user = auth?.currentUser;
  if (!user) {
    throw new OrderActionError('trusted-no-user', 'لازم تسجل دخولك الأول، ومفيش حاجة اتغيرت.');
  }
  try {
    return await user.getIdToken();
  } catch {
    throw new OrderActionError('trusted-token', 'تعذر تجهيز جلسة تسجيل الدخول، ومفيش حاجة اتغيرت. جرّب تاني.');
  }
}

async function readCloudOrder(orderId: string): Promise<Record<string, any>> {
  let order: Record<string, any> | null;
  try {
    const snap = await getDoc(doc(db, 'commerceOrders', orderId));
    order = snap.exists() ? { id: snap.id, ...snap.data() } : null;
  } catch (e: any) {
    throw new OrderActionError(String(e?.code || 'order-read'),
      'تعذر قراءة الطلب من السحابة، ومفيش حاجة اتغيرت. جرّب تاني.');
  }
  if (!order) throw new OrderActionError('order-not-found', 'الطلب ده مش موجود في السحابة، حدّث الصفحة وجرب تاني.');
  return order;
}

function assertOwnPharmacy(order: Record<string, any>, expectedPharmacyId: string): void {
  const pharmacyId = String(order.pharmacyId || '');
  if (!pharmacyId) throw new OrderActionError('order-no-pharmacy', 'الطلب ده مش مربوط بصيدلية، ما ينفعش يتنفذ عليه إجراء من هنا.');
  if (expectedPharmacyId && expectedPharmacyId !== pharmacyId) {
    throw new OrderActionError('other-pharmacy', 'الطلب ده بتاع صيدلية تانية، ما تقدرش تتصرف فيه.');
  }
}

function requireReason(reason: string | undefined, what: string): string {
  const r = String(reason || '').trim();
  if (!r) throw new OrderActionError('reason-required', `لازم تكتب سبب ${what} قبل ما تكمل.`);
  return r;
}

const ACTION_PERMISSION: Record<string, Permission> = {
  accepted: 'decideOrders',
  rejected: 'decideOrders',
  cancel: 'decideOrders',
  return: 'decideOrders',
  preparing: 'progressOrders',
  delivery: 'progressOrders',
  arrived: 'progressOrders',
  delivered: 'progressOrders',
};

/** UI progress action -> trusted delivery-progress stage. */
const DELIVERY_STAGE_OF: Partial<Record<RunnerAction, DeliveryStage>> = {
  delivery: 'picked_up',
  arrived: 'arrived',
  delivered: 'delivered',
};

export async function runOrderAction(
  orderId: string,
  action: RunnerAction,
  expectedPharmacyId: string,
  opts: RunnerOptions = {},
): Promise<RunnerResult> {
  const needed = ACTION_PERMISSION[action];
  if (needed && !can(opts.staffRole || '', needed)) {
    throw new OrderActionError('forbidden-role',
      'دورك الحالي ما يسمحش بالإجراء ده، ومفيش حاجة اتغيرت.');
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new OrderActionError('offline',
      'مفيش اتصال دلوقتي، فالإجراء ما اتنفذش ومفيش حاجة اتغيرت. جرّب لما النت يرجع.');
  }
  if (action === 'accepted') {
    const order = await readCloudOrder(orderId);
    assertOwnPharmacy(order, expectedPharmacyId);
    const status = String(order.status || '').trim();
    if (status === 'awaiting_customer') {
      throw new OrderActionError('awaiting-customer', 'الطلب مستني موافقة العميل على البديل، ما ينفعش يتقبل قبل رده.');
    }
    if (!['pending', 'seen'].includes(status)) {
      throw new OrderActionError('invalid-transition', 'الطلب ده مش في حالة تسمح بالقبول دلوقتي، حدّث الصفحة وراجع حالته.');
    }
    const items: any[] = Array.isArray(order.items) ? order.items : [];
    const customItems: any[] = Array.isArray(order.customItems) ? order.customItems : [];
    if (!items.length && !customItems.length) throw new OrderActionError('empty-order', 'الطلب ده مفيهوش أصناف، ما ينفعش يتقبل.');
    if (customItems.length && (opts.customDecisions?.length || 0) !== customItems.length)
      throw new OrderActionError('custom-pricing-required', 'فيه بنود خاصة لسه من غير تسعير أو اعتذار، سعّر كل بند خاص الأول.');
    // Decisions come from the per-line UI; without them this is a plain
    // full acceptance, and a line already marked unavailable still blocks.
    let decisions = opts.decisions;
    if (!decisions) {
      const unavailable = items.find((it) => it?.availability === 'unavailable');
      if (unavailable) {
        throw new OrderActionError('unavailable-line',
          `«${String(unavailable.medName || unavailable.medId || 'دواء')}» متعلم إنه غير متوفر، ما ينفعش تقبل الطلب كامل. اقترح بديل أو ارفض الطلب بسبب.`);
      }
      decisions = items.map((it) => ({ medId: String(it?.medId || ''), availability: 'available' as const }));
    }
    const idToken = await requireIdToken();
    const result = await acceptOrderViaTrustedWorker({
      orderId, idToken, decisions, customDecisions: opts.customDecisions,
    });
    if (!result.ok || !result.status) {
      throw new OrderActionError(
        result.error || 'trusted-accept-failed',
        result.ok
          ? 'خدمة قبول الطلبات ردت من غير حالة واضحة، فمش هنأكد القبول من هنا. حدّث الصفحة وراجع حالة الطلب قبل أي محاولة تانية.'
          : result.message,
      );
    }
    // The server committed order + inventory atomically (or parked the
    // order in awaiting_customer without deducting the alternative);
    // Firestore listeners bring the confirmed state back.
    return { noop: Boolean(result.already), remoteStatus: result.status, message: result.message };
  }

  if (action === 'cancel' || action === 'return') {
    const reason = requireReason(opts.reason, action === 'cancel' ? 'الإلغاء' : 'المرتجع');
    const idToken = await requireIdToken();
    const result = action === 'cancel'
      ? await cancelOrderViaTrustedWorker({ orderId, idToken, reason })
      : await returnOrderViaTrustedWorker({ orderId, idToken, reason });
    if (!result.ok) throw new OrderActionError(result.error || `trusted-${action}-failed`, result.message);
    return {
      noop: Boolean(result.already),
      remoteStatus: result.status || (action === 'cancel' ? 'cancelled' : 'returned'),
      message: result.message,
    };
  }

  if (action === 'rejected') {
    const reason = requireReason(opts.reason, 'الرفض');
    // Decide from the cloud order, inside a transaction so a status race
    // cannot turn a pre-acceptance reject into a post-deduction one.
    // This transaction writes ONLY the order status + reason, never stock.
    let rerouteToCancel = false;
    const outcome = await runTransaction(db, async (tx) => {
      const orderRef = doc(db, 'commerceOrders', orderId);
      const snap = await tx.get(orderRef);
      const order: Record<string, any> | null = snap.exists() ? { id: snap.id, ...snap.data() } : null;
      if (!order) throw new OrderActionError('order-not-found', 'الطلب ده مش موجود في السحابة، حدّث الصفحة وجرب تاني.');
      assertOwnPharmacy(order, expectedPharmacyId);
      const status = String(order.status || '').trim();
      if (['rejected', 'cancelled'].includes(status)) {
        return { noop: true, remoteStatus: status, message: 'الطلب ده مقفول قبل كده، ومفيش تغيير حصل.' };
      }
      if (status === 'awaiting_customer' || order.deducted === true) {
        // Stock may be involved: only the trusted endpoint may restore it.
        rerouteToCancel = true;
        return { noop: false, remoteStatus: status, message: '' };
      }
      if (!['pending', 'seen'].includes(status)) {
        throw new OrderActionError('reject-after-accept',
          'الطلب ده اتقبل واتخصم من المخزون، فمفيش رفض بعد القبول — استخدم «مرتجع / العميل لم يستلم» لو الطلب رجع.');
      }
      tx.update(orderRef, { status: 'rejected', rejectionReason: reason, updatedAt: Date.now() });
      return { noop: false, remoteStatus: 'rejected', message: 'اترفض الطلب، والمخزون ما اتغيرش لأنه ما كانش مخصوم.' };
    }).catch((e: any) => {
      if (e instanceof OrderActionError) throw e;
      const code = String(e?.code || '');
      throw new OrderActionError(code || 'firestore-error',
        code.includes('permission-denied')
          ? 'Firestore رفض رفض الطلب (صلاحيات)، ومفيش حاجة اتغيرت. لو المشكلة بتتكرر، راجع ربط حسابك بالصيدلية.'
          : `رفض الطلب ما كملش في السحابة ومفيش حاجة اتغيرت. جرّب تاني.${code ? ` (${code})` : ''}`);
    });
    if (rerouteToCancel) {
      return runOrderAction(orderId, 'cancel', expectedPharmacyId, { reason, staffRole: opts.staffRole });
    }
    return outcome;
  }

  // Delivery stages (picked_up / arrived / delivered): trusted endpoint
  // only. The cloud order is checked first (own pharmacy + stage order),
  // then the server re-checks assignment and stamps the timeline.
  const stage = DELIVERY_STAGE_OF[action];
  if (stage) {
    const order = await readCloudOrder(orderId);
    assertOwnPharmacy(order, expectedPharmacyId);
    // A transfer order never dispatches before receipt is confirmed
    // from the patient's proof screenshot (server + rules enforce the
    // same; cash is unaffected). Checked here too so a stale/enabled
    // button cannot even attempt the call.
    if (stage === 'picked_up' && isTransferDispatchBlocked(orderPaymentOf(order))) {
      throw new OrderActionError('transfer-not-confirmed',
        'الطلب ده دفع تحويل، ومش هيطلع للتوصيل قبل ما المالك/المدير يراجع صورة إثبات التحويل ويأكد استلام المبلغ. مفيش حاجة اتغيرت.');
    }
    if (!canAdvanceDelivery(order, stage)) {
      throw new OrderActionError('invalid-transition',
        'الطلب ده مش في مرحلة تسمح بالخطوة دي دلوقتي، حدّث الصفحة وراجع حالة التوصيل.');
    }
    const idToken = await requireIdToken();
    const result = await deliveryProgressViaTrustedWorker({ orderId, idToken, stage });
    if (!result.ok) throw new OrderActionError(result.error || 'trusted-delivery-progress-failed', result.message);
    return {
      noop: Boolean(result.already),
      remoteStatus: result.status || String(order.status || ''),
      message: result.message,
    };
  }

  // Preparing: direct, rules allow, and the planner must not produce
  // inventory writes for it.
  if (action !== 'preparing') {
    throw new OrderActionError('invalid-transition', 'الإجراء ده مش معروف، ومفيش حاجة اتغيرت.');
  }
  try {
    return await runTransaction(db, async (tx) => {
      const orderRef = doc(db, 'commerceOrders', orderId);
      const snap = await tx.get(orderRef);
      const order = snap.exists() ? { id: snap.id, ...snap.data() } : null;
      const plan = planOrderAction({
        order,
        privateData: null,
        publicPharmacy: null,
        action,
        expectedPharmacyId,
        now: Date.now(),
      });
      if (Object.keys(plan.inventoryEntries).length) {
        throw new OrderActionError('stock-write-blocked', 'الإجراء ده كان هيعدل المخزون مباشرة، فاتوقف. مفيش حاجة اتغيرت.');
      }
      if (!plan.noop) tx.update(orderRef, plan.orderPatch);
      return { noop: plan.noop, remoteStatus: plan.remoteStatus, message: plan.message };
    });
  } catch (e: any) {
    if (e instanceof OrderActionError) throw e;
    const code = String(e?.code || '');
    throw new OrderActionError(
      code || 'firestore-error',
      code.includes('permission-denied')
        ? 'Firestore رفض العملية (صلاحيات). مفيش حاجة اتغيرت لا في الطلب ولا في المخزون. لو المشكلة بتتكرر، راجع ربط حسابك بالصيدلية.'
        : `العملية ما كملتش في السحابة ومفيش حاجة اتغيرت. جرّب تاني.${code ? ` (${code})` : ''}`,
    );
  }
}


/**
 * Confirm receipt of the order's manual payment via the trusted
 * endpoint only (rules deny direct client writes to order.payment).
 */
export async function confirmPaymentReceipt(
  orderId: string,
  expectedPharmacyId: string,
  staffRole = '',
): Promise<RunnerResult> {
  if (!can(staffRole, 'confirmPaymentReceipt')) {
    throw new OrderActionError('forbidden-role',
      'تأكيد استلام الفلوس للمالك/المدير بس، ومفيش حاجة اتغيرت.');
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new OrderActionError('offline',
      'مفيش اتصال دلوقتي، فالتأكيد ما اتسجلش. جرّب لما النت يرجع.');
  }
  const order = await readCloudOrder(orderId);
  assertOwnPharmacy(order, expectedPharmacyId);
  const payment = orderPaymentOf(order);
  // Transfer receipt is confirmed from the patient's proof screenshot
  // only: no submitted proof under review, no confirmation (the server
  // requires the proof doc too). Cash confirmation is unchanged.
  if (isTransferMethod(payment.method) && payment.status !== 'receipt_confirmed'
    && !isPaymentProofReviewable(payment)) {
    throw new OrderActionError('proof-not-submitted',
      payment.status === 'awaiting_transfer'
        ? 'العميل لسه ما رفعش صورة إثبات التحويل، فمفيش استلام يتأكد دلوقتي. مفيش حاجة اتغيرت.'
        : 'إثبات التحويل مش مستني مراجعة دلوقتي — مستنيين العميل يرفع صورة جديدة الأول. مفيش حاجة اتغيرت.');
  }
  const idToken = await requireIdToken();
  const result = await paymentConfirmViaTrustedWorker({ orderId, idToken });
  if (!result.ok) throw new OrderActionError(result.error || 'trusted-payment-confirm-failed', result.message);
  return {
    noop: Boolean(result.already),
    remoteStatus: result.status || String(order.status || ''),
    message: result.message,
  };
}

/**
 * Reject the patient's transfer proof screenshot, or ask for a clearer
 * one, via the trusted endpoint only. Owner/manager of the assigned
 * pharmacy (confirmPaymentReceipt) — pharmacist/employee/platform
 * admin are refused here before any read or network call, and the
 * server re-checks. The reason is mandatory: it reaches the patient,
 * who can then re-upload. The server deletes the image at once and
 * stamps proof_rejected / proof_needs_clearer; dispatch stays blocked
 * until a new proof is confirmed.
 */
export async function decidePaymentProof(
  orderId: string,
  expectedPharmacyId: string,
  staffRole: string,
  decision: PaymentProofDecision,
  reason: string,
): Promise<RunnerResult> {
  if (!can(staffRole, 'confirmPaymentReceipt')) {
    throw new OrderActionError('forbidden-role',
      'مراجعة صورة إثبات التحويل للمالك/المدير بس، ومفيش حاجة اتغيرت.');
  }
  const invalid = validatePaymentProofDecision(decision, reason);
  if (invalid) throw new OrderActionError('invalid-proof-decision', invalid);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new OrderActionError('offline',
      'مفيش اتصال دلوقتي، فقرار إثبات التحويل ما اتسجلش. جرّب لما النت يرجع.');
  }
  const order = await readCloudOrder(orderId);
  assertOwnPharmacy(order, expectedPharmacyId);
  if (!isPaymentProofReviewable(orderPaymentOf(order))) {
    throw new OrderActionError('proof-not-reviewable',
      'مفيش صورة إثبات تحويل مستنية مراجعة على الطلب ده دلوقتي، حدّث الصفحة وراجع حالة الدفع. مفيش حاجة اتغيرت.');
  }
  const idToken = await requireIdToken();
  const result = await paymentProofDecisionViaTrustedWorker({
    orderId, idToken, decision, reason: String(reason).trim(),
  });
  if (!result.ok) throw new OrderActionError(result.error || 'trusted-payment-proof-decision-failed', result.message);
  return {
    noop: Boolean(result.already),
    remoteStatus: result.status || String(order.status || ''),
    message: result.message,
  };
}

/**
 * Report a failed delivery (customer did not receive) via the trusted
 * endpoint only. The stage is checked against the cloud order first —
 * only an order actually out for delivery may be reported — and the
 * structured reason/attempts are validated before any network call.
 * Stock restoration, fee liability and any customer-standing change
 * are the server's decision after review, never this app's.
 */
export async function reportFailedDelivery(
  orderId: string,
  expectedPharmacyId: string,
  staffRole: string,
  input: FailedDeliveryInput,
): Promise<RunnerResult> {
  if (!can(staffRole, 'reportFailedDelivery')) {
    throw new OrderActionError('forbidden-role',
      'تسجيل فشل التوصيل للمالك/المدير/الصيدلي بس، ومفيش حاجة اتغيرت.');
  }
  const invalid = validateFailedDeliveryInput(input || ({} as FailedDeliveryInput));
  if (invalid) throw new OrderActionError('invalid-failed-delivery', invalid);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new OrderActionError('offline',
      'مفيش اتصال دلوقتي، ففشل التوصيل ما اتسجلش. جرّب لما النت يرجع.');
  }
  const order = await readCloudOrder(orderId);
  assertOwnPharmacy(order, expectedPharmacyId);
  const status = String(order.status || '').trim();
  if (!canReportFailedDelivery(status)) {
    throw new OrderActionError('invalid-transition',
      'فشل التوصيل بيتسجل بس لما الطلب يكون طلع للتوصيل فعلًا، حدّث الصفحة وراجع حالة الطلب.');
  }
  const idToken = await requireIdToken();
  const result = await failedDeliveryViaTrustedWorker({ orderId, idToken, input });
  if (!result.ok) throw new OrderActionError(result.error || 'trusted-failed-delivery-failed', result.message);
  return {
    noop: Boolean(result.already),
    remoteStatus: result.status || 'failed_delivery',
    message: result.message,
  };
}

/**
 * Assign a courier to an accepted order via the trusted endpoint only.
 * Closed/unknown order states fail closed before any network call.
 */
export async function assignCourier(
  orderId: string,
  expectedPharmacyId: string,
  staffRole: string,
  courierId: string,
): Promise<RunnerResult> {
  if (!can(staffRole, 'assignCourier')) {
    throw new OrderActionError('forbidden-role',
      'دورك الحالي ما يسمحش بتعيين مندوب، ومفيش حاجة اتغيرت.');
  }
  const invalid = validateCourierAssignment({ courierId });
  if (invalid) throw new OrderActionError('invalid-courier', invalid);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new OrderActionError('offline',
      'مفيش اتصال دلوقتي، فتعيين المندوب ما اتسجلش. جرّب لما النت يرجع.');
  }
  const order = await readCloudOrder(orderId);
  assertOwnPharmacy(order, expectedPharmacyId);
  const status = String(order.status || '').trim();
  if (!canAssignCourier(status)) {
    throw new OrderActionError('invalid-transition',
      'تعيين المندوب بيكون بعد قبول الطلب وقبل ما يقفل، حدّث الصفحة وراجع حالة الطلب.');
  }
  const idToken = await requireIdToken();
  const result = await assignCourierViaTrustedWorker({ orderId, idToken, courierId });
  if (!result.ok) throw new OrderActionError(result.error || 'trusted-assign-courier-failed', result.message);
  return {
    noop: Boolean(result.already),
    remoteStatus: result.status || status,
    message: result.message,
  };
}

/**
 * Record a partial delivery (customer accepted part, refused part at
 * the door) via the existing trusted courier-return service only.
 * The refused quantities are validated against the cloud order lines
 * before any network call; restock-once, the cash adjustment and the
 * prepaid-transfer refund_due stamp are all server-side. Repeating the
 * same confirmation is the server's already/noop — stock never returns
 * twice from here because this app writes no stock at all.
 */
export async function recordPartialReturn(
  orderId: string,
  expectedPharmacyId: string,
  staffRole: string,
  input: { reason?: string; refused: Record<number, number> },
): Promise<RunnerResult> {
  if (!can(staffRole, 'decideOrders')) {
    throw new OrderActionError('forbidden-role',
      'تسجيل التسليم الجزئي للمالك/المدير/الصيدلي بس، ومفيش حاجة اتغيرت.');
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new OrderActionError('offline',
      'مفيش اتصال دلوقتي، فالتسليم الجزئي ما اتسجلش ومفيش حاجة اتغيرت. جرّب لما النت يرجع.');
  }
  const order = await readCloudOrder(orderId);
  assertOwnPharmacy(order, expectedPharmacyId);
  const status = String(order.status || '').trim();
  if (!['picked_up', 'delivered', 'partial_return'].includes(status)) {
    throw new OrderActionError('invalid-transition',
      'التسليم الجزئي بيتسجل بس لما الطلب يكون خرج مع المندوب فعلًا، حدّث الصفحة وراجع حالة الطلب.');
  }
  const items: any[] = Array.isArray(order.items) ? order.items : [];
  const built = buildPartialReturnSelection({
    lines: items.map((it) => ({ qty: Number(it?.qty || 0), name: String(it?.medName || it?.medId || 'دواء') })),
    refused: input?.refused || {},
    reason: input?.reason,
  });
  if ('error' in built) throw new OrderActionError('invalid-partial-return', built.error);
  const idToken = await requireIdToken();
  const result = await courierReturnViaTrustedWorker({
    orderId, idToken, reason: built.selection.reason, lines: built.selection.lines,
  });
  if (!result.ok) throw new OrderActionError(result.error || 'trusted-courier-return-failed', result.message);
  return {
    noop: Boolean(result.already),
    remoteStatus: result.status || (built.selection.full ? 'returned' : 'partial_return'),
    message: result.message,
  };
}
