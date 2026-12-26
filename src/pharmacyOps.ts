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
export interface SignOutResult { nativeFailed: boolean; localClearFailed: boolean }

/** Sign out without faking success: the web session must actually be
 *  gone (web signOut resolved AND no current user remains) or this
 *  throws and the caller must keep the signed-in UI. A native-only or
 *  local-storage failure is reported in the result so the UI can warn
 *  instead of silently claiming a clean logout. */
export async function performSignOut(deps: {
  isNative: boolean;
  nativeSignOut: () => Promise<unknown>;
  webSignOut: () => Promise<unknown>;
  currentUser: () => unknown;
  clearLocal: () => void;
}): Promise<SignOutResult> {
  let nativeFailed = false;
  if (deps.isNative) {
    try { await deps.nativeSignOut(); } catch { nativeFailed = true; }
  }
  await deps.webSignOut();
  if (deps.currentUser()) throw new Error('sign-out-session-remains');
  let localClearFailed = false;
  try { deps.clearLocal(); } catch { localClearFailed = true; }
  return { nativeFailed, localClearFailed };
}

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

/* ---- Rx chat (commerceRxThreads.messages) ---- */

export const CHAT_MAX_CHARS = 1000;
export const CHAT_MIN_INTERVAL_MS = 3000;
export const CHAT_MAX_MESSAGES = 500;

export interface RxChatMessage {
  id: string;
  sender: 'patient' | 'pharmacist';
  text: string;
  time: string;
  sentAt: number;
}

export function validateChatText(raw: string): string {
  const text = String(raw || '').trim();
  if (!text) return 'اكتب الرسالة الأول.';
  if (text.length > CHAT_MAX_CHARS) return `الرسالة طويلة — أقصى حد ${CHAT_MAX_CHARS} حرف.`;
  return '';
}

/** Append-only plan for a pharmacist reply inside a transaction: the
 *  existing array is preserved verbatim (no rewrite/delete of patient
 *  messages), the pharmacy binding must match, and the anti-spam
 *  interval is checked against the last pharmacist message in the
 *  cloud copy, not just local state. Throws Error with a stable code. */
export function planRxReply(input: {
  thread: Record<string, any> | null;
  expectedPharmacyId: string;
  text: string;
  now: number;
  messageId: string;
}): { messages: RxChatMessage[]; updatedAt: number; pharmacistLastReplyAt: number } {
  const { thread, expectedPharmacyId, now } = input;
  if (!thread) throw new Error('rx-not-found');
  if (!expectedPharmacyId || String(thread.pharmacyId || '') !== expectedPharmacyId) {
    throw new Error('rx-other-pharmacy');
  }
  const invalid = validateChatText(input.text);
  if (invalid) throw new Error('rx-invalid-text');
  const existing: any[] = Array.isArray(thread.messages) ? thread.messages : [];
  if (existing.length >= CHAT_MAX_MESSAGES) throw new Error('rx-thread-full');
  const lastPharmacistAt = existing.reduce(
    (max, m) => (m?.sender === 'pharmacist' ? Math.max(max, Number(m?.sentAt || 0)) : max),
    0,
  );
  if (lastPharmacistAt && now - lastPharmacistAt < CHAT_MIN_INTERVAL_MS) {
    throw new Error('rx-too-fast');
  }
  const message: RxChatMessage = {
    id: input.messageId,
    sender: 'pharmacist',
    text: input.text.trim(),
    time: 'الآن',
    sentAt: now,
  };
  return {
    messages: [...existing, message],
    // updatedAt is the retention activity stamp: the server cleanup
    // purges thread content 24h after the last activity, so every
    // reply slides the deletion deadline.
    updatedAt: now,
    pharmacistLastReplyAt: now,
  };
}

