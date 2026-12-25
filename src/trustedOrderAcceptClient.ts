/*
 * Client for the trusted pharmacy order endpoints on main Dawaya.
 *
 * Contract:
 *   POST {base}/api/pharmacy/orders/:id/accept  { mode: 'partial', decisions: [{ medId, availability, alternativeMedId? }] }
 *   POST {base}/api/pharmacy/orders/:id/cancel  { reason }
 *   POST {base}/api/pharmacy/orders/:id/return  { reason }
 *   POST {base}/api/pharmacy/orders/:id/failed-delivery
 *        { reasonCode, note, contactAttempts, feeResponsibility }
 *   POST {base}/api/pharmacy/orders/:id/assign-courier  { courierId }
 * Failed-delivery / courier assignment are trusted-endpoint only too:
 * they move stock back and create fee-liability / fake-order evidence,
 * so there is no direct-Firestore fallback. Until main Dawaya serves
 * those routes the call fails closed (HTTP error, nothing changed).
 *
 * Base URL: VITE_TRUSTED_ACCEPT_BASE_URL when set (staging), otherwise
 * https://dawaya.online. There is NO silent direct-Firestore fallback for
 * accept / reject-restore / return anymore: stock-affecting actions go
 * through this client only, and callers fail closed on any error here
 * (a fallback could double-deduct if the server committed but the
 * response was lost).
 */
import {
  buildFailedDeliveryPayload, validateCourierAssignment,
  validateFailedDeliveryInput, type FailedDeliveryInput,
} from './orderPolicy.ts';

export interface TrustedOrderResult { ok: boolean; status?: string; already?: boolean; message: string; error?: string }

export type TrustedAvailability = 'available' | 'unavailable' | 'alternative';
export interface TrustedDecision { medId: string; availability: TrustedAvailability; alternativeMedId?: string }
/** Pharmacy pricing decision for one special (non-catalogue) line. */
export interface TrustedCustomDecision { customId: string; availability: 'available' | 'unavailable'; unitPrice?: number }
export function mapTrustedCustomDecisions(
  decisions?: Array<{ customId?: unknown; availability?: string; unitPrice?: unknown }> | null,
): TrustedCustomDecision[] {
  if (!Array.isArray(decisions)) return [];
  return decisions.map((d) => d?.availability === 'unavailable'
    ? { customId: String(d.customId || ''), availability: 'unavailable' as const }
    : { customId: String(d?.customId || ''), availability: 'available' as const, unitPrice: Number(d?.unitPrice) });
}

export const DEFAULT_TRUSTED_BASE_URL = 'https://dawaya.online';

export function trustedBaseUrl(): string {
  // No optional chain on import.meta itself: Vite only inlines
  // import.meta.env.VITE_* at build time, and (import.meta as any)?.env?.X
  // survives into the bundle unresolved. Verified in the built bundle.
  const v = (import.meta as any).env?.VITE_TRUSTED_ACCEPT_BASE_URL;
  const fromEnv = typeof v === 'string' ? v.trim().replace(/\/+$/, '') : '';
  return fromEnv || DEFAULT_TRUSTED_BASE_URL;
}

/** Back-compat aliases for existing callers. */
export const trustedAcceptBaseUrl = trustedBaseUrl;
/** Always on now: the default base is production main Dawaya. */
export function trustedAcceptEnabled(): boolean {
  return trustedBaseUrl().length > 0;
}

/**
 * Strip decisions to exactly what the endpoint accepts — nothing else is
 * sent (the endpoint rejects smuggled fields). alternativeMedId rides
 * only on alternative lines.
 */
export function mapTrustedDecisions(
  decisions?: Array<{ medId?: unknown; availability?: string; alternativeMedId?: unknown }> | null,
): TrustedDecision[] {
  if (!Array.isArray(decisions)) return [];
  return decisions.map((d) => {
    const availability: TrustedAvailability =
      d?.availability === 'unavailable' || d?.availability === 'alternative' ? d.availability : 'available';
    const alt = typeof d?.alternativeMedId === 'string' ? d.alternativeMedId.trim() : '';
    const medId = String(d?.medId || '');
    return availability === 'alternative' && alt
      ? { medId, availability, alternativeMedId: alt }
      : { medId, availability };
  });
}

