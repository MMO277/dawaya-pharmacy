/*
 * Google sign-in error handling.
 *
 * A visitor who never pressed the Google button must never land on an
 * auth error banner. getRedirectResult() used to run on every page load
 * and surface its rejection (e.g. a stale redirect state or an
 * unauthorized-domain config problem) to every guest. The redirect result
 * is now consumed only when this tab actually started a redirect sign-in,
 * tracked with a sessionStorage flag set right before signInWithRedirect.
 *
 * Messages are deliberately generic: no raw Firebase error codes and no
 * Firebase-console instructions are shown to visitors.
 */

export const GOOGLE_REDIRECT_PENDING_KEY = 'dp-google-redirect-pending';

type FlagStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): FlagStorage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

/** Call immediately before signInWithRedirect so the return load knows. */
export function markGoogleRedirectPending(storage: FlagStorage | null = defaultStorage()): void {
  try { storage?.setItem(GOOGLE_REDIRECT_PENDING_KEY, '1'); } catch { /* ignore */ }
}

/**
 * True (once) if this tab started a redirect sign-in and is now back.
 * Clears the flag either way, so a plain visit never consumes a result
 * and never shows a redirect error.
 */
export function consumeGoogleRedirectPending(storage: FlagStorage | null = defaultStorage()): boolean {
  try {
    const pending = storage?.getItem(GOOGLE_REDIRECT_PENDING_KEY) === '1';
    if (pending) storage?.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
    return pending;
  } catch {
    return false;
  }
}

/**
 * Only a blocked popup falls back to a full-page redirect. If the user
 * closed/cancelled the popup themselves, respect that instead of
 * immediately redirecting them to Google anyway.
 */
export function shouldFallbackToRedirect(e: any): boolean {
  return String(e?.code || '').includes('popup-blocked');
}

export function authErrMsg(e: any): string {
  const code = String(e?.code || '');
  if (code.includes('popup-closed') || code.includes('cancelled') || code.includes('canceled')) {
    return 'اتقفلت نافذة تسجيل Google قبل ما تكمل.';
  }
  if (code.includes('popup-blocked')) {
    return 'المتصفح منع النافذة المنبثقة، هنحوّلك لصفحة Google.';
  }
  if (code.includes('network-request-failed')) {
    return 'مفيش اتصال بالإنترنت، اتأكد من الشبكة وجرّب تاني.';
  }
  if (code.includes('unauthorized-domain') || code.includes('operation-not-allowed')) {
    return 'تسجيل الدخول مش متاح من الرابط ده دلوقتي، كلّم إدارة دوايا لو اتكررت.';
  }
  return 'حصلت مشكلة في تسجيل Google، جرّب تاني.';
}
