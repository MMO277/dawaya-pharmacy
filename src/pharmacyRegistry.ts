/*
 * DAWAYA P1 — canonical pharmacy registry helpers (pure, unit-tested).
 *
 * One pharmacy = one canonical id, shared by every registry document:
 *   partners/{id}                 public partner profile (main Dawaya)
 *   pharmacies/{id}               approved pharmacy record (owner/license)
 *   commercePharmacies/{id}       public commerce profile (orders tenant)
 *   commercePharmacyPrivate/{id}  private inventory/ledger (same id)
 *   roles/{uid}.pharmacyId        staff binding points at the same id
 *   commerceStaffRoles/{email}.pharmacyId  same id
 * Legacy ids are never rewritten; a legacy record is linked by stamping
 * canonicalPharmacyId + source fields, not by renaming documents that
 * orders/inventory already reference.
 */

export type OperatingStatus = 'open' | 'busy' | 'closed';

export const OPERATING_STATUSES: OperatingStatus[] = ['open', 'busy', 'closed'];

export function isOperatingStatus(v: unknown): v is OperatingStatus {
  return v === 'open' || v === 'busy' || v === 'closed';
}

/** Canonical id minted at application approval: deterministic per application,
 *  so re-approving the same application can never mint a second pharmacy. */
export function canonicalPharmacyIdForApplication(applicationId: string): string {
  const clean = String(applicationId || '').trim();
  if (!clean) throw new Error('MISSING_APPLICATION_ID');
  // Matches existing approval code: `pharm_${applicationId}`.
  return clean.startsWith('pharm_pharm_') ? clean : `pharm_${clean}`;
}

export interface RegistryRecordLike {
  id?: string;
  canonicalPharmacyId?: string;
  pharmacyId?: string;
  partnerId?: string;
  approvedPharmacyId?: string;
  licenseNumber?: string;
  applicantUid?: string;
  ownerUid?: string;
  status?: string;
}

/** Resolve the canonical id a record belongs to, preferring explicit stamps
 *  over the document id. Returns '' when nothing identifies the pharmacy. */
export function resolveCanonicalPharmacyId(rec: RegistryRecordLike | null | undefined): string {
  if (!rec) return '';
  for (const v of [rec.canonicalPharmacyId, rec.approvedPharmacyId, rec.pharmacyId, rec.partnerId, rec.id]) {
    const s = String(v || '').trim();
    if (s) return s;
  }
  return '';
}

const normLicense = (v: unknown) => String(v || '').trim().toLowerCase().replace(/[\s-]/g, '');

export interface DuplicateApplication {
  id: string;
  reason: 'same-applicant-pending' | 'same-license-pending' | 'already-approved';
}

/**
 * A new join application is a duplicate when the same applicant already has
 * one pending, the same license is already pending under anyone, or the
 * applicant/license was already approved (they should sign in, not re-apply).
 * Rejected applications never block a fresh attempt.
 */
export function findDuplicateApplication(
  candidate: { applicantUid: string; licenseNumber: string },
  existing: RegistryRecordLike[],
): DuplicateApplication | null {
  const uid = String(candidate.applicantUid || '').trim();
  const lic = normLicense(candidate.licenseNumber);
  for (const app of existing || []) {
    const status = String(app.status || '');
    if (status === 'approved' && ((uid && app.applicantUid === uid) || (lic && normLicense(app.licenseNumber) === lic))) {
      return { id: String(app.id || ''), reason: 'already-approved' };
    }
    if (status !== 'pending_review' && status !== 'draft') continue;
    if (uid && app.applicantUid === uid) return { id: String(app.id || ''), reason: 'same-applicant-pending' };
    if (lic && normLicense(app.licenseNumber) === lic) return { id: String(app.id || ''), reason: 'same-license-pending' };
  }
  return null;
}

/** Fields a pharmacy may sync about itself. Verification/partnership/identity
 *  fields are admin-owned and deliberately absent: profile sync must never
 *  let a pharmacy verify or activate itself. */
export const PHARMACY_SELF_SYNC_FIELDS = ['operatingStatus', 'prepMinutes', 'updatedAt'] as const;

export function buildOperatingStatusPatch(
  status: OperatingStatus,
  prepMinutes: number,
  now: number,
): { operatingStatus: OperatingStatus; prepMinutes: number; updatedAt: number } {
  if (!isOperatingStatus(status)) throw new Error('INVALID_OPERATING_STATUS');
  const prep = Number.isFinite(prepMinutes) ? Math.min(240, Math.max(0, Math.round(prepMinutes))) : 20;
  return { operatingStatus: status, prepMinutes: prep, updatedAt: now };
}

/**
 * Decide whether a remote operating-status value should replace the local
 * one. Remote wins only when it is valid and at least as new as the last
 * local change, so a stale snapshot cannot flip a pharmacy back open.
 */
export function shouldApplyRemoteOperatingStatus(
  remote: { operatingStatus?: unknown; updatedAt?: unknown } | null | undefined,
  lastLocalChangeAt: number,
): OperatingStatus | null {
  if (!remote || !isOperatingStatus(remote.operatingStatus)) return null;
  const at = Number(remote.updatedAt || 0);
  if (Number.isFinite(at) && at > 0 && at < lastLocalChangeAt) return null;
  return remote.operatingStatus;
}

export interface OperatingStatusSnapshotResolution {
  /** Status to apply, or null to keep the current local status. */
  status: OperatingStatus | null;
  /** True once a server answer settles the state (no eternal loading). */
  known: boolean;
}

/**
 * Resolve one commercePharmacies snapshot into UI state.
 *
 * A pharmacy document that exists on the server but has no valid
 * operatingStatus yet (freshly provisioned / trial pharmacy) is CLOSED
 * and KNOWN once the snapshot is server-confirmed: fail closed, and the
 * owner can immediately pick open/busy/closed, which writes the field.
 * Before this, "known" required the field to already exist while the
 * only button that writes it stayed disabled until known — a deadlock
 * that left the app on "بنحمّل حالة التشغيل…" forever.
 *
 * A cache-only snapshot never settles a missing/invalid status (the
 * server may hold a real one), and a missing document stays unknown.
 * A valid-but-stale remote value keeps the newer local status but is
 * still known.
 */
export function resolveOperatingStatusSnapshot(
  snap: { exists: boolean; fromCache: boolean; data?: { operatingStatus?: unknown; updatedAt?: unknown } | null },
  lastLocalChangeAt: number,
): OperatingStatusSnapshotResolution {
  const remote = shouldApplyRemoteOperatingStatus(snap.data, lastLocalChangeAt);
  if (remote) return { status: remote, known: true };
  if (isOperatingStatus(snap.data?.operatingStatus)) return { status: null, known: true };
  if (snap.exists && !snap.fromCache) {
    // Server-confirmed document without a usable status. If the owner
    // just saved one locally, keep that newer choice; otherwise closed.
    return { status: lastLocalChangeAt > 0 ? null : 'closed', known: true };
  }
  return { status: null, known: false };
}
