/*
 * «فريق العمل» — pharmacy team management client (owner only).
 *
 * Contract (main Dawaya trusted server, built in parallel):
 *   POST {base}/api/pharmacy/team   Authorization: Bearer <Firebase ID token>
 *   { action: 'list' }
 *     -> { ok: true, pharmacyId, members: [{ uid, name, code, role, status }] }
 *   { action: 'lookup', code }
 *     -> { ok: true, person: { name, code, currentRole, currentPharmacyId } }
 *   { action: 'assign', code, role }   role: manager|pharmacist|employee|courier
 *     -> { ok: true, member: { ... } }
 *   { action: 'suspend', uid } / { action: 'remove', uid }
 *     -> { ok: true }
 *   Errors: { ok: false, error: '<arabic>', code: '<machine>' }
 *
 * Base URL + token follow the existing trusted-endpoint pattern
 * (trustedOrderAcceptClient.ts / pushNotifications.ts): the staging
 * override env when set, otherwise https://dawaya.online, and the
 * signed-in user's Firebase ID token as a Bearer header.
 *
 * Fail closed everywhere: success needs BOTH an HTTP success and the
 * endpoint's own ok:true. Until the server route is live the call
 * fails with an honest Arabic message and nothing is claimed changed.
 * There is no direct-Firestore fallback: role assignment is a
 * server-only decision (the server re-checks that the caller really
 * is this pharmacy's owner; the UI gate in permissions.ts is only
 * the first lock, never the proof).
 *
 * Privacy: team names/codes live in component memory only. Nothing
 * here writes localStorage/sessionStorage/IndexedDB or the offline
 * snapshot, and the service worker never caches API responses.
 */
import { trustedBaseUrl } from './trustedOrderAcceptClient.ts';
import { can } from './permissions.ts';

export type TeamRole = 'manager' | 'pharmacist' | 'employee' | 'courier';

export const TEAM_ROLES: readonly TeamRole[] = ['manager', 'pharmacist', 'employee', 'courier'];

/** Approved shape (2026-12-27): role + what it can do, in plain Masri. */
export const TEAM_ROLE_LABELS: Record<TeamRole, string> = {
  manager: 'مدير',
  pharmacist: 'صيدلي',
  employee: 'موظف',
  courier: 'مندوب',
};
export const TEAM_ROLE_DESCRIPTIONS: Record<TeamRole, string> = {
  manager: 'تشغيل ودفع وتقارير',
  pharmacist: 'قرارات وشات وروشتات',
  employee: 'عرض وتجهيز بس',
  courier: 'طلباته المعينة بس',
};

/** Options for the unified SmartChoiceSelect dropdown (never native). */
export const TEAM_ROLE_OPTIONS = TEAM_ROLES.map((role) => ({
  value: role,
  label: `${TEAM_ROLE_LABELS[role]} — ${TEAM_ROLE_DESCRIPTIONS[role]}`,
  description: TEAM_ROLE_DESCRIPTIONS[role],
}));

/**
 * The «فريق العمل» section is for the pharmacy owner only — not the
 * manager, not the platform admin. permissions.ts holds the matrix;
 * this is the single named gate the UI and tests share.
 */
export function canManageTeam(staffRole: string): boolean {
  return can(staffRole, 'manageTeam');
}

export interface TeamMember {
  uid: string;
  name: string;
  code: string;
  role: string;
  status: string;
}

export interface TeamPerson {
  name: string;
  code: string;
  currentRole: string;
  currentPharmacyId: string;
}

