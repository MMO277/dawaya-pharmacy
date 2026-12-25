/*
 * Pure helpers for the pharmacy order-decision flows (reject-with-reason,
 * per-line available / unavailable / propose-alternative, return).
 * No Firestore / network access here, so every rule is unit-tested in
 * tests/orderDecisions.test.ts. The runner in orderActions.ts and the
 * trusted client in trustedOrderAcceptClient.ts execute what this builds.
 *
 * Server contract (main Dawaya, trusted base):
 *   POST /api/pharmacy/orders/:id/accept  { decisions: [{ medId, availability, alternativeMedId? }] }
 *   POST /api/pharmacy/orders/:id/cancel  { reason }
 *   POST /api/pharmacy/orders/:id/return  { reason }
 * An alternative is NOT deducted until the customer approves it on the
 * main site; the order then sits in awaiting_customer.
 */

export type UiOrderStatus =
  | 'new' | 'seen' | 'awaiting_customer' | 'accepted' | 'preparing'
  | 'delivery' | 'delivered' | 'rejected' | 'cancelled' | 'customer_declined'
  | 'returned' | 'partial_return' | 'rerouted' | 'delivery_failed' | 'unknown';

export const ORDER_STATUS_LABEL: Record<UiOrderStatus, string> = {
  new: 'جديد — مستني قبول',
  seen: 'اتشاف — مستني قبول',
  awaiting_customer: 'مستني موافقة العميل على البديل',
  accepted: 'اتقبل',
  preparing: 'اتقبل — بيتجهز',
  delivery: 'في التوصيل',
  delivered: 'اتسلم',
  rejected: 'اترفض',
  cancelled: 'اتلغى',
  customer_declined: 'العميل رفض البديل',
  returned: 'مرتجع — رجع للمخزون',
  partial_return: 'مرتجع جزئي — رجع جزء للمخزون',
  rerouted: 'اتحوّل لصيدلية تانية',
  delivery_failed: 'فشل التوصيل — العميل لم يستلم',
  unknown: 'حالة غير معروفة — راجع الطلب',
};

/**
 * Map a raw commerceOrders.status to the UI status. Unknown or missing
 * statuses fail closed as 'unknown': they must never look like a fresh
 * order, or the UI would offer accept/reject on a state nobody here
 * understands (canDecideLines/canReject/canReturn all reject it).
 */
export function mapRemoteOrderStatus(raw: string): UiOrderStatus {
  const map: Record<string, UiOrderStatus> = {
    pending: 'new',
    new: 'new',
    seen: 'seen',
    awaiting_customer: 'awaiting_customer',
    accepted: 'accepted',
    ready: 'preparing',
    partial_ready: 'preparing',
    preparing: 'preparing',
    picked_up: 'delivery',
    delivery: 'delivery',
    delivered: 'delivered',
    rejected: 'rejected',
    cancelled: 'cancelled',
    customer_declined: 'customer_declined',
    returned: 'returned',
    partial_return: 'partial_return',
    rerouted: 'rerouted',
    failed_delivery: 'delivery_failed',
    delivery_failed: 'delivery_failed',
    not_received: 'delivery_failed',
    customer_not_received: 'delivery_failed',
  };
  return map[String(raw || '').trim()] || 'unknown';
}

/** Reject is only offered before acceptance/deduction. */
export const canReject = (s: UiOrderStatus) => s === 'new' || s === 'seen';
/** After deduction there is no reject — only a return. */
export const canReturn = (s: UiOrderStatus) =>
  s === 'accepted' || s === 'preparing' || s === 'delivery' || s === 'delivered' || s === 'partial_return';
/** Per-line decisions are editable only on a fresh order. */
export const canDecideLines = (s: UiOrderStatus) => s === 'new' || s === 'seen';

export const UNIT_LABEL_AR: Record<string, string> = { box: 'علبة', strip: 'شريط', tablet: 'حباية' };
export const unitLabelAr = (unit?: string) => UNIT_LABEL_AR[String(unit || 'box')] || 'علبة';

export type LineAvailability = 'available' | 'unavailable' | 'alternative';

