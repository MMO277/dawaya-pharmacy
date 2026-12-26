/*
 * Accounting/inventory staging client (movements ledger, stock count,
 * alerts, daily sales buckets). STAGING ONLY: the panel renders only
 * when BOTH VITE_APP_ENV=staging and VITE_ACCOUNTING_STAGING=1 are set
 * at build time, so a production build shows no visual change at all
 * until Mostafa approves before/after screenshots. All writes go to
 * the trusted main-Dawaya endpoints; there is no direct-Firestore
 * fallback (a fallback could double-apply a movement).
 */
import { trustedBaseUrl } from './trustedOrderAcceptClient.ts';

export function accountingEnabled(
  env: Record<string, unknown> = (import.meta as any).env ?? {},
): boolean {
  return env.VITE_APP_ENV === 'staging' && env.VITE_ACCOUNTING_STAGING === '1';
}

export type ManualMovementType =
  | 'supply' | 'damage' | 'expiry_writeoff' | 'manual_adjust'
  | 'transfer_in' | 'transfer_out';

export const MOVEMENT_TYPE_LABELS: Record<string, string> = {
  sale: 'بيع (طلب)', return: 'مرتجع', cancel_restore: 'رجوع إلغاء',
  supply: 'توريد', stock_count_adjust: 'فرق جرد', damage: 'تلف',
  expiry_writeoff: 'إعدام منتهي', manual_adjust: 'تسوية يدوية',
  transfer_in: 'تحويل وارد', transfer_out: 'تحويل صادر',
};

export interface MovementInput {
  pharmacyId: string; medId: string; medName?: string;
  type: ManualMovementType; deltaBoxes: number; reason: string;
  idempotencyKey: string; batchNo?: string; expiryDate?: string;
  costPrice?: number | null; supplier?: string;
  reorderPoint?: number | null; reorderQty?: number | null;
}

/** Exactly the fields the endpoint accepts — nothing else is sent. */
export function buildMovementPayload(input: MovementInput): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    pharmacyId: input.pharmacyId, medId: input.medId, type: input.type,
    deltaBoxes: input.deltaBoxes, reason: input.reason.trim(),
    idempotencyKey: input.idempotencyKey,
  };
  if (input.medName) payload.medName = input.medName;
  if (input.batchNo?.trim()) payload.batchNo = input.batchNo.trim();
  if (input.expiryDate) payload.expiryDate = input.expiryDate;
  if (input.costPrice !== null && input.costPrice !== undefined)
    payload.costPrice = input.costPrice;
  if (input.supplier?.trim()) payload.supplier = input.supplier.trim();
  if (input.reorderPoint !== null && input.reorderPoint !== undefined)
    payload.reorderPoint = input.reorderPoint;
  if (input.reorderQty !== null && input.reorderQty !== undefined)
    payload.reorderQty = input.reorderQty;
  return payload;
}

export function validateMovementInput(input: MovementInput): string | null {
  if (!input.medId) return 'اختار الصنف الأول.';
  if (!Number.isFinite(input.deltaBoxes) || input.deltaBoxes === 0)
    return 'اكتب كمية الحركة بالعلب (غير صفر).';
  if (['supply', 'transfer_in'].includes(input.type) && input.deltaBoxes < 0)
    return 'التوريد لازم يكون كمية موجبة.';
  if (['damage', 'expiry_writeoff', 'transfer_out'].includes(input.type)
      && input.deltaBoxes > 0)
    return 'التلف/الانتهاء/التحويل الخارج لازم يكون كمية سالبة.';
  if (input.reason.trim().length < 3) return 'اكتب سبب الحركة الأول.';
  return null;
}

export interface AccountingResult {
  ok: boolean; message: string; error?: string;
  movement?: any; session?: any; sessions?: any[]; movements?: any[];
  nextCursor?: string | null; alerts?: any; days?: any[]; totals?: any;
  already?: boolean;
}

async function callAccounting(args: {
  path: string; method: 'GET' | 'POST'; idToken: string;
  body?: Record<string, unknown>;
  baseUrl?: string; fetchFn?: typeof fetch;
}): Promise<AccountingResult> {
  const base = (args.baseUrl ?? trustedBaseUrl()).replace(/\/+$/, '');
  if (!args.idToken)
    return { ok: false, error: 'NO_ID_TOKEN', message: 'لازم تسجل دخولك الأول، ومفيش حاجة اتغيرت.' };
  let resp: Response;
  try {
    resp = await (args.fetchFn ?? fetch)(`${base}${args.path}`, {
      method: args.method,
      headers: { 'Content-Type': 'application/json',
        Authorization: `Bearer ${args.idToken}` },
      ...(args.body ? { body: JSON.stringify(args.body) } : {}),
    });
  } catch {
    return { ok: false, error: 'NETWORK',
      message: 'مفيش اتصال بخدمة المحاسبة، ومفيش حاجة اتغيرت. جرّب تاني بنفس البيانات.' };
  }
  const data = await resp.json().catch(() => ({}));
  const ok = resp.ok && data?.ok === true;
  return {
    ok, already: Boolean(data?.already),
    error: ok ? undefined : String(data?.error || `HTTP_${resp.status}`),
    message: String(data?.message || (ok ? 'تم.' : 'العملية ما كملتش، ومفيش حاجة اتغيرت.')),
    movement: data?.movement, session: data?.session, sessions: data?.sessions,
    movements: data?.movements, nextCursor: data?.nextCursor ?? null,
    alerts: data?.alerts, days: data?.days, totals: data?.totals,
  };
}