export interface TeamResult {
  ok: boolean;
  /** Arabic message safe to show the owner as-is. */
  message: string;
  /** Machine error code from the server (or a local fail-closed code). */
  error?: string;
  pharmacyId?: string;
  members?: TeamMember[];
  person?: TeamPerson;
  member?: TeamMember;
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * Dawaya codes: legacy DW-123456 and the millions format
 * DW-ABCDE-FGHJK. Normalize what the owner typed/pasted (spaces,
 * lower case) without inventing a code that was not given.
 */
export function normalizeDawayaCode(raw: unknown): string {
  return String(raw ?? '').replace(/\s+/g, '').toUpperCase();
}

export function isValidDawayaCode(raw: unknown): boolean {
  const code = normalizeDawayaCode(raw);
  return code.length >= 7 && code.length <= 24 && /^DW-[A-Z0-9]+(-[A-Z0-9]+)*$/.test(code);
}

export function isTeamRole(v: unknown): v is TeamRole {
  return typeof v === 'string' && (TEAM_ROLES as readonly string[]).includes(v);
}

/**
 * Map a server role spelling to its Arabic label. The assign
 * vocabulary is manager|pharmacist|employee|courier, but a member's
 * stored role may carry the canonical staff spelling
 * (pharmacy_manager, pharmacy_employee, pharmacy_owner) — both read
 * the same to the owner. Unknown values are shown as-is, never
 * guessed into a nicer role.
 */
export function teamRoleLabel(role: unknown): string {
  const r = str(role).toLowerCase();
  switch (r) {
    case 'manager': case 'pharmacy_manager': return TEAM_ROLE_LABELS.manager;
    case 'pharmacist': return TEAM_ROLE_LABELS.pharmacist;
    case 'employee': case 'pharmacy_employee': return TEAM_ROLE_LABELS.employee;
    case 'courier': return TEAM_ROLE_LABELS.courier;
    case 'owner': case 'pharmacy_owner': return 'صاحب الصيدلية';
    case '': return 'مش مربوط بدور حاليًا';
    default: return str(role);
  }
}

/** The assignable TeamRole behind a stored spelling, or null. */
export function assignableTeamRole(role: unknown): TeamRole | null {
  const r = str(role).toLowerCase();
  if (isTeamRole(r)) return r;
  if (r === 'pharmacy_manager') return 'manager';
  if (r === 'pharmacy_employee') return 'employee';
  return null;
}

export function teamStatusLabel(status: unknown): string {
  const s = str(status).toLowerCase();
  switch (s) {
    case 'active': return 'نشط';
    case 'suspended': return 'موقوف مؤقتًا';
    case 'inactive': case 'disabled': return 'موقوف';
    case 'pending': return 'مستني التفعيل';
    case 'removed': return 'اتشال دوره';
    case '': return 'غير معروف';
    default: return str(status);
  }
}

export function isTeamMemberSuspended(status: unknown): boolean {
  const s = str(status).toLowerCase();
  return s === 'suspended' || s === 'inactive' || s === 'disabled';
}

function normalizeMember(raw: unknown): TeamMember | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  const uid = str(m.uid);
  if (!uid) return null;
  return {
    uid,
    name: str(m.name),
    code: normalizeDawayaCode(m.code),
    role: str(m.role),
    status: str(m.status),
  };
}

function normalizePerson(raw: unknown): TeamPerson | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const code = normalizeDawayaCode(p.code);
  if (!code && !str(p.name)) return null;
  return {
    name: str(p.name),
    code,
    currentRole: str(p.currentRole),
    currentPharmacyId: str(p.currentPharmacyId),
  };
}

type TeamAction = 'list' | 'lookup' | 'assign' | 'suspend' | 'remove';

const ACTION_FAIL_AR: Record<TeamAction, string> = {
  list: 'تعذر تحميل فريق العمل، ومفيش حاجة اتغيرت. جرّب تاني.',
  lookup: 'تعذر البحث بالكود ده، ومفيش حاجة اتغيرت. اتأكد من الكود وجرّب تاني.',
  assign: 'تعيين الدور ما كملش، ومفيش حاجة اتغيرت.',
  suspend: 'الإيقاف المؤقت ما كملش، ومفيش حاجة اتغيرت.',
  remove: 'إزالة الدور ما كملتش، ومفيش حاجة اتغيرت.',
};
const ACTION_OK_AR: Record<TeamAction, string> = {
  list: 'اتحمّل فريق العمل.',
  lookup: 'لقينا صاحب الكود.',
  assign: 'اتعيّن الدور.',
  suspend: 'اتوقف الدور مؤقتًا.',
  remove: 'اتشال الدور.',
};

interface TeamCallArgs {
  idToken: string;
  /** Test seams only; production callers omit both. */
  baseUrl?: string;
  fetchFn?: typeof fetch;
}