export interface LineChoice {
  availability: LineAvailability;
  alternativeId?: string;
  alternativeName?: string;
  alternativePrice?: number;
}

export interface DecisionLine { itemId: string; name: string }

export interface OrderDecision {
  medId: string;
  availability: LineAvailability;
  alternativeMedId?: string;
}

/**
 * Validate the pharmacist's per-line choices. Returns an Arabic error
 * message, or null when the choices can be sent.
 */
export function validateLineChoices(lines: DecisionLine[], choices: Record<number, LineChoice>): string | null {
  if (!lines.length) return 'الطلب ده مفيهوش أصناف، ما ينفعش يتقبل.';
  for (let i = 0; i < lines.length; i++) {
    const c = choices[i];
    if (!c) return `اختار حالة «${lines[i].name}»: متوفر، غير متوفر، أو اقترح بديل.`;
    if (c.availability === 'alternative' && !String(c.alternativeId || '').trim()) {
      return `اختار البديل لـ«${lines[i].name}» من البحث قبل ما تبعت القرار.`;
    }
    if (c.availability === 'alternative' && c.alternativeId === lines[i].itemId) {
      return `البديل المقترح لـ«${lines[i].name}» هو نفس الدواء، اختار دواء تاني.`;
    }
  }
  if (lines.every((_, i) => choices[i]?.availability === 'unavailable')) {
    return 'كل أصناف الطلب غير متوفرة — ارفض الطلب بسبب بدل قبوله.';
  }
  return null;
}

/**
 * Build exactly the decisions array the trusted endpoint accepts:
 * one entry per order line, alternativeMedId only on alternative lines,
 * nothing else smuggled in.
 */
export function buildDecisionPayload(
  lines: DecisionLine[],
  choices: Record<number, LineChoice>,
): { decisions: OrderDecision[] } {
  return {
    decisions: lines.map((line, i) => {
      const c = choices[i] || { availability: 'available' as const };
      const availability: LineAvailability =
        c.availability === 'unavailable' || c.availability === 'alternative' ? c.availability : 'available';
      const alt = String(c.alternativeId || '').trim();
      return availability === 'alternative' && alt
        ? { medId: line.itemId, availability, alternativeMedId: alt }
        : { medId: line.itemId, availability };
    }),
  };
}

/** True when any line is unavailable / alternative (partial decision). */
export const isPartialDecision = (choices: Record<number, LineChoice>) =>
  Object.values(choices).some((c) => c.availability !== 'available');

/* ------------------------------------------------------------------ */
/* Reason sheets                                                       */
/* ------------------------------------------------------------------ */

export type ReasonKind = 'reject' | 'cancel' | 'return';

export const REASON_PRESETS: Record<ReasonKind, string[]> = {
  reject: [
    'الدواء غير متوفر عندنا',
    'الصيدلية مشغولة ومش هتقدر تجهز في الوقت',
    'الروشتة مش واضحة ومحتاجة مراجعة',
    'العنوان خارج نطاق التوصيل',
  ],
  cancel: [
    'البديل المقترح مش متوفر خلاص',
    'مش هنقدر نجهز الطلب ده',
    'حصل غلط في توفر الدواء',
  ],
  return: [
    'العميل لم يستلم / رفض الاستلام',
    'العميل مش موجود في العنوان',
    'العميل لغى بعد خروج الطلب',
    'غلط في أصناف الطلب',
  ],
};

/** Custom text wins over a preset; empty result = reason still required. */
export function resolveReason(preset: string, custom: string): string {
  const c = String(custom || '').trim();
  if (c) return c;
  return String(preset || '').trim();
}

/* ------------------------------------------------------------------ */
/* Alternative search: pharmacy inventory first, then the catalogue    */
/* ------------------------------------------------------------------ */

export interface AlternativeCandidate {
  id: string;
  name: string;
  ingredient: string;
  price: number;
  /** Stock in this pharmacy; undefined for catalogue-only entries. */
  stock?: number;
  source: 'inventory' | 'catalogue';
  sameIngredient: boolean;
}

