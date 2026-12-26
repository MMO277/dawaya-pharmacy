/*
 * Phase 3.4 — unitRules consistency (canonical source decision).
 *
 * A unit rule has two kinds of fields with different audiences:
 *  - Retail fields (boxPrice, looseBoxBase, allowStrip, allowTablet): the
 *    customer needs them to buy a box/strip/tablet, so they are authored and
 *    stored on the signed-in-readable public document
 *    commercePharmacies/{pharmacyId}.unitRules. That document is the
 *    CANONICAL, authored source — the main Dawaya ops screen is the only
 *    editor of unit rules in either app.
 *  - Packaging conversion (stripsPerBox, tabsPerStrip): printed on the box,
 *    not sensitive by itself, but the stock-deduction enforcement reads it
 *    from the PRIVATE document commercePharmacyPrivate/{pharmacyId}
 *    (firestore.rules atomicLinesOk, and the pharmacy app's planner), which
 *    also holds inventories/ledger and must never become public.
 *    Purchase costs are split further into
 *    commercePharmacyCostPrivate/{pharmacyId} (owner/manager only).
 *
 * So the private document carries a sanitized MIRROR of the conversion only
 * ({ stripsPerBox, tabsPerStrip } per medicine — no prices). Every writer
 * that touches unit rules syncs the mirror, and both order runners repair
 * the mirror from the public document BEFORE the deduction transaction,
 * because the rules validate against the private document as it was before
 * the transaction (a mirror written inside the same transaction is too
 * late for that accept). Readers resolve per medicine, never whole-map:
 * the public rule wins, and a private-only medicine still converts instead
 * of silently falling back to the 2x10 default.
 *
 * Pure module, no Firestore imports: unit-tested in tests/unitRules.test.ts.
 * Main Dawaya carries an identical copy at unitRules.ts; keep the two
 * in step.
 */

export interface ConversionRule {
  stripsPerBox: number;
  tabsPerStrip: number;
}

type AnyDoc = Record<string, any>;

function isPlainMap(v: unknown): v is AnyDoc {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function validCount(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n >= 1 ? n : null;
}

/**
 * Conversion-only view of a unitRules map: drops every price/retail field
 * and any entry without a usable stripsPerBox/tabsPerStrip pair. This is
 * exactly what may be mirrored into the private document.
 */
export function sanitizeConversionRules(input: unknown): Record<string, ConversionRule> {
  const out: Record<string, ConversionRule> = {};
  if (!isPlainMap(input)) return out;
  for (const [medId, rule] of Object.entries(input)) {
    if (!medId || !isPlainMap(rule)) continue;
    const stripsPerBox = validCount(rule.stripsPerBox);
    const tabsPerStrip = validCount(rule.tabsPerStrip);
    if (stripsPerBox === null || tabsPerStrip === null) continue;
    out[medId] = { stripsPerBox, tabsPerStrip };
  }
  return out;
}

/**
 * Per-medicine merge of the public (canonical) and private (mirror) maps.
 * Public fields win; a medicine present only in the private mirror keeps
 * its conversion, and a public rule with an unusable conversion field
 * falls back to the mirrored one instead of the 2x10 default.
 */
export function resolveUnitRules(publicRules: unknown, privateRules: unknown): Record<string, AnyDoc> {
  const pub = isPlainMap(publicRules) ? publicRules : {};
  const priv = isPlainMap(privateRules) ? privateRules : {};
  const out: Record<string, AnyDoc> = {};
  for (const medId of new Set([...Object.keys(priv), ...Object.keys(pub)])) {
    const privRule = isPlainMap(priv[medId]) ? priv[medId] : {};
    const pubRule = isPlainMap(pub[medId]) ? pub[medId] : {};
    const merged: AnyDoc = { ...privRule, ...pubRule };
    if (validCount(merged.stripsPerBox) === null && validCount(privRule.stripsPerBox) !== null) {
      merged.stripsPerBox = privRule.stripsPerBox;
    }
    if (validCount(merged.tabsPerStrip) === null && validCount(privRule.tabsPerStrip) !== null) {
      merged.tabsPerStrip = privRule.tabsPerStrip;
    }
    out[medId] = merged;
  }
  return out;
}

/**
 * The private mirror to write so it matches the canonical public map, or
 * null when no write is needed. Returns null when the public document has
 * no unitRules map at all: a legacy private-only conversion must not be
 * wiped by an absent public field. A present-but-empty public map is a
 * real deletion and mirrors to an empty map. A private map carrying extra
 * (price) fields is also rewritten sanitized.
 */
export function unitRulesMirrorPatch(
  publicRules: unknown,
  privateRules: unknown,
): Record<string, ConversionRule> | null {
  if (!isPlainMap(publicRules)) return null;
  const mirror = sanitizeConversionRules(publicRules);
  const current = sanitizeConversionRules(privateRules);
  const mirrorKeys = Object.keys(mirror);
  const sameConversion =
    mirrorKeys.length === Object.keys(current).length &&
    mirrorKeys.every(
      (medId) =>
        current[medId] &&
        current[medId].stripsPerBox === mirror[medId].stripsPerBox &&
        current[medId].tabsPerStrip === mirror[medId].tabsPerStrip,
    );
  const privateHasExtraFields =
    isPlainMap(privateRules) &&
    Object.values(privateRules).some(
      (rule) =>
        isPlainMap(rule) &&
        Object.keys(rule).some((k) => k !== 'stripsPerBox' && k !== 'tabsPerStrip'),
    );
  return sameConversion && !privateHasExtraFields ? null : mirror;
}

/** Base tablets for one order line under a resolved rule (2x10 default). */
export function baseTabletsForRule(rule: unknown, unit: string, qty: number): number {
  const r = isPlainMap(rule) ? rule : {};
  const strips = validCount(r.stripsPerBox) ?? 2;
  const tabsPerStrip = validCount(r.tabsPerStrip) ?? 10;
  if (unit === 'box') return qty * strips * tabsPerStrip;
  if (unit === 'strip') return qty * tabsPerStrip;
  return qty;
}
