/*
 * P0-1 — Pure order/inventory transaction planner for Dawaya Pharmacies.
 *
 * Given the authoritative cloud order document and the pharmacy private
 * document (commercePharmacyPrivate/{pharmacyId}), decide exactly what one
 * pharmacy action may write. No Firestore access here, so every rule below
 * is unit-tested in tests/orderTransaction.test.ts. The runner in
 * orderActions.ts executes the plan inside a single runTransaction, so the
 * order status and the inventory deduction/restoration commit together or
 * not at all.
 *
 * Stock models found in the shared data (do not invent a third one):
 *  - Main Dawaya managed entry: { shelfUnits (base tablets), warehouseBoxes,
 *    outOfStock, costPrice, expiryDate, minShelfBoxes, ... }. Deduction is
 *    from shelfUnits, converting box/strip/tablet via unitRules[medId]
 *    (stripsPerBox * tabsPerStrip, main Dawaya fallback 2 * 10).
 *  - Pharmacy-app sheet entry (written by this app's old act()):
 *    { medName, warehouseBoxes (boxes), shelfUnits (= boxes, app convention),
 *    boxPrice, barcode, rxOnly, minShelfBoxes }. Deduction is from
 *    warehouseBoxes and shelfUnits is kept equal to it, as before.
 * Only the touched entries are returned; every other field of a touched
 * entry and every untouched entry is preserved exactly.
 *
 * Markers reuse the existing schema: order.deducted (main Dawaya) and
 * order.stockRestoreAppliedAt (main Dawaya restore hook). stockDeductedAt
 * is the only additive field.
 */

import { resolveUnitRules } from './unitRules.ts';

export type PharmacyAction = 'accepted' | 'preparing' | 'delivery' | 'delivered' | 'rejected';

export class OrderActionError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface OrderActionPlan {
  /** True when the cloud state already reflects this action: write nothing. */
  noop: boolean;
  remoteStatus: string;
  orderPatch: Record<string, any>;
  /** medId -> complete replacement entry (existing fields preserved). */
  inventoryEntries: Record<string, Record<string, unknown>>;
  message: string;
}

type AnyDoc = Record<string, any>;

const UNIT_LABEL: Record<string, string> = { box: 'علبة', strip: 'شريط', tablet: 'حباية' };

function totalTabsPerBox(unitRules: AnyDoc, medId: string): { totalTabs: number; tabsPerStrip: number } {
  const rule = (unitRules && unitRules[medId]) || {};
  const strips = Math.max(1, Number(rule.stripsPerBox) || 2);
  const tabsPerStrip = Math.max(1, Number(rule.tabsPerStrip) || 10);
  return { totalTabs: strips * tabsPerStrip, tabsPerStrip };
}

interface AggregatedLine {
  medId: string;
  medName: string;
  neededTabs: number;
  requestedLabel: string;
}

/** Aggregate duplicate medicine lines (any mix of box/strip/tablet). */
function aggregateLines(order: AnyDoc, unitRules: AnyDoc, opts: { skipUnavailable: boolean }): AggregatedLine[] {
  const items = Array.isArray(order.items) ? order.items : [];
  if (!items.length) throw new OrderActionError('empty-order', 'الطلب ده مفيهوش أصناف، ما ينفعش يتنفذ عليه إجراء.');
  const byMed = new Map<string, AggregatedLine & { parts: string[] }>();
  for (const line of items) {
    const medId = String(line?.medId || '').trim();
    const medName = String(line?.medName || medId || 'دواء');
    const qty = Number(line?.qty);
    const unit = ['box', 'strip', 'tablet'].includes(String(line?.unit)) ? String(line.unit) : 'box';
    if (!medId || !Number.isFinite(qty) || qty <= 0) {
      throw new OrderActionError('invalid-line', `بند الطلب «${medName}» بياناته مش سليمة (الكمية أو كود الدواء)، راجع الطلب قبل القبول.`);
    }
    if (line?.availability === 'unavailable') {
      if (opts.skipUnavailable) continue;
      throw new OrderActionError('unavailable-line', `«${medName}» متعلم إنه غير متوفر، ما ينفعش تقبل الطلب كامل. اقترح بديل أو ارفض الطلب.`);
    }
    const { totalTabs, tabsPerStrip } = totalTabsPerBox(unitRules, medId);
    const tabs = unit === 'box' ? qty * totalTabs : unit === 'strip' ? qty * tabsPerStrip : qty;
    const found = byMed.get(medId);
    const part = `${qty} ${UNIT_LABEL[unit]}`;
    if (found) {
      found.neededTabs += tabs;
      found.parts.push(part);
    } else {
      byMed.set(medId, { medId, medName, neededTabs: tabs, requestedLabel: part, parts: [part] });
    }
  }
  return [...byMed.values()].map((l) => ({ ...l, requestedLabel: l.parts.join(' + ') }));
}