type TrustedAction = 'accept' | 'cancel' | 'return' | 'failed-delivery' | 'assign-courier';

const ACTION_FAIL_AR: Record<TrustedAction, string> = {
  accept: 'قبول الطلب ما كملش، ومفيش حاجة اتغيرت.',
  cancel: 'إلغاء الطلب ما كملش، ومفيش حاجة اتغيرت.',
  return: 'تسجيل المرتجع ما كملش، ومفيش حاجة اتغيرت.',
  'failed-delivery': 'تسجيل فشل التوصيل ما كملش، ومفيش حاجة اتغيرت.',
  'assign-courier': 'تعيين المندوب ما كملش، ومفيش حاجة اتغيرت.',
};
const ACTION_OK_AR: Record<TrustedAction, string> = {
  accept: 'تم قبول الطلب.',
  cancel: 'اتلغى الطلب.',
  return: 'اتسجل المرتجع ورجع للمخزون.',
  'failed-delivery': 'اتسجل فشل التوصيل.',
  'assign-courier': 'اتعين المندوب على الطلب.',
};

async function postTrustedOrderAction(args: {
  orderId: string;
  idToken: string;
  action: TrustedAction;
  body: Record<string, unknown>;
  /** Test seams only; production callers omit both. */
  baseUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<TrustedOrderResult> {
  const base = (args.baseUrl ?? trustedBaseUrl()).replace(/\/+$/, '');
  if (!base) return { ok: false, error: 'NOT_CONFIGURED', message: 'خدمة الطلبات الموثوقة لسه مش مهيأة، ومفيش حاجة اتغيرت.' };
  if (!args.idToken) return { ok: false, error: 'NO_ID_TOKEN', message: 'لازم تسجل دخولك الأول، ومفيش حاجة اتغيرت.' };
  let resp: Response;
  try {
    resp = await (args.fetchFn ?? fetch)(
      `${base}/api/pharmacy/orders/${encodeURIComponent(args.orderId)}/${args.action}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${args.idToken}` },
        body: JSON.stringify(args.body),
      },
    );
  } catch {
    return { ok: false, error: 'NETWORK', message: 'مفيش اتصال بخدمة الطلبات، ومفيش حاجة اتغيرت. جرّب تاني.' };
  }
  const data = await resp.json().catch(() => ({}));
  // Fail closed: success needs BOTH an HTTP success and the endpoint's own
  // ok flag; either one alone is not proof the action committed.
  const ok = resp.ok && data?.ok === true;
  return {
    ok,
    status: typeof data?.status === 'string' ? data.status : undefined,
    already: Boolean(data?.already),
    error: ok ? undefined : String(data?.error || `HTTP_${resp.status}`),
    message: String(data?.message || (ok ? ACTION_OK_AR[args.action] : ACTION_FAIL_AR[args.action])),
  };
}

