/*
 * Delivery sync + partial delivery — pure data layer (no Firestore /
 * network), unit-tested in tests/deliverySync.test.ts.
 *
 * One order document is the single source of truth for the customer,
 * the pharmacy and the courier, so every screen reads the same fields:
 *   status          picked_up | delivered | partial_return | returned …
 *   deliveryStage   picked_up -> arrived -> delivered (server-stamped)
 *   pickedUpAt / arrivedAt / deliveredAt   stage timestamps (ms)
 *   timeline        [{ stage, at }] server entries, when present
 *   returnedItems / items[].returnedQty    door-exception quantities
 *   payment.refund  { state: 'refund_due', amount } for prepaid transfers
 *   collectedCash / cashDue                cash after a partial return
 *
 * Stage changes are NEVER written from this app: they go through the
 * trusted endpoint (see trustedOrderAcceptClient.ts). This module only
 * reads, labels and validates what the UI may ask the server to do.
 */

export type DeliveryStage = 'picked_up' | 'arrived' | 'delivered';

export const DELIVERY_STAGE_LABEL: Record<DeliveryStage | 'partial_delivered', string> = {
  picked_up: 'خرج مع المندوب',
  arrived: 'المندوب وصل',
  delivered: 'تم التسليم',
  partial_delivered: 'تسليم جزئي',
};

const STAGE_ORDER: Record<DeliveryStage, number> = { picked_up: 1, arrived: 2, delivered: 3 };

export interface DeliveryTimelineEntry {
  stage: DeliveryStage | 'partial_delivered';
  label: string;
  at: number | null;
  done: boolean;
}

export interface ReturnedItem {
  index?: number;
  medId?: string;
  name: string;
  qty: number;
  unit?: string;
}

export interface DeliveryRefund {
  state: string;
  amount: number;
  /** True only for the server-stamped refund_due state with money owed. */
  due: boolean;
}

export interface DeliverySyncFields {
  /** Server deliveryStage when valid, else derived from status. */
  stage: DeliveryStage | null;
  /** True when the customer accepted part and refused part at the door. */
  partial: boolean;
  /** Same label the customer/courier screens show for this state. */
  label: string | null;
  pickedUpAt: number | null;
  arrivedAt: number | null;
  deliveredAt: number | null;
  timeline: DeliveryTimelineEntry[];
  returnedItems: ReturnedItem[];
  refund: DeliveryRefund | null;
  /** Cash still to collect after a partial return, when stamped. */
  cashDue: number | null;
  collectedCash: number | null;
}

const obj = (v: unknown): Record<string, any> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {};