function isAppManagedEntry(entry: AnyDoc): boolean {
  return 'boxPrice' in entry || 'medName' in entry || 'barcode' in entry || 'rxOnly' in entry;
}

// Cost prices live in commercePharmacyCostPrivate (owner/manager
// only); replacement entries for the shared private document must
// never carry cost keys back in.
const stripCostKeys = (entry: AnyDoc): AnyDoc => {
  const { costPrice: _c1, cost: _c2, netUnitCostEgp: _c3, ...rest } = entry || {};
  return rest;
};

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Build the inventory entries for a deduction (sign -1) or restoration (+1).
 * Throws OrderActionError('insufficient-stock') naming the medicine when a
 * deduction exceeds what is actually available — never clamps to zero.
 */
function planInventoryChange(
  lines: AggregatedLine[],
  inventories: AnyDoc,
  unitRules: AnyDoc,
  sign: -1 | 1,
  now: number,
): Record<string, Record<string, unknown>> {
  const entries: Record<string, Record<string, unknown>> = {};
  for (const line of lines) {
    const existing: AnyDoc | undefined = inventories[line.medId];
    const { totalTabs } = totalTabsPerBox(unitRules, line.medId);
    if (!existing) {
      if (sign < 0) {
        throw new OrderActionError(
          'insufficient-stock',
          `المخزون مش كافي: «${line.medName}» مش موجود في جرد صيدليتك أصلًا، والمطلوب ${line.requestedLabel}. حدّث الجرد أو ارفض الطلب.`,
        );
      }
      // Restoration for an entry that disappeared: recreate a minimal
      // main-model entry so the stock is not lost.
      entries[line.medId] = { shelfUnits: line.neededTabs, warehouseBoxes: 0, outOfStock: false };
      continue;
    }
    if (isAppManagedEntry(existing)) {
      const boxes = Number(existing.warehouseBoxes ?? existing.qty ?? 0);
      const availableTabs = boxes * totalTabs;
      if (sign < 0 && availableTabs < line.neededTabs) {
        throw new OrderActionError(
          'insufficient-stock',
          `المخزون مش كافي: «${line.medName}» المتاح ${round3(boxes)} علبة والمطلوب ${line.requestedLabel}. ما اتقبلش الطلب ومفيش حاجة اتخصمت.`,
        );
      }
      const nextBoxes = round3(boxes + (sign * line.neededTabs) / totalTabs);
      entries[line.medId] = {
        ...stripCostKeys(existing),
        warehouseBoxes: nextBoxes,
        shelfUnits: nextBoxes,
        outOfStock: nextBoxes <= 0,
        ...(sign < 0 ? { lastSoldAt: now } : {}),
      };
    } else {
      const shelfUnits = Number(existing.shelfUnits || 0);
      const warehouseBoxes = Number(existing.warehouseBoxes || 0);
      if (sign < 0 && shelfUnits < line.neededTabs) {
        throw new OrderActionError(
          'insufficient-stock',
          `المخزون مش كافي: «${line.medName}» المتاح على الرف ${round3(shelfUnits / totalTabs)} علبة والمطلوب ${line.requestedLabel}. ما اتقبلش الطلب ومفيش حاجة اتخصمت.`,
        );
      }
      const nextShelf = shelfUnits + sign * line.neededTabs;
      entries[line.medId] = {
        ...stripCostKeys(existing),
        shelfUnits: nextShelf,
        outOfStock: nextShelf <= 0 && warehouseBoxes <= 0,
        ...(sign < 0 ? { lastSoldAt: now } : {}),
      };
    }
  }
  return entries;
}