export async function acceptOrderViaTrustedWorker(args: {
  orderId: string;
  idToken: string;
  decisions: TrustedDecision[];
  customDecisions?: TrustedCustomDecision[];
  baseUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<TrustedOrderResult> {
  return postTrustedOrderAction({
    orderId: args.orderId, idToken: args.idToken,
    baseUrl: args.baseUrl, fetchFn: args.fetchFn,
    action: 'accept',
    // mode:'partial' is explicit: per-line decisions govern availability.
    // (Server also infers partial from decisions alone for old builds.)
    body: {
      mode: 'partial', decisions: mapTrustedDecisions(args.decisions),
      ...(args.customDecisions?.length
        ? { customDecisions: mapTrustedCustomDecisions(args.customDecisions) } : {}),
    },
  });
}

export async function cancelOrderViaTrustedWorker(args: {
  orderId: string;
  idToken: string;
  reason: string;
  baseUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<TrustedOrderResult> {
  return postTrustedOrderAction({ ...args, action: 'cancel', body: { reason: String(args.reason || '').trim() } });
}

export async function returnOrderViaTrustedWorker(args: {
  orderId: string;
  idToken: string;
  reason: string;
  baseUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<TrustedOrderResult> {
  return postTrustedOrderAction({ ...args, action: 'return', body: { reason: String(args.reason || '').trim() } });
}

/**
 * Report a failed delivery (customer did not receive) with a structured
 * reason code. Validated locally first; an invalid report never reaches
 * the network. The server restores stock exactly once and records the
 * fee-liability / fake-order evidence for review.
 */
export async function failedDeliveryViaTrustedWorker(args: {
  orderId: string;
  idToken: string;
  input: FailedDeliveryInput;
  baseUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<TrustedOrderResult> {
  const invalid = validateFailedDeliveryInput(args.input || ({} as FailedDeliveryInput));
  if (invalid) return { ok: false, error: 'INVALID_FAILED_DELIVERY', message: invalid };
  return postTrustedOrderAction({
    orderId: args.orderId, idToken: args.idToken,
    baseUrl: args.baseUrl, fetchFn: args.fetchFn,
    action: 'failed-delivery',
    body: { ...buildFailedDeliveryPayload(args.input) },
  });
}

/** Assign a courier to an accepted order via the trusted endpoint. */
export async function assignCourierViaTrustedWorker(args: {
  orderId: string;
  idToken: string;
  courierId: string;
  baseUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<TrustedOrderResult> {
  const invalid = validateCourierAssignment({ courierId: args.courierId });
  if (invalid) return { ok: false, error: 'INVALID_COURIER', message: invalid };
  return postTrustedOrderAction({
    orderId: args.orderId, idToken: args.idToken,
    baseUrl: args.baseUrl, fetchFn: args.fetchFn,
    action: 'assign-courier',
    body: { courierId: String(args.courierId).trim() },
  });
}

/**
 * Confirm receipt of a manual payment (cash / Vodafone Cash / InstaPay).
 * Server-only transition: POST {base}/api/orders/:id/payment-confirm {}
 * The endpoint authorizes the assigned pharmacy (or assigned courier)
 * and stamps the order; there is no direct-Firestore fallback, because
 * the rules deny client writes to the payment field.
 */
export async function paymentConfirmViaTrustedWorker(args: {
  orderId: string;
  idToken: string;
  baseUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<TrustedOrderResult & { paymentStatus?: string }> {
  const base = (args.baseUrl ?? trustedBaseUrl()).replace(/\/+$/, '');
  if (!args.idToken) return { ok: false, error: 'NO_ID_TOKEN', message: 'لازم تسجل دخولك الأول، ومفيش حاجة اتغيرت.' };
  let resp: Response;
  try {
    resp = await (args.fetchFn ?? fetch)(
      `${base}/api/orders/${encodeURIComponent(args.orderId)}/payment-confirm`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${args.idToken}` },
        body: JSON.stringify({}),
      },
    );
  } catch {
    return { ok: false, error: 'NETWORK', message: 'مفيش اتصال بخدمة الدفع، ومفيش حاجة اتغيرت. جرّب تاني.' };
  }
  const data = await resp.json().catch(() => ({}));
  const ok = resp.ok && data?.ok === true;
  return {
    ok,
    status: typeof data?.status === 'string' ? data.status : undefined,
    already: Boolean(data?.already),
    error: ok ? undefined : String(data?.error || `HTTP_${resp.status}`),
    message: String(data?.message || (ok ? 'تم تأكيد استلام المبلغ.' : 'تأكيد الاستلام ما كملش، ومفيش حاجة اتغيرت.')),
    paymentStatus: typeof data?.paymentStatus === 'string' ? data.paymentStatus : undefined,
  };
}
