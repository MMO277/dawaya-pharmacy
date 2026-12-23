/*
 * P0-2: staff-role resolution from trusted sources only.
 *
 * Sources, in order:
 *   1. Firebase custom claims (role / roles[] / admin|owner|super_admin flags)
 *   2. roles/{uid}            — readable only by that user and admins
 *   3. commerceStaffRoles/{email} — one document per person, readable only
 *      by that person and admins (Firestore rules enforce both)
 *
 * commerceConfig/global.roleBindings is deliberately NOT read here: that
 * document is readable by every signed-in user, so it must never carry
 * staff emails/roles. There is also no hardcoded owner email: owner/admin
 * must come from a claim or a protected role document, exactly like the
 * Firestore rules (isAdmin() checks claims + roles/{uid} only), so the UI
 * gate and the server protection can never disagree.
 */

// Platform admin only. chain_owner / regional_manager are known roles
// but are NOT platform admins: this app has no scoped chain/region
// assignment to verify, so they get no access here (fail closed)
// instead of the join-application list with licence/phone data.
export const ADMIN_ROLES = ['owner', 'super_admin', 'admin'];
export const PHARMACY_ROLES = ['pharmacy_owner', 'pharmacy_manager', 'pharmacist', 'pharmacy_employee'];
const SCOPED_ROLES = ['chain_owner', 'regional_manager'];
const KNOWN_ROLES = [...ADMIN_ROLES, ...PHARMACY_ROLES, ...SCOPED_ROLES];
// Main Dawaya rules spell the counter role 'employee'; canonicalize it
// so one matrix (permissions.ts) governs every spelling.
const ROLE_ALIASES: Record<string, string> = { employee: 'pharmacy_employee' };
const canonicalRole = (v: unknown): string => {
  const r = clean(v);
  return ROLE_ALIASES[r] || r;
};
// When several trusted claims are present, the most privileged known
// role wins regardless of array order (claims are server-issued).
const ROLE_RANK: Record<string, number> = {
  owner: 90, super_admin: 80, admin: 70,
  pharmacy_owner: 60, pharmacy_manager: 50, pharmacist: 40,
  pharmacy_employee: 30, chain_owner: 20, regional_manager: 10,
};

export interface RoleDocData {
  role?: unknown;
  pharmacyId?: unknown;
  email?: unknown;
  uid?: unknown;
  active?: unknown;
}

export interface ResolvedStaffRole {
  role: string;
  pharmacyId: string;
}

const clean = (v: unknown): string => String(v ?? '').trim().toLowerCase();
const cleanId = (v: unknown): string => String(v ?? '').trim();

export function resolveStaffRole(input: {
  uid: string;
  email: string;
  emailVerified?: boolean;
  claims?: Record<string, unknown> | null;
  roleDoc?: RoleDocData | null;
  staffDoc?: RoleDocData | null;
}): ResolvedStaffRole {
  // An explicitly deactivated roles/{uid} document is a revocation: it
  // wins over stale claims and email bindings, fail closed.
  if (input.roleDoc && input.roleDoc.active === false) {
    return { role: '', pharmacyId: '' };
  }
  const email = clean(input.email);
  const claims = input.claims || {};
  const claimRoles = [
    claims.role,
    ...(Array.isArray(claims.roles) ? claims.roles : []),
    claims.admin === true ? 'admin' : '',
    claims.owner === true ? 'owner' : '',
    claims.super_admin === true ? 'super_admin' : '',
  ]
    .map(canonicalRole)
    .filter(Boolean);

  let role = claimRoles
    .filter((r) => KNOWN_ROLES.includes(r))
    .sort((a, b) => (ROLE_RANK[b] || 0) - (ROLE_RANK[a] || 0))[0] || '';
  let pharmacyId = cleanId(claims.pharmacyId);

  // roles/{uid}: the same document the Firestore rules trust.
  const roleDoc = input.roleDoc;
  if (roleDoc && roleDoc.active !== false) {
    const docRole = canonicalRole(roleDoc.role);
    if (KNOWN_ROLES.includes(docRole)) role = docRole;
    if (cleanId(roleDoc.pharmacyId)) pharmacyId = cleanId(roleDoc.pharmacyId);
  }

  // commerceStaffRoles/{email}: pharmacy assignment for staff who were bound
  // by email before they had a roles/{uid} document. It can grant a pharmacy
  // role/assignment, but it can never downgrade or replace an admin role
  // that came from claims/roles/{uid}, and a document naming a different
  // person (email/uid mismatch) or marked inactive is ignored entirely.
  const staff = input.staffDoc;
  // Email-keyed binding only for a verified email: an unverified
  // address must never inherit a pharmacy assignment by name alone.
  if (staff && staff.active !== false && input.emailVerified === true) {
    const staffEmail = clean(staff.email);
    const staffUid = cleanId(staff.uid);
    const belongsToUser =
      (!staffEmail || (email !== '' && staffEmail === email)) &&
      (!staffUid || staffUid === input.uid);
    if (belongsToUser) {
      const staffRole = canonicalRole(staff.role);
      const staffPharmacyId = cleanId(staff.pharmacyId);
      if (!ADMIN_ROLES.includes(role)) {
        if (KNOWN_ROLES.includes(staffRole) && !ADMIN_ROLES.includes(staffRole)) {
          role = staffRole;
        } else if (!role && staffPharmacyId) {
          // Bound to a pharmacy but no explicit role: least privilege.
          // The old default (pharmacy_owner) handed payment/linking
          // powers to anyone an admin bound by email without a role.
          role = 'pharmacy_employee';
        }
        // Never let the email binding re-point an account that claims /
        // roles/{uid} already bound to a different pharmacy.
        if (staffPharmacyId && (!pharmacyId || pharmacyId === staffPharmacyId)) {
          pharmacyId = staffPharmacyId;
        } else if (staffPharmacyId && pharmacyId !== staffPharmacyId && !ADMIN_ROLES.includes(role)) {
          role = '';
          pharmacyId = '';
        }
      } else if (!pharmacyId && staffPharmacyId) {
        pharmacyId = staffPharmacyId;
      }
    }
  }

  return { role, pharmacyId };
}