export function planOrderAction(args: {
  order: AnyDoc | null;
  privateData: AnyDoc | null;
  /** Public pharmacy doc (commercePharmacies/{id}); canonical unitRules. */
  publicPharmacy?: AnyDoc | null;
  action: PharmacyAction;
  /** Pharmacy the signed-in user belongs to; '' for platform owner. */
  expectedPharmacyId: string;
  now: number;
}): OrderActionPlan {
  const { order, privateData, publicPharmacy, action, expectedPharmacyId, now } = args;
  if (!order) throw new OrderActionError('order-not-found', 'الطلب ده مش موجود في السحابة، حدّث الصفحة وجرب تاني.');
  const pharmacyId = String(order.pharmacyId || '');
  if (!pharmacyId) throw new OrderActionError('order-no-pharmacy', 'الطلب ده مش مربوط بصيدلية، ما ينفعش يتنفذ عليه إجراء من هنا.');
  if (expectedPharmacyId && expectedPharmacyId !== pharmacyId) {
    throw new OrderActionError('other-pharmacy', 'الطلب ده بتاع صيدلية تانية، ما تقدرش تتصرف فيه.');
  }

  const status = String(order.status || '').trim();
  const inventories: AnyDoc = (privateData && privateData.inventories) || {};
  // Per-medicine merge (Phase 3.4): the public document is the canonical
  // authored unitRules; the private doc holds a sanitized conversion
  // mirror. Reading private only (the old behaviour) silently used the
  // 2x10 default for every custom pack the main app had configured.
  const unitRules: AnyDoc = resolveUnitRules(
    publicPharmacy && publicPharmacy.unitRules,
    privateData && privateData.unitRules,
  );
  const hasInventory = Object.keys(inventories).length > 0;
  const deducted = order.deducted === true;
  const restoreApplied = typeof order.stockRestoreAppliedAt === 'number' && order.stockRestoreAppliedAt > 0;

  const noop = (message: string): OrderActionPlan => ({
    noop: true, remoteStatus: status, orderPatch: {}, inventoryEntries: {}, message,
  });
  const plan = (
    remoteStatus: string,
    orderPatch: Record<string, unknown>,
    inventoryEntries: Record<string, Record<string, unknown>>,
    message: string,
  ): OrderActionPlan => ({
    noop: false,
    remoteStatus,
    orderPatch: { status: remoteStatus, updatedAt: now, ...orderPatch },
    inventoryEntries,
    message,
  });

  if (action === 'accepted') {
    if (['ready', 'partial_ready', 'picked_up', 'delivered'].includes(status)) {
      return noop('الطلب ده اتقبل قبل كده، ومفيش خصم تاني حصل.');
    }
    if (status === 'awaiting_customer') {
      throw new OrderActionError('awaiting-customer', 'الطلب مستني رد العميل على البديل/المتاح، ما ينفعش يتقبل قبل رده.');
    }
    if (!['pending', 'seen'].includes(status)) {
      throw new OrderActionError('invalid-transition', `ما ينفعش تقبل طلب حالته «${status}».`);
    }
    if (deducted) {
      // Stock already taken for this order (e.g. partial flow in main app):
      // accepting must not deduct a second time.
      return plan('ready', {}, {}, 'اتقبل الطلب، والمخزون كان مخصوم قبل كده فمفيش خصم تاني.');
    }
    if (!hasInventory) {
      // Pharmacy has not uploaded any inventory yet: it stays orderable and
      // confirms availability itself (existing owner requirement). No stock
      // record exists, so nothing is deducted and the marker stays false.
      return plan('ready', { stockDeductionSkipped: 'no-inventory' }, {},
        'اتقبل الطلب. لسه ما رفعتش جرد، فمفيش خصم مخزون حصل — أكّد التوفر بنفسك.');
    }
    const lines = aggregateLines(order, unitRules, { skipUnavailable: false });
    const entries = planInventoryChange(lines, inventories, unitRules, -1, now);
    return plan('ready', { deducted: true, stockDeductedAt: now, stockRestoreAppliedAt: null }, entries,
      'اتقبل الطلب واتخصمت الكمية من المخزون في نفس العملية.');
  }

  if (action === 'rejected') {
    if (['rejected', 'cancelled'].includes(status)) {
      return noop('الطلب ده مقفول قبل كده، ومفيش تغيير حصل.');
    }
    if (status === 'customer_declined') {
      // Patient declined the partial offer after a deduction. Rules allow a
      // same-status pharmacy update, so restoration can still be applied
      // exactly once here.
      if (!deducted || restoreApplied) return noop('الطلب ده مقفول، والمخزون رجع قبل كده.');
      const lines = aggregateLines(order, unitRules, { skipUnavailable: true });
      const entries = planInventoryChange(lines, inventories, unitRules, 1, now);
      return plan(status, { deducted: false, stockRestoreAppliedAt: now }, entries,
        'رجعت الكمية المخصومة للمخزون.');
    }
    if (['ready', 'partial_ready', 'picked_up', 'delivered'].includes(status)) {
      // Firestore rules do not permit ready -> rejected (separate approval
      // needed). Never restore locally or pretend it succeeded.
      throw new OrderActionError(
        'reject-after-accept-unsupported',
        'الطلب ده اتقبل وبدأ تجهيزه، والرفض بعد القبول مش مدعوم حاليًا في قواعد النظام. كمّل الطلب أو تواصل مع العميل من الشات.',
      );
    }
    if (!['pending', 'seen', 'awaiting_customer'].includes(status)) {
      throw new OrderActionError('invalid-transition', `ما ينفعش ترفض طلب حالته «${status}».`);
    }
    if (deducted && !restoreApplied) {
      // Only a verified prior deduction is restored (partial flow). A
      // pending/seen order that was never deducted must not inflate stock.
      const lines = aggregateLines(order, unitRules, { skipUnavailable: true });
      const entries = planInventoryChange(lines, inventories, unitRules, 1, now);
      return plan('rejected', { deducted: false, stockRestoreAppliedAt: now }, entries,
        'اترفض الطلب ورجعت الكمية اللي كانت مخصومة للمخزون.');
    }
    return plan('rejected', {}, {}, 'اترفض الطلب، والمخزون ما اتغيرش لأنه ما كانش مخصوم.');
  }

  if (action === 'preparing') {
    if (status === 'accepted') {
      return plan('ready', {}, {}, 'الطلب في التجهيز.');
    }
    if (['ready', 'partial_ready'].includes(status)) {
      return plan(status, {}, {}, 'الطلب في التجهيز.');
    }
    if (['pending', 'seen'].includes(status)) {
      throw new OrderActionError('accept-first', 'اقبل الطلب الأول عشان يبدأ التجهيز ويتخصم المخزون.');
    }
    throw new OrderActionError('invalid-transition', `ما ينفعش تبدأ تجهيز طلب حالته «${status}».`);
  }

  if (action === 'delivery') {
    if (status === 'picked_up') return noop('الطلب طلع للتوصيل قبل كده.');
    if (['ready', 'partial_ready'].includes(status)) {
      return plan('picked_up', { pickedUpAt: now }, {}, 'الطلب طلع للتوصيل.');
    }
    throw new OrderActionError('invalid-transition', `ما ينفعش تطلع طلب حالته «${status}» للتوصيل.`);
  }

  // delivered
  if (status === 'delivered') return noop('الطلب اتسلم قبل كده.');
  if (['ready', 'partial_ready', 'picked_up'].includes(status)) {
    return plan('delivered', { deliveredAt: now, deliveredBy: 'pharmacy' }, {}, 'اتسلم الطلب.');
  }
  throw new OrderActionError('invalid-transition', `ما ينفعش تسلّم طلب حالته «${status}».`);
}
