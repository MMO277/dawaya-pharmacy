/**
 * Camera barcode scanning — STAGING ONLY (2026-12-26 track).
 *
 * Uses the browser's native BarcodeDetector (no new dependency,
 * nothing paid). The inventory search button stays exactly as it
 * was — disabled, "غير متاح بعد" — unless this build is explicitly
 * a staging build (VITE_APP_ENV=staging AND
 * VITE_BARCODE_SCANNER_STAGING=1). Production visuals do not
 * change; showing the scanner to real pharmacies needs
 * before/after screenshots and Mostafa's approval first.
 *
 * Manual entry is always available next to the camera, including
 * when the camera is unsupported or permission is denied.
 */

export const BARCODE_SCANNER_STAGING_ENABLED: boolean =
  (import.meta as any).env?.VITE_APP_ENV === 'staging'
  && (import.meta as any).env?.VITE_BARCODE_SCANNER_STAGING === '1';

export interface NormalizedBarcode {
  ok: boolean;
  value: string;
  /** EAN-13/EAN-8/UPC-A check digit result; null when not applicable. */
  checksumOk: boolean | null;
  error?: string;
}

function eanChecksumOk(digits: string): boolean | null {
  if (![8, 12, 13].includes(digits.length)) return null;
  const nums = digits.split('').map(Number);
  const check = nums.pop() as number;
  // Weights alternate 3/1 from the right (EAN-13, EAN-8, UPC-A).
  let sum = 0;
  nums.reverse().forEach((n, i) => { sum += n * (i % 2 === 0 ? 3 : 1); });
  return (10 - (sum % 10)) % 10 === check;
}

/** Normalize a scanned/typed barcode for inventory search. */
export function normalizeBarcode(raw: unknown): NormalizedBarcode {
  const value = String(raw ?? '').replace(/[\s-]+/g, '').trim();
  if (!value) return { ok: false, value, checksumOk: null, error: 'اكتب الباركود أو امسحه بالكاميرا.' };
  if (!/^\d+$/.test(value)) {
    return { ok: false, value, checksumOk: null, error: 'الباركود لازم يكون أرقام بس.' };
  }
  if (value.length < 8 || value.length > 14) {
    return { ok: false, value, checksumOk: null, error: 'طول الباركود مش مظبوط (من ٨ لـ١٤ رقم).' };
  }
  return { ok: true, value, checksumOk: eanChecksumOk(value) };
}

export function barcodeDetectorSupported(win: any = globalThis): boolean {
  return Boolean(win && typeof win.BarcodeDetector === 'function'
    && win.navigator?.mediaDevices?.getUserMedia);
}

/** First usable barcode from a BarcodeDetector result list. */
export function pickBarcode(results: unknown): NormalizedBarcode | null {
  if (!Array.isArray(results)) return null;
  for (const r of results) {
    const normalized = normalizeBarcode((r as any)?.rawValue);
    if (normalized.ok) return normalized;
  }
  return null;
}

/** Plain Arabic message per camera failure; manual entry always works. */
export function scannerErrorMessage(error: unknown): string {
  const name = String((error as any)?.name || '');
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'إذن الكاميرا اترفض، فالمسح مش هيشتغل. اكتب الباركود يدويًا تحت، أو اسمح بالكاميرا من إعدادات المتصفح وجرب تاني.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'مفيش كاميرا متاحة على الجهاز ده. اكتب الباركود يدويًا تحت.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'الكاميرا مشغولة في تطبيق تاني. اقفله وجرب تاني، أو اكتب الباركود يدويًا.';
    case 'OverconstrainedError':
      return 'الكاميرا الخلفية مش متاحة بالإعدادات دي. اكتب الباركود يدويًا تحت.';
    case 'SecurityError':
      return 'المسح بالكاميرا محتاج اتصال آمن (https). اكتب الباركود يدويًا تحت.';
    case 'BarcodeDetectorUnsupported':
      return 'المتصفح ده مش بيدعم مسح الباركود بالكاميرا. اكتب الباركود يدويًا تحت.';
    default:
      return 'تعذر تشغيل الكاميرا. اكتب الباركود يدويًا تحت.';
  }
}

export const BARCODE_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39'];