/** Accept ms numbers, ISO strings and Firestore Timestamp-like values. */
export function deliveryTimeMs(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n;
    const parsed = Date.parse(v);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  const o = obj(v);
  if (typeof o.toMillis === 'function') {
    const n = Number(o.toMillis());
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  if (typeof o.seconds === 'number') return o.seconds * 1000 + Math.floor(Number(o.nanoseconds || 0) / 1e6);
  return null;
}

const moneyOrNull = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

function stageOf(raw: unknown): DeliveryStage | null {
  const s = String(raw || '').trim();
  return s === 'picked_up' || s === 'arrived' || s === 'delivered' ? s : null;
}

function readReturnedItems(doc: Record<string, any>): ReturnedItem[] {
  const out: ReturnedItem[] = [];
  const push = (r: any, index?: number) => {
    const qty = Number(r?.returnedQty ?? r?.qty ?? r?.quantity ?? 0);
    if (!Number.isFinite(qty) || qty <= 0) return;
    const name = String(r?.medName || r?.name || r?.medId || '').trim();
    if (!name) return;
    out.push({
      ...(typeof (r?.index ?? index) === 'number' ? { index: Number(r?.index ?? index) } : {}),
      ...(r?.medId ? { medId: String(r.medId) } : {}),
      name, qty,
      ...(r?.unit ? { unit: String(r.unit) } : {}),
    });
  };
  const explicit = Array.isArray(doc.returnedItems) ? doc.returnedItems
    : Array.isArray(doc.returnLines) ? doc.returnLines
    : Array.isArray(doc.deliveryReturn?.lines) ? doc.deliveryReturn.lines
    : null;
  if (explicit) explicit.forEach((r: any) => push(r));
  else if (Array.isArray(doc.items)) doc.items.forEach((r: any, i: number) => {
    if (Number(r?.returnedQty || 0) > 0) push(r, i);
  });
  return out;
}

function readRefund(doc: Record<string, any>): DeliveryRefund | null {
  const refund = obj(obj(doc.payment).refund ?? doc.refund);
  if (!Object.keys(refund).length) return null;
  const amount = moneyOrNull(refund.amount ?? refund.amountDue ?? refund.value);
  if (amount === null) return null;
  const state = String(refund.state || refund.status || '').trim();
  return { state, amount, due: state === 'refund_due' && amount > 0 };
}

/**
 * Read the delivery-sync fields off a commerceOrders document.
 * Unknown/absent data reads as null/empty — never as a guessed stage.
 */
export function readDeliverySync(doc: Record<string, any> | null | undefined): DeliverySyncFields {
  const d = obj(doc);
  const status = String(d.status || '').trim();
  const partial = status === 'partial_return' || d.deliveryOutcome === 'partial_delivered';
  let stage = stageOf(d.deliveryStage);
  if (!stage) {
    if (status === 'picked_up') stage = 'picked_up';
    else if (status === 'delivered' || partial) stage = 'delivered';
  }
  // Timestamps can prove a stage the status has not caught up with yet,
  // but never move a closed order backwards.
  const pickedUpAt = deliveryTimeMs(d.pickedUpAt);
  const arrivedAt = deliveryTimeMs(d.arrivedAt);
  const deliveredAt = deliveryTimeMs(d.deliveredAt);
  if (stage === 'picked_up' && arrivedAt) stage = 'arrived';

  const serverTimeline = Array.isArray(d.timeline) ? d.timeline
    : Array.isArray(d.deliveryTimeline) ? d.deliveryTimeline : [];
  const atFromTimeline = (s: string): number | null => {
    for (const e of serverTimeline) {
      const entry = obj(e);
      if (String(entry.stage || entry.status || entry.type || '').trim() === s) {
        return deliveryTimeMs(entry.at ?? entry.time ?? entry.timestamp ?? entry.createdAt);
      }
    }
    return null;
  };

  const reached = stage ? STAGE_ORDER[stage] : 0;
  const timeline: DeliveryTimelineEntry[] = ([
    ['picked_up', pickedUpAt ?? atFromTimeline('picked_up')],
    ['arrived', arrivedAt ?? atFromTimeline('arrived')],
    [partial ? 'partial_delivered' : 'delivered', deliveredAt ?? atFromTimeline('delivered')],
  ] as const).map(([key, at]) => ({
    stage: key,
    label: DELIVERY_STAGE_LABEL[key],
    at,
    done: key === 'partial_delivered' ? partial : reached >= STAGE_ORDER[key as DeliveryStage],
  }));

  return {
    stage,
    partial,
    label: partial ? DELIVERY_STAGE_LABEL.partial_delivered
      : stage ? DELIVERY_STAGE_LABEL[stage] : null,
    pickedUpAt, arrivedAt, deliveredAt,
    timeline,
    returnedItems: readReturnedItems(d),
    refund: readRefund(d),
    cashDue: moneyOrNull(d.cashDue ?? obj(d.payment).cashDue),
    collectedCash: moneyOrNull(d.collectedCash),
  };
}

/**
 * May the UI ask the server to move this order to `target`?
 * Client gate only — the trusted endpoint re-checks assignment and
 * ordering. Backwards moves and closed orders fail closed; repeating
 * the current stage is allowed (the server answers already/noop).
 * delivered may be asked from picked_up (pharmacy self-delivery);
 * the server decides whether arrived must be stamped first.
 */
export function canAdvanceDelivery(
  doc: Record<string, any> | null | undefined,
  target: DeliveryStage,
): boolean {
  const d = obj(doc);
  const status = String(d.status || '').trim();
  if (['rejected', 'cancelled', 'customer_declined', 'returned', 'partial_return',
    'rerouted', 'failed_delivery', 'delivery_failed'].includes(status)) return false;
  const { stage } = readDeliverySync(d);
  if (target === 'picked_up') {
    return stage === 'picked_up' || ['ready', 'partial_ready', 'preparing', 'accepted'].includes(status);
  }
  if (target === 'arrived') return stage === 'picked_up' || stage === 'arrived';
  return stage === 'picked_up' || stage === 'arrived' || stage === 'delivered';
}

/* ------------------------------------------------------------------ */
/* Partial delivery exception selection (door refusal)                 */
/* ------------------------------------------------------------------ */

export interface PartialReturnLineInput { index: number; returnedQty: number }

export interface PartialReturnSelection {
  reason: string;
  lines: PartialReturnLineInput[];
  /** True when every line is fully refused (a full return). */
  full: boolean;
}

/**
 * Validate the refused quantities against the order lines and build
 * exactly the payload the existing courier-return service accepts:
 * { reason, lines: [{ index, returnedQty }] }. Returns an Arabic
 * error, or the selection. Restock-once, the cash adjustment and any
 * prepaid-transfer refund_due stamp are the server's job — this app
 * never writes stock or payment fields for a partial delivery.
 */
export function buildPartialReturnSelection(args: {
  lines: Array<{ qty: number; name?: string }>;
  /** index -> refused qty (0/omitted = accepted by the customer). */
  refused: Record<number, number>;
  reason?: string;
}): { error: string } | { selection: PartialReturnSelection } {
  const reason = String(args.reason || '').trim() || 'العميل رفض جزء من الطلب عند الباب';
  if (!args.lines.length) return { error: 'الطلب ده مفيهوش أصناف، ما ينفعش يتسجل عليه تسليم جزئي.' };
  const lines: PartialReturnLineInput[] = [];
  let full = true;
  for (let i = 0; i < args.lines.length; i++) {
    const ordered = Number(args.lines[i]?.qty || 0);
    const refusedQty = Number(args.refused?.[i] ?? 0);
    const name = String(args.lines[i]?.name || 'دواء');
    if (!Number.isFinite(refusedQty) || refusedQty < 0 || !Number.isInteger(refusedQty)) {
      return { error: `كمية المرتجع من «${name}» لازم تكون عدد صحيح صفر أو أكتر.` };
    }
    if (refusedQty > ordered) {
      return { error: `المرتجع من «${name}» (${refusedQty}) أكتر من اللي في الطلب (${ordered}).` };
    }
    if (refusedQty > 0) lines.push({ index: i, returnedQty: refusedQty });
    if (refusedQty < ordered) full = false;
  }
  for (const key of Object.keys(args.refused || {})) {
    const i = Number(key);
    if (!Number.isInteger(i) || i < 0 || i >= args.lines.length) {
      return { error: 'فيه بند مرتجع مش من أصناف الطلب ده، راجع الاختيار.' };
    }
  }
  if (!lines.length) return { error: 'اختار كمية مرتجع أكبر من صفر الأول، أو أكّد التسليم الكامل.' };
  return { selection: { reason, lines, full } };
}