async function postTeamAction(
  action: TeamAction,
  body: Record<string, unknown>,
  args: TeamCallArgs,
): Promise<TeamResult> {
  const base = (args.baseUrl ?? trustedBaseUrl()).replace(/\/+$/, '');
  if (!base) {
    return { ok: false, error: 'NOT_CONFIGURED', message: 'خدمة فريق العمل لسه مش مهيأة، ومفيش حاجة اتغيرت.' };
  }
  if (!args.idToken) {
    return { ok: false, error: 'NO_ID_TOKEN', message: 'لازم تسجل دخولك الأول، ومفيش حاجة اتغيرت.' };
  }
  let resp: Response;
  try {
    resp = await (args.fetchFn ?? fetch)(`${base}/api/pharmacy/team`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${args.idToken}` },
      body: JSON.stringify({ action, ...body }),
    });
  } catch {
    return {
      ok: false, error: 'NETWORK',
      message: 'مفيش اتصال بخدمة فريق العمل، ومفيش حاجة اتغيرت. اتأكد من النت وجرّب تاني.',
    };
  }
  const data = await resp.json().catch(() => ({} as Record<string, unknown>));
  const ok = resp.ok && data?.ok === true;
  if (!ok) {
    // The server's Arabic error is shown as-is; a missing/non-Arabic
    // one (e.g. the route is not live yet and answered a bare 404)
    // falls back to honest local Arabic — never a fake success.
    const serverError = str(data?.error);
    const hasArabic = /[؀-ۿ]/.test(serverError);
    return {
      ok: false,
      error: str(data?.code) || (serverError && !hasArabic ? serverError : `HTTP_${resp.status}`),
      message: hasArabic
        ? serverError
        : resp.status === 404
          ? 'خدمة فريق العمل لسه مش متاحة على الخادم، ومفيش حاجة اتغيرت. جرّب تاني بعد شوية.'
          : ACTION_FAIL_AR[action],
    };
  }
  const result: TeamResult = {
    ok: true,
    message: str(data?.message) || ACTION_OK_AR[action],
  };
  if (action === 'list') {
    result.pharmacyId = str(data?.pharmacyId);
    result.members = (Array.isArray(data?.members) ? data.members : [])
      .map((m: unknown) => normalizeMember(m))
      .filter((m: TeamMember | null): m is TeamMember => m !== null);
  }
  if (action === 'lookup') {
    const person = normalizePerson(data?.person);
    if (!person) {
      return { ok: false, error: 'EMPTY_PERSON', message: ACTION_FAIL_AR.lookup };
    }
    result.person = person;
  }
  if (action === 'assign') {
    const member = normalizeMember(data?.member);
    if (member) result.member = member;
  }
  return result;
}

export function listTeamMembers(args: TeamCallArgs): Promise<TeamResult> {
  return postTeamAction('list', {}, args);
}

export function lookupTeamPerson(args: TeamCallArgs & { code: string }): Promise<TeamResult> {
  const code = normalizeDawayaCode(args.code);
  if (!isValidDawayaCode(code)) {
    return Promise.resolve({
      ok: false, error: 'INVALID_CODE',
      message: 'اكتب كود دوايا صح الأول — بيبدأ بـ DW- وبعده حروف أو أرقام، زي ما هو باين عند صاحبه في حسابه.',
    });
  }
  return postTeamAction('lookup', { code }, args);
}

export function assignTeamRole(
  args: TeamCallArgs & { code: string; role: TeamRole },
): Promise<TeamResult> {
  const code = normalizeDawayaCode(args.code);
  if (!isValidDawayaCode(code)) {
    return Promise.resolve({
      ok: false, error: 'INVALID_CODE',
      message: 'كود دوايا مش مظبوط، فالدور ما اتعيّنش. ابحث بالكود الأول واتأكد من صاحبه.',
    });
  }
  if (!isTeamRole(args.role)) {
    return Promise.resolve({
      ok: false, error: 'INVALID_ROLE',
      message: 'اختار دور من القائمة الأول — مدير أو صيدلي أو موظف أو مندوب — ومفيش حاجة اتغيرت.',
    });
  }
  return postTeamAction('assign', { code, role: args.role }, args);
}

export function suspendTeamMember(args: TeamCallArgs & { uid: string }): Promise<TeamResult> {
  const uid = str(args.uid);
  if (!uid) {
    return Promise.resolve({ ok: false, error: 'INVALID_UID', message: ACTION_FAIL_AR.suspend });
  }
  return postTeamAction('suspend', { uid }, args);
}

export function removeTeamMember(args: TeamCallArgs & { uid: string }): Promise<TeamResult> {
  const uid = str(args.uid);
  if (!uid) {
    return Promise.resolve({ ok: false, error: 'INVALID_UID', message: ACTION_FAIL_AR.remove });
  }
  return postTeamAction('remove', { uid }, args);
}
