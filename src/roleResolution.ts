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

export const ADMIN_ROLES = ['owner', 'super_admin', 'admin', 'chain_owner', 'regional_manager'];
export const PHARMACY_ROLES = ['pharmacy_owner', 'pharmacist', 'pharmacy_manager', 'pharmacy_employee'];
const KNOWN_ROLES = [...ADMIN_ROLES, ...PHARMACY_ROLES];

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
  claims?: Record<string, unknown> | null;
  roleDoc?: RoleDocData | null;
  staffDoc?: RoleDocData | null;
}): ResolvedStaffRole {
  const email = clean(input.email);
  const claims = input.claims || {};
  const claimRoles = [
    claims.role,
    ...(Array.isArray(claims.roles) ? claims.roles : []),
    claims.admin === true ? 'admin' : '',
    claims.owner === true ? 'owner' : '',
    claims.super_admin === true ? 'super_admin' : '',
  ]
    .map(clean)
    .filter(Boolean);

  let role = claimRoles.find((r) => KNOWN_ROLES.includes(r)) || '';
  let pharmacyId = cleanId(claims.pharmacyId);

  // roles/{uid}: the same document the Firestore rules trust.
  const roleDoc = input.roleDoc;
  if (roleDoc && roleDoc.active !== false) {
    const docRole = clean(roleDoc.role);
    if (KNOWN_ROLES.includes(docRole)) role = docRole;
    if (cleanId(roleDoc.pharmacyId)) pharmacyId = cleanId(roleDoc.pharmacyId);
  }

  // commerceStaffRoles/{email}: pharmacy assignment for staff who were bound
  // by email before they had a roles/{uid} document. It can grant a pharmacy
  // role/assignment, but it can never downgrade or replace an admin role
  // that came from claims/roles/{uid}, and a document naming a different
  // person (email/uid mismatch) or marked inactive is ignored entirely.
  const staff = input.staffDoc;
  if (staff && staff.active !== false) {
    const staffEmail = clean(staff.email);
    const staffUid = cleanId(staff.uid);
    const belongsToUser =
      (!staffEmail || (email !== '' && staffEmail === email)) &&
      (!staffUid || staffUid === input.uid);
    if (belongsToUser) {
      const staffRole = clean(staff.role);
      const staffPharmacyId = cleanId(staff.pharmacyId);
      if (!ADMIN_ROLES.includes(role)) {
        if (KNOWN_ROLES.includes(staffRole) && !ADMIN_ROLES.includes(staffRole)) {
          role = staffRole;
        } else if (!role && staffPharmacyId) {
          role = 'pharmacy_owner';
        }
        if (staffPharmacyId) pharmacyId = staffPharmacyId;
      } else if (!pharmacyId && staffPharmacyId) {
        pharmacyId = staffPharmacyId;
      }
    }
  }

  return { role, pharmacyId };
}
