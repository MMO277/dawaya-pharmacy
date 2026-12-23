/*
 * Join applications + discount codes + local-state hygiene (pure helpers).
 *
 * Real Firestore contracts, shared with main Dawaya:
 *   pharmacyApplications/{id}  applicant creates own pending_review record;
 *                              admin/regional-manager reads + decides in the
 *                              main Dawaya admin (approval provisions the
 *                              partner/pharmacy/role records there, so this
 *                              app must never fake an approval by flipping
 *                              status alone).
 *   commercePromos/{code}      scope = pharmacyId, discountPct 1..30
 *                              (firestore.rules cap), maxUsesPerUser,
 *                              usedCount, active. Main checkout enforces
 *                              exactly these fields — no min-order, expiry
 *                              or per-customer target is enforced there, so
 *                              this app does not offer them as if they work.
 */

export interface JoinFormInput {
  pharmacy: string;
  owner: string;
  phone: string;
  licence: string;
  area: string;
}

export interface JoinReqView {
  id: string;
  pharmacy: string;
  owner: string;
  phone: string;
  licence: string;
  area: string;
  state: 'pending' | 'approved' | 'rejected';
  status: string;
  createdAtIso: string;
}

export function validateJoinForm(form: JoinFormInput): string {
  if (form.pharmacy.trim().length < 2) return 'اكتب اسم الصيدلية.';
  if (form.owner.trim().length < 2) return 'اكتب اسم صاحب الصيدلية.';
  if (form.phone.replace(/\D/g, '').length < 10) return 'اكتب رقم تواصل صحيح.';
  if (form.licence.trim().length < 3) return 'اكتب رقم الرخصة.';
  if (form.area.trim().length < 2) return 'اكتب المنطقة / العنوان.';
  return '';
}

/** Record shape main Dawaya's partnerService submits/reads. No approval
 *  fields: rules reject a create carrying approvedPharmacyId/reviewedByUid. */
export function buildJoinApplication(input: {
  id: string;
  uid: string;
  email: string;
  form: JoinFormInput;
  licenseDocumentUrl: string;
  nowIso: string;
}): Record<string, unknown> {
  const { form } = input;
  return {
    id: input.id,
    applicantUid: input.uid,
    applicantEmail: input.email,
    pharmacyNameAr: form.pharmacy.trim(),
    pharmacyNameEn: '',
    licenseNumber: form.licence.trim(),
    commercialRegNumber: '',
    ownerFullName: form.owner.trim(),
    ownerSyndicateNumber: '',
    ownerNationalIdLast4: '',
    phone: form.phone.trim(),
    whatsapp: form.phone.trim(),
    governorateId: '',
    cityCenter: '',
    districtVillage: '',
    detailedAddressAr: form.area.trim(),
    latitude: null,
    longitude: null,
    workingHoursAr: '',
    is24Hours: false,
    deliveryAvailable: false,
    deliveryRadiusKm: 0,
    deliveryCoverageAreas: [],
    licenseDocumentUrl: input.licenseDocumentUrl,
    requestedModel: 'independent_partner',
    status: 'pending_review',
    verificationHistory: [{
      timestampIso: input.nowIso,
      actorUid: input.uid,
      actorRole: 'pharmacy_owner',
      fromStatus: 'draft',
      toStatus: 'pending_review',
      decisionReasonAr: 'تم إرسال طلب انضمام الصيدلية من تطبيق دوايا صيدليات للمراجعة',
    }],
    source: 'dawaya-pharmacies-app',
    createdAtIso: input.nowIso,
    updatedAtIso: input.nowIso,
  };
}

export function mapJoinApplication(id: string, d: any): JoinReqView {
  const status = String(d?.status || '');
  return {
    id,
    pharmacy: String(d?.pharmacyNameAr || d?.pharmacyNameEn || 'صيدلية بدون اسم'),
    owner: String(d?.ownerFullName || ''),
    phone: String(d?.phone || d?.whatsapp || ''),
    licence: String(d?.licenseNumber || ''),
    area: String(d?.detailedAddressAr || d?.districtVillage || d?.cityCenter || ''),
    state: status === 'approved' ? 'approved'
      : ['rejected', 'suspended', 'archived'].includes(status) ? 'rejected'
      : 'pending',
    status,
    createdAtIso: String(d?.createdAtIso || ''),
  };
}

export interface DiscountView {
  code: string;
  pct: number;
  maxUses: number;
  used: number;
  active: boolean;
}

export const PROMO_MAX_PCT = 30; // firestore.rules cap for pharmacy promos

export function normalizePromoCode(raw: string): string {
  const code = String(raw || '').trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9_-]{2,31}$/.test(code) ? code : '';
}

export function validatePromo(input: { code: string; pct: number; maxUses: number }): string {
  if (!normalizePromoCode(input.code)) {
    return 'الكود لازم يكون 3–32 حرف/رقم إنجليزي (ممكن - أو _) ويبدأ بحرف أو رقم.';
  }
  if (!Number.isFinite(input.pct) || input.pct < 1 || input.pct > PROMO_MAX_PCT) {
    return `نسبة الخصم لازم تكون من 1 لـ ${PROMO_MAX_PCT}% (حد قواعد الأمان).`;
  }
  if (!Number.isFinite(input.maxUses) || input.maxUses < 1 || input.maxUses > 1000) {
    return 'أقصى استخدام لكل عميل لازم يكون من 1 لـ 1000.';
  }
  return '';
}

export function buildPromoDoc(input: {
  code: string;
  pharmacyId: string;
  ownerLabel: string;
  pct: number;
  maxUses: number;
  now: number;
}): Record<string, unknown> {
  return {
    code: normalizePromoCode(input.code),
    scope: input.pharmacyId,
    ownerLabel: input.ownerLabel || '',
    discountPct: Math.round(input.pct),
    maxUsesPerUser: Math.round(input.maxUses),
    usedCount: 0,
    active: true,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export function mapPromo(id: string, d: any): DiscountView {
  return {
    code: String(d?.code || id),
    pct: Number(d?.discountPct || 0),
    maxUses: Number(d?.maxUsesPerUser || 0),
    used: Number(d?.usedCount || 0),
    active: d?.active === true,
  };
}

/** Remove every dp-* key (this app's local state) and nothing else.
 *  Firebase auth persistence keys are not dp-*; signOut handles those. */
export function clearDpLocalStorage(storage: {
  length: number;
  key: (i: number) => string | null;
  removeItem: (k: string) => void;
}): string[] {
  const removed: string[] = [];
  for (let i = storage.length - 1; i >= 0; i--) {
    const k = storage.key(i);
    if (k && k.startsWith('dp-')) {
      storage.removeItem(k);
      removed.push(k);
    }
  }
  return removed;
}

/** Origins the enforced CSP connect-src allows (public/_headers).
 *  A pharmacy-entered linking URL outside this list cannot be fetched
 *  from the browser at all — the UI must say so instead of reporting a
 *  misleading network/CORS failure. Server-side testing is the fix. */
export const CSP_CONNECT_ORIGINS = [
  'https://dawaya.online',
  'https://firestore.googleapis.com',
  'https://identitytoolkit.googleapis.com',
  'https://securetoken.googleapis.com',
  'https://www.googleapis.com',
  'https://apis.google.com',
  'https://oauth2.googleapis.com',
] as const;

export function isCspAllowedConnectUrl(raw: string): boolean {
  try {
    return (CSP_CONNECT_ORIGINS as readonly string[]).includes(new URL(raw).origin);
  } catch {
    return false;
  }
}
