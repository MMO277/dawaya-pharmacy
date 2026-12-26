/**
 * Cost-price separation (2026-12-26).
 *
 * Purchase cost (costPrice / cost / netUnitCostEgp) must never ride in
 * commercePharmacyPrivate/{pharmacyId}.inventories: that document is
 * readable by every member of the pharmacy (pharmacist and employee
 * included) and Firestore rules cannot redact one field inside a map.
 * Costs live in commercePharmacyCostPrivate/{pharmacyId}.costs, whose
 * rules allow only the pharmacy's own owner/manager (strict) — not
 * pharmacist, employee, courier, patient or platform admin.
 *
 * Clients therefore split on every inventory write (stripped
 * inventories + costs in the same batch) and only an owner/manager
 * screen merges costs back for display/reports. Staff screens never
 * request the cost document at all.
 */

export const COL_PHARMACY_COST_PRIVATE = 'commercePharmacyCostPrivate';

export const COST_KEYS = ['costPrice', 'cost', 'netUnitCostEgp'] as const;

export type PharmacyCostEntry = Partial<Record<(typeof COST_KEYS)[number], number>>;
export type PharmacyCosts = Record<string, PharmacyCostEntry>;

const isMap = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** A sane cost value: finite, non-negative, bounded like sheet prices. */
export function saneCostValue(v: unknown): number | null {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1000000) return null;
  return Math.round(n * 100) / 100;
}

/** Cost fields of one inventory entry, sanitized; {} when none. */
export function extractCostEntry(entry: unknown): PharmacyCostEntry {
  if (!isMap(entry)) return {};
  return Object.fromEntries(
    COST_KEYS
      .filter((key) => key in entry)
      .map((key) => [key, saneCostValue(entry[key])] as const)
      .filter(([, v]) => v !== null),
  ) as PharmacyCostEntry;
}

export function hasCostKeys(entry: unknown): boolean {
  return isMap(entry) && COST_KEYS.some((k) => k in entry);
}

/** Copy of an inventory entry with every cost key removed. */
export function stripCostKeys<T extends Record<string, unknown>>(entry: T): T {
  if (!isMap(entry)) return entry;
  const out: Record<string, unknown> = { ...entry };
  for (const key of COST_KEYS) delete out[key];
  return out as T;
}

/**
 * Split an inventories map into the staff-readable map (no cost keys)
 * and the owner/manager-only costs map. Entries without a sane cost
 * contribute nothing to costs, so a staff write can never invent one.
 */
export function splitInventoriesCost<T extends Record<string, unknown>>(
  inventories: Record<string, T> | null | undefined,
): { inventories: Record<string, T>; costs: PharmacyCosts; hadLegacyCost: boolean } {
  let hadLegacyCost = false;
  const strippedEntries: Array<[string, T]> = [];
  const costEntries: Array<[string, PharmacyCostEntry]> = [];
  for (const [medId, entry] of Object.entries(inventories || {})) {
    if (!isMap(entry)) {
      strippedEntries.push([medId, entry]);
      continue;
    }
    if (hasCostKeys(entry)) hadLegacyCost = true;
    const cost = extractCostEntry(entry);
    if (Object.keys(cost).length) costEntries.push([medId, cost]);
    strippedEntries.push([medId, stripCostKeys(entry)]);
  }
  return {
    inventories: Object.fromEntries(strippedEntries) as Record<string, T>,
    costs: Object.fromEntries(costEntries) as PharmacyCosts,
    hadLegacyCost,
  };
}

/**
 * Owner/manager display merge: stripped inventories + costs back into
 * the entry shape the existing screens already render. Any cost key
 * still present on an entry (legacy, pre-scrub) is dropped first so
 * the cost document is the single source of truth once it exists.
 */
export function mergeCostsIntoInventories<T extends Record<string, unknown>>(
  inventories: Record<string, T> | null | undefined,
  costs: PharmacyCosts | null | undefined,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(inventories || {}).map(([medId, entry]) => {
      const baseEntry = isMap(entry) ? stripCostKeys(entry) : entry;
      const cost = isMap(costs?.[medId]) ? extractCostEntry(costs[medId]) : {};
      const merged = (Object.keys(cost).length
        ? { ...(baseEntry as Record<string, unknown>), ...cost }
        : baseEntry) as T;
      return [medId, merged] as const;
    }),
  ) as Record<string, T>;
}

/** Sanitize a costs map read from Firestore (drop junk entries). */
export function sanitizeCosts(raw: unknown): PharmacyCosts {
  if (!isMap(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw)
      .map(([medId, entry]) => [medId, extractCostEntry(entry)] as const)
      .filter(([, cost]) => Object.keys(cost).length),
  ) as PharmacyCosts;
}

/** Only the pharmacy's own owner/manager may see or write costs. */
export function canSeePharmacyCost(role: unknown): boolean {
  return role === 'pharmacy_owner' || role === 'pharmacy_manager';
}