export const postMovement = (input: MovementInput, idToken: string,
  seams: { baseUrl?: string; fetchFn?: typeof fetch } = {}) =>
  callAccounting({ path: '/api/pharmacy/inventory/movement', method: 'POST',
    idToken, body: buildMovementPayload(input), ...seams });

export const createStockCount = (args: {
  pharmacyId: string; idempotencyKey: string;
  counted: Array<{ medId: string; medName?: string; actualBoxes: number }>;
  note?: string;
}, idToken: string, seams: { baseUrl?: string; fetchFn?: typeof fetch } = {}) =>
  callAccounting({ path: '/api/pharmacy/inventory/count', method: 'POST',
    idToken, body: { ...args }, ...seams });

export const decideStockCount = (args: {
  pharmacyId: string; sessionId: string;
  decision: 'approve' | 'reject'; reason?: string;
}, idToken: string, seams: { baseUrl?: string; fetchFn?: typeof fetch } = {}) =>
  callAccounting({
    path: `/api/pharmacy/inventory/count/${encodeURIComponent(args.sessionId)}/${args.decision}`,
    method: 'POST', idToken,
    body: { pharmacyId: args.pharmacyId, ...(args.reason ? { reason: args.reason } : {}) },
    ...seams });

const qs = (params: Record<string, string | undefined>) => {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) search.set(k, v);
  return `?${search.toString()}`;
};

export const fetchCountSessions = (pharmacyId: string, idToken: string,
  seams: { baseUrl?: string; fetchFn?: typeof fetch } = {}) =>
  callAccounting({ path: `/api/pharmacy/inventory/counts${qs({ pharmacyId })}`,
    method: 'GET', idToken, ...seams });

export const fetchMovements = (args: {
  pharmacyId: string; from?: string; to?: string; medId?: string;
  cursor?: string; limit?: number;
}, idToken: string, seams: { baseUrl?: string; fetchFn?: typeof fetch } = {}) =>
  callAccounting({ path: `/api/pharmacy/inventory/movements${qs({
      pharmacyId: args.pharmacyId, from: args.from, to: args.to,
      medId: args.medId, cursor: args.cursor,
      limit: args.limit ? String(args.limit) : undefined })}`,
    method: 'GET', idToken, ...seams });

export const fetchAlerts = (pharmacyId: string, idToken: string,
  seams: { baseUrl?: string; fetchFn?: typeof fetch } = {}) =>
  callAccounting({ path: `/api/pharmacy/inventory/alerts${qs({ pharmacyId })}`,
    method: 'GET', idToken, ...seams });

export const fetchSales = (args: { pharmacyId: string; from?: string; to?: string },
  idToken: string, seams: { baseUrl?: string; fetchFn?: typeof fetch } = {}) =>
  callAccounting({ path: `/api/pharmacy/reports/sales${qs(args)}`,
    method: 'GET', idToken, ...seams });

/** CSV export needs the auth header, so it is a blob download, not a link. */
export async function downloadMovementsCsv(args: {
  pharmacyId: string; from?: string; to?: string; medId?: string;
}, idToken: string, seams: { baseUrl?: string; fetchFn?: typeof fetch } = {}):
  Promise<{ ok: boolean; message: string }> {
  const base = (seams.baseUrl ?? trustedBaseUrl()).replace(/\/+$/, '');
  try {
    const resp = await (seams.fetchFn ?? fetch)(
      `${base}/api/pharmacy/inventory/movements${qs({ ...args, format: 'csv' })}`,
      { headers: { Authorization: `Bearer ${idToken}` } });
    if (!resp.ok) return { ok: false, message: 'تصدير الحركات ما كملش.' };
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'dawaya-stock-movements.csv'; a.click();
    URL.revokeObjectURL(url);
    return { ok: true, message: 'اتصدّر دفتر الحركات CSV.' };
  } catch {
    return { ok: false, message: 'مفيش اتصال بخدمة المحاسبة، التصدير ما كملش.' };
  }
}

export const newIdempotencyKey = (): string =>
  (globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `k-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
