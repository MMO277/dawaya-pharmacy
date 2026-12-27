/**
 * Bounds for live order / Rx listeners and periodic commerce sync.
 *
 * Why: an unbounded onSnapshot over commerceOrders / commerceRxThreads reads
 * (and bills) the whole history of a patient or pharmacy on every open, and
 * keeps every private conversation document in memory on that device. The
 * working screens only need (a) everything still active, however old, and
 * (b) a recent window for history/reports. Anything older than the window
 * stays in Firestore and is not pulled live; it is never deleted by this.
 *
 * Query shape (per scope field: patientUid / pharmacyId / courierUid):
 *   active:  where(scope == x) + where(status in ACTIVE) + limit(ACTIVE_LIMIT)
 *            Equality/in only, so Firestore serves it with a zigzag merge and
 *            no composite index has to exist first.
 *   recent:  where(scope == x) + where(updatedAt >= cutoff)
 *            + orderBy(updatedAt desc) + limit(RECENT_LIMIT)
 *            This one needs the composite indexes declared in
 *            firestore.indexes.json. Until they are deployed Firestore
 *            answers failed-precondition; callers then fall back ONCE to the
 *            previous scope-only query so no screen goes blank, and the
 *            bound applies automatically once the index exists.
 *
 * Privacy: these bounds never widen a scope. Owner/admin get no
 * whole-collection order/Rx/order-chat listener at all: order chat lives
 * in commerceOrderChats (never on the courier-readable order document)
 * and the Rx thread carries messages + the prescription image, and
 * Firestore rules deny admin/courier reads of both. An admin who is also
 * a patient or bound to a pharmacy still gets exactly those scoped
 * listeners.
 */

export const ORDER_ACTIVE_LISTENER_LIMIT = 200;
export const ORDER_RECENT_LISTENER_LIMIT = 300;
export const RX_ACTIVE_LISTENER_LIMIT = 200;
export const RX_RECENT_LISTENER_LIMIT = 200;

/** Live history window for orders and Rx threads: 180 days. */
export const ORDER_RX_LISTENER_WINDOW_MS = 180 * 24 * 60 * 60 * 1000;

/** Rx statuses that still need a pharmacist/patient answer. */
export const ACTIVE_RX_STATUSES = ['waiting_pharmacist', 'quoted'] as const;

export function listenerWindowCutoff(now: number): number {
  const base = Number.isFinite(now) && now > 0 ? now : Date.now();
  return base - ORDER_RX_LISTENER_WINDOW_MS;
}

/**
 * True only for the "composite index does not exist yet" failure, which is
 * the one case where falling back to the old scope-only query is safe.
 * Permission errors must never fall back: a denied query stays denied.
 */
export function isMissingIndexError(error: unknown): boolean {
  const code = String((error as { code?: unknown } | null)?.code || '');
  const message = String((error as { message?: unknown } | null)?.message || '');
  if (code.includes('permission') || code.includes('unauthenticated')) return false;
  return (
    code.includes('failed-precondition') ||
    /requires an index|index.*(not|missing|building)/i.test(message)
  );
}

/**
 * Union of the per-query result sets one subscription maintains. A document
 * that leaves the active query (e.g. delivered) but is still in the recent
 * window must survive, so removal is decided by membership across ALL query
 * sets, never by a single query's docChanges.
 */
export function unionListenerDocs<T extends { id: string }>(
  sets: Iterable<ReadonlyMap<string, T>>
): T[] {
  const byId = new Map<string, T>();
  for (const set of sets) {
    for (const [id, doc] of set) {
      if (id && doc) byId.set(id, doc);
    }
  }
  return Array.from(byId.values());
}

/** Periodic sync runs only while the tab is actually visible. */
export function shouldRunPeriodicSync(
  visibilityState: string | undefined | null
): boolean {
  return visibilityState !== 'hidden';
}

/** Remote order statuses that still belong to a pharmacy's working list. */
export const ACTIVE_REMOTE_ORDER_STATUSES = [
  'pending', 'new', 'seen', 'awaiting_customer', 'accepted',
  'ready', 'partial_ready', 'preparing', 'picked_up', 'delivery',
  // Failed delivery still needs pharmacy follow-up (stock back, fee
  // liability review), so it stays on the working list however old.
  'failed_delivery', 'delivery_failed', 'not_received',
] as const;