export function normalizeSearchText(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[ً-ٰٟ]/g, '') // Arabic diacritics
    .replace(/ـ/g, '') // tatweel
    .replace(/[إأآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sameIngredient(a: string, b: string): boolean {
  const x = normalizeSearchText(a);
  const y = normalizeSearchText(b);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
}

interface InventoryLike { id: string; name: string; ingredient: string; price: number; qty: number }

/**
 * Rank this pharmacy's own inventory as alternative candidates:
 * same-ingredient first (highlighted in the UI), in-stock before
 * out-of-stock, then name match. The original medicine is excluded.
 */
export function rankInventoryAlternatives(
  items: InventoryLike[],
  query: string,
  ingredient: string,
  excludeId: string,
  limit = 8,
): AlternativeCandidate[] {
  const q = normalizeSearchText(query);
  const scored = items
    .filter((i) => i.id !== excludeId)
    .map((i) => {
      const same = sameIngredient(i.ingredient, ingredient);
      const nameHit = !q || normalizeSearchText(`${i.name} ${i.ingredient}`).includes(q);
      return { i, same, nameHit };
    })
    // With no query, surface same-ingredient stock; with a query, name hits.
    .filter(({ same, nameHit }) => (q ? nameHit : same))
    .sort((a, b) =>
      Number(b.same) - Number(a.same) ||
      Number(b.i.qty > 0) - Number(a.i.qty > 0) ||
      a.i.name.localeCompare(b.i.name));
  return scored.slice(0, limit).map(({ i, same }) => ({
    id: i.id, name: i.name, ingredient: i.ingredient, price: i.price,
    stock: i.qty, source: 'inventory' as const, sameIngredient: same,
  }));
}

export interface CatalogueEntry { id: string; name: string; arabic: string; ingredient: string; price: number }

/** Parse dawaya_medicines_search_index.json rows ({i,n,a,g,p,...}). */
export function parseCatalogue(raw: unknown): CatalogueEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: CatalogueEntry[] = [];
  for (const r of raw as any[]) {
    const id = String(r?.i || r?.id || '').trim();
    const name = String(r?.a || r?.n || r?.name || '').trim();
    if (!id || !name) continue;
    out.push({
      id,
      name,
      // Keep both names searchable: display prefers Arabic, search hits either.
      arabic: `${String(r?.a || '')} ${String(r?.n || '')}`.trim(),
      ingredient: String(r?.g || r?.ingredient || ''),
      price: Number(r?.p ?? r?.price ?? 0) || 0,
    });
  }
  return out;
}

/**
 * Search the public catalogue. Same-ingredient matches rank first;
 * results are capped so a 26k catalogue never floods the sheet.
 * Ids already offered from inventory are skipped (inventory wins).
 */
export function searchCatalogue(
  entries: CatalogueEntry[],
  query: string,
  ingredient: string,
  excludeIds: Set<string>,
  limit = 8,
): AlternativeCandidate[] {
  const q = normalizeSearchText(query);
  if (q.length < 2 && !ingredient) return [];
  const hits: Array<{ e: CatalogueEntry; same: boolean; score: number }> = [];
  for (const e of entries) {
    if (excludeIds.has(e.id)) continue;
    const same = sameIngredient(e.ingredient, ingredient);
    const hay = normalizeSearchText(`${e.name} ${e.arabic} ${e.ingredient}`);
    const nameHit = q.length >= 2 && hay.includes(q);
    if (!nameHit && !(same && q.length < 2)) continue;
    hits.push({ e, same, score: (same ? 2 : 0) + (nameHit ? 1 : 0) });
    if (hits.length >= limit * 6 && q.length >= 2) {
      // Enough candidates to rank; scanning all 26k on every keystroke
      // is wasteful, but same-ingredient ranking needs the full pass
      // only when there is no query text.
      if (hits.some((h) => h.same)) break;
    }
  }
  return hits
    .sort((a, b) => b.score - a.score || a.e.name.localeCompare(b.e.name))
    .slice(0, limit)
    .map(({ e, same }) => ({
      id: e.id, name: e.name, ingredient: e.ingredient, price: e.price,
      source: 'catalogue' as const, sameIngredient: same,
    }));
}
