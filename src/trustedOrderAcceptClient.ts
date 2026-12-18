/*
 * Client for the trusted order-acceptance endpoint (both apps).
 * Production default: https://dawaya.online (endpoint proven on staging,
 * then production: smoke/E2E/cutover adversarial tests). 
 * VITE_TRUSTED_ACCEPT_BASE_URL overrides the base (staging builds).
 * Acceptance goes ONLY through this client; callers fail closed on any
 * error and never fall back to a direct Firestore write (production rules
 * deny direct acceptance, and a fallback could double-deduct if the
 * Worker actually committed but the response was lost).
 */
export interface TrustedAcceptResult { ok: boolean; status?: string; already?: boolean; message: string; error?: string }

export type TrustedAcceptAvailability = 'available' | 'unavailable' | 'alternative';
export interface TrustedAcceptDecision { availability: TrustedAcceptAvailability; alternativeName?: string }
export interface TrustedAcceptExpectedItem { medId: string; unit: string; qty: number }

export function trustedAcceptBaseUrl(): string {
  // No optional chain on import.meta itself: Vite only inlines
  // import.meta.env.VITE_* at build time, and (import.meta as any)?.env?.X
  // survives into the bundle unresolved (flag would never turn on).
  // Verified in the built bundle with the flag set and unset.
  const v = (import.meta as any).env?.VITE_TRUSTED_ACCEPT_BASE_URL;
  return typeof v === 'string' && v.trim() ? v.trim().replace(/\/+$/, '') : 'https://dawaya.online';
}

export function trustedAcceptEnabled(): boolean {
  return trustedAcceptBaseUrl().length > 0;
}

/**
 * Map caller decisions to exactly what the endpoint accepts — nothing else
 * is sent (the endpoint rejects smuggled fields). Full mode forces every
 * line available, matching both apps' existing full-accept semantics and
 * the endpoint planner. Alternative names ride only on alternative lines.
 */
export function mapTrustedAcceptDecisions(
  mode: 'full' | 'partial',
  decisions?: Array<{ availability?: string; alternativeName?: string }> | null,
): TrustedAcceptDecision[] | undefined {
  if (!decisions) return undefined;
  return decisions.map((d) => {
    if (mode === 'full') return { availability: 'available' as const };
    const availability: TrustedAcceptAvailability =
      d?.availability === 'unavailable' || d?.availability === 'alternative' ? d.availability : 'available';
    const alt = typeof d?.alternativeName === 'string' ? d.alternativeName.trim() : '';
    return availability === 'alternative' && alt ? { availability, alternativeName: alt } : { availability };
  });
}

/** Snapshot of the lines the pharmacist reviewed, stripped to the 3 fields. */
export function mapTrustedAcceptExpectedItems(
  items?: Array<{ medId?: unknown; unit?: unknown; qty?: unknown }> | null,
): TrustedAcceptExpectedItem[] | undefined {
  if (!items) return undefined;
  return items.map((it) => ({
    medId: String(it?.medId || ''),
    unit: String(it?.unit || 'box'),
    qty: Number(it?.qty),
  }));
}

export async function acceptOrderViaTrustedWorker(args: {
  orderId: string;
  idToken: string;
  mode: 'full' | 'partial';
  decisions?: Array<{ availability: TrustedAcceptAvailability; alternativeName?: string }>;
  expectedItems?: TrustedAcceptExpectedItem[];
  /** Test seams only; production callers omit both. */
  baseUrl?: string;
  fetchFn?: typeof fetch;
}): Promise<TrustedAcceptResult> {
  const base = (args.baseUrl ?? trustedAcceptBaseUrl()).replace(/\/+$/, '');
  if (!base) return { ok: false, error: 'NOT_CONFIGURED', message: 'خدمة القبول الموثوقة لسه مش مهيأة، فالطلب ما اتقبلش ومفيش حاجة اتغيرت.' };
  if (!args.idToken) return { ok: false, error: 'NO_ID_TOKEN', message: 'لازم تسجل دخولك الأول عشان تقبل الطلب، ومفيش حاجة اتغيرت.' };
  let resp: Response;
  try {
    resp = await (args.fetchFn ?? fetch)(`${base}/api/pharmacy/orders/${encodeURIComponent(args.orderId)}/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${args.idToken}` },
      body: JSON.stringify({
        mode: args.mode,
        decisions: mapTrustedAcceptDecisions(args.mode, args.decisions),
        expectedItems: mapTrustedAcceptExpectedItems(args.expectedItems),
      }),
    });
  } catch {
    return { ok: false, error: 'NETWORK', message: 'مفيش اتصال بخدمة قبول الطلبات، ومفيش حاجة اتغيرت. جرّب تاني.' };
  }
  const data = await resp.json().catch(() => ({}));
  // Fail closed: success needs BOTH an HTTP success and the endpoint's own
  // ok flag; either one alone is not proof the acceptance committed.
  const ok = resp.ok && data?.ok === true;
  return {
    ok,
    status: typeof data?.status === 'string' ? data.status : undefined,
    already: Boolean(data?.already),
    error: ok ? undefined : String(data?.error || `HTTP_${resp.status}`),
    message: String(data?.message || (ok ? 'تم قبول الطلب.' : 'قبول الطلب ما كملش، ومفيش حاجة اتغيرت.')),
  };
}