/* ---- Rx quote (تسعيرة الروشتة من غير طلب) ----
 * Schema is owned by main Dawaya firestore.rules
 * (commerceRxThreads/{rxId}): pharmacy_owner / pharmacy_manager /
 * pharmacist may, while status is 'waiting_pharmacist' or 'quoted',
 * write exactly {messages, status, quotedTotalEgp, items, updatedAt,
 * pharmacistLastReplyAt, pharmacistReadAt, retentionExpiresAt}, with
 * quotedTotalEgp a number 0..1,000,000 and status moving only within
 * waiting_pharmacist <-> quoted. The patient then approves
 * (quoted -> approved) from the patient app. Employee is view-only
 * and may not write at all; platform owner/admin cannot read the
 * thread. A quote is not an order and not a payment. */

export const RX_QUOTE_MAX_EGP = 1000000; // firestore.rules cap
export const RX_QUOTE_NOTE_MAX_CHARS = 500;
export const RX_RETENTION_MS = 24 * 60 * 60 * 1000;

/** Parse an EGP total typed on a phone: Latin or Arabic-Indic digits,
 *  '.' or ',' or '٫' as the decimal mark, thousands separators allowed.
 *  Returns null for anything else (signs, exponents, letters, empty). */
export function parseRxQuoteTotal(raw: string): number | null {
  let s = String(raw || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/٬/g, '')
    .replace(/٫/g, '.')
    .replace(/\s+/g, '');
  if (!s) return null;
  if (s.includes('.') && s.includes(',')) {
    s = s.replace(/,/g, '');
  } else if (s.includes(',')) {
    // 1,250 = thousands; 12,5 = decimal comma.
    s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Arabic validation error for the quote form, '' when valid. */
export function validateRxQuote(rawTotal: string, note: string): string {
  const total = parseRxQuoteTotal(rawTotal);
  if (total === null) return 'اكتب إجمالي التسعيرة بالجنيه أرقام بس، زي 250 أو 250.50.';
  if (total <= 0) return 'إجمالي التسعيرة لازم يكون أكبر من صفر.';
  if (total > RX_QUOTE_MAX_EGP) {
    return `إجمالي التسعيرة أكبر من الحد المسموح (${RX_QUOTE_MAX_EGP.toLocaleString('ar-EG')} ج.م).`;
  }
  if (Math.round(total * 100) !== total * 100 && Math.abs(total * 100 - Math.round(total * 100)) > 1e-9) {
    return 'إجمالي التسعيرة يقبل قرشين بس بعد العلامة العشرية.';
  }
  if (String(note || '').trim().length > RX_QUOTE_NOTE_MAX_CHARS) {
    return `ملاحظة التسعيرة طويلة — أقصى حد ${RX_QUOTE_NOTE_MAX_CHARS} حرف.`;
  }
  return '';
}

export function rxQuoteMessageText(totalEgp: number, note: string): string {
  const total = totalEgp.toLocaleString('ar-EG', { maximumFractionDigits: 2 });
  const cleanNote = String(note || '').trim();
  return `تسعيرة الروشتة: ${total} ج.م.`
    + (cleanNote ? `\nملاحظة: ${cleanNote}` : '')
    + '\nدي تسعيرة بس، مش طلب ولا دفع. لو موافق اضغط «موافق على التسعيرة» في المحادثة.';
}

/** Transaction plan for sending/revising a quote: appends exactly one
 *  pharmacist message and sets the official quotedTotalEgp + status
 *  'quoted' in the same commit, so the patient never sees a message
 *  without the official total (or a total without the message).
 *  Re-quoting is allowed only before approval: once the patient has
 *  approved, rules forbid changing quotedTotalEgp, so this fails
 *  closed instead of attempting a write that would be denied.
 *  Throws Error with a stable code. */
export function planRxQuote(input: {
  thread: Record<string, any> | null;
  expectedPharmacyId: string;
  totalEgp: number;
  note: string;
  now: number;
  messageId: string;
}): {
  messages: RxChatMessage[];
  status: 'quoted';
  quotedTotalEgp: number;
  updatedAt: number;
  pharmacistLastReplyAt: number;
  retentionExpiresAt: number;
} {
  const { thread, now } = input;
  if (!thread) throw new Error('rx-not-found');
  const total = input.totalEgp;
  if (!Number.isFinite(total) || total <= 0 || total > RX_QUOTE_MAX_EGP
      || Math.abs(total * 100 - Math.round(total * 100)) > 1e-9) {
    throw new Error('rx-invalid-quote');
  }
  if (String(input.note || '').trim().length > RX_QUOTE_NOTE_MAX_CHARS) {
    throw new Error('rx-invalid-quote');
  }
  const status = String(thread.status || '');
  if (status === 'approved') throw new Error('rx-already-approved');
  if (status !== 'waiting_pharmacist' && status !== 'quoted') {
    throw new Error('rx-not-quotable');
  }
  // Reuse the reply planner: pharmacy binding, append-only history,
  // message cap and anti-spam interval all stay identical to chat.
  const reply = planRxReply({
    thread,
    expectedPharmacyId: input.expectedPharmacyId,
    text: rxQuoteMessageText(total, input.note),
    now,
    messageId: input.messageId,
  });
  return {
    messages: reply.messages,
    status: 'quoted',
    quotedTotalEgp: Math.round(total * 100) / 100,
    updatedAt: now,
    pharmacistLastReplyAt: now,
    // Content auto-deletes 24h after the last message. Rules only let
    // this move forward (max ~25h out) alongside an appended message,
    // so never shorten an existing later expiry.
    retentionExpiresAt: Math.max(Number(thread.retentionExpiresAt || 0), now + RX_RETENTION_MS),
  };
}

/** Unread = a patient message newer than the pharmacy's read stamp. */
export function rxUnreadCount(thread: Record<string, any>): number {
  const readAt = Number(thread?.pharmacistReadAt || 0);
  const messages: any[] = Array.isArray(thread?.messages) ? thread.messages : [];
  return messages.filter(
    (m) => m?.sender !== 'pharmacist' && Number(m?.sentAt || 0) > readAt,
  ).length;
}

/* ---- Inventory sheet (commercePharmacyPrivate.inventories) ---- */

export interface SheetRow {
  name: string;
  ingredient: string;
  price: number;
  qty: number;
}

export const SHEET_MAX_ROWS = 500;

export function parseInventorySheet(raw: string): { rows: SheetRow[]; error: string } {
  const lines = String(raw || '').trim().split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return { rows: [], error: 'الشيت فاضي أو ناقص صفوف.' };
  if (lines.length - 1 > SHEET_MAX_ROWS) {
    return { rows: [], error: `الشيت أكبر من ${SHEET_MAX_ROWS} صف — قسّمه على دفعات.` };
  }
  const sep = lines[0].includes('\t') ? '\t' : ',';
  const rows: SheetRow[] = [];
  for (const line of lines.slice(1)) {
    const [name = '', ingredient = '', price = '', qty = ''] = line.split(sep).map((s) => s.trim());
    if (!name) continue;
    const priceNum = Number(price);
    const qtyNum = Number(qty);
    if (name.length > 160 || ingredient.length > 160) {
      return { rows: [], error: `اسم أو مادة فعالة طويلة زيادة في صف «${name.slice(0, 40)}».` };
    }
    if (!Number.isFinite(priceNum) || priceNum <= 0 || priceNum > 1000000) {
      return { rows: [], error: `سعر غير صالح لصنف «${name}» — لازم رقم أكبر من صفر.` };
    }
    if (!Number.isFinite(qtyNum) || qtyNum < 0 || qtyNum > 1000000 || Math.round(qtyNum) !== qtyNum) {
      return { rows: [], error: `كمية غير صالحة لصنف «${name}» — لازم عدد صحيح صفر أو أكبر.` };
    }
    rows.push({ name, ingredient, price: priceNum, qty: qtyNum });
  }
  if (!rows.length) return { rows: [], error: 'الشيت مفيهوش صفوف صالحة.' };
  return { rows, error: '' };
}

const normName = (v: string) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Match sheet rows to EXISTING inventory entries only. A row that does
 *  not match a catalogue-bound medId already in this pharmacy's
 *  inventory is reported unmatched and never applied: inventing a
 *  sheet-local id would create orphan stock the patient app and the
 *  trusted accept endpoint cannot sell. */
export function matchSheetRows(
  rows: SheetRow[],
  items: Array<{ id: string; name: string }>,
): { matched: Array<SheetRow & { medId: string }>; unmatched: SheetRow[]; duplicateMedIds: string[] } {
  const byName = new Map<string, string>();
  for (const item of items) {
    const key = normName(item.name);
    if (key && !byName.has(key)) byName.set(key, item.id);
  }
  const matched: Array<SheetRow & { medId: string }> = [];
  const unmatched: SheetRow[] = [];
  const seen = new Set<string>();
  const duplicateMedIds: string[] = [];
  for (const row of rows) {
    const medId = byName.get(normName(row.name));
    if (!medId) { unmatched.push(row); continue; }
    if (seen.has(medId)) { duplicateMedIds.push(medId); continue; }
    seen.add(medId);
    matched.push({ ...row, medId });
  }
  return { matched, unmatched, duplicateMedIds };
}

/** Merge one matched sheet row into the stored inventory entry,
 *  preserving every field the sheet does not own (shelfUnits,
 *  expiry, barcode, rxOnly, thresholds...) EXCEPT purchase cost:
 *  costPrice/cost/netUnitCostEgp live in commercePharmacyCostPrivate
 *  (owner/manager only) and must never be written back into the
 *  member-readable private document. The sheet-apply transaction
 *  moves any legacy cost values into the cost document atomically. */
export function mergeInventoryEntry(
  existing: Record<string, any> | undefined,
  row: SheetRow & { medId: string },
  now: number,
): Record<string, any> {
  const cur = existing && typeof existing === 'object' ? existing : {};
  const { costPrice: _c1, cost: _c2, netUnitCostEgp: _c3, ...rest } = cur;
  return {
    ...rest,
    medName: row.name,
    ingredient: row.ingredient || cur.ingredient || '',
    boxPrice: row.price,
    price: row.price,
    warehouseBoxes: row.qty,
    qty: row.qty,
    outOfStock: row.qty <= 0,
    updatedAt: now,
  };
}

/* ---- Delivery fee / linking URL validation ---- */

export function validateDeliveryFee(raw: number): string {
  if (!Number.isFinite(raw) || raw < 0 || raw > 500 || Math.round(raw) !== raw) {
    return 'رسوم التوصيل لازم تكون عدد صحيح من 0 لـ 500 ج.م.';
  }
  return '';
}

const PRIVATE_HOST_RE =
  /^(localhost|.*\.local|.*\.internal|.*\.lan|.*\.home)$/i;

function isPrivateIpLiteral(host: string): boolean {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  const h = host.toLowerCase();
  return h === '::1' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd');
}

/** Client-side shape check for a pharmacy-system URL before it is even
 *  stored. This is NOT the SSRF defence: the server-side linking
 *  endpoint (not built yet) must re-validate with DNS resolution,
 *  private-range blocking after resolution, redirect refusal, timeout
 *  and response-size caps — see LINKING_API.md. The browser never
 *  fetches these URLs. */
export function validateLinkingUrl(raw: string): string {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (value.length > 500) return 'الرابط طويل زيادة.';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'الرابط مش صالح.';
  }
  if (url.protocol !== 'https:') return 'الرابط لازم يبدأ بـ https.';
  if (url.username || url.password) return 'الرابط ما ينفعش يحتوي اسم مستخدم أو كلمة سر.';
  if (url.hash) return 'الرابط ما ينفعش يحتوي جزء بعد #.';
  const host = url.hostname.toLowerCase();
  if (!host.includes('.') || PRIVATE_HOST_RE.test(host) || isPrivateIpLiteral(host)) {
    return 'الرابط لازم يكون نطاق عام على الإنترنت، مش عنوان داخلي أو محلي.';
  }
  return '';
}
