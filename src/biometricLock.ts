/**
 * Biometric app lock (Android app only).
 *
 * This is a lock over an already-saved Firebase session: it never creates a
 * session, never sees or stores tokens, and is opt-in per account after the
 * first Google sign-in. The native shell (DawayaBiometricLock.java, injected
 * into the generated Android project by scripts/patch-android-biometric.mjs
 * on every `cap sync`) owns the full-screen lock overlay and the AndroidX
 * BiometricPrompt; this module only talks to its bridge
 * (window.DawayaBiometricBridge). Web builds and older shells do not expose
 * the bridge, so every helper here quietly reports "unavailable" and the UI
 * hides the option instead of breaking.
 */

import { Capacitor } from '@capacitor/core';

export interface BiometricStatus {
  /** Device has biometric hardware with something enrolled (BIOMETRIC_STRONG). */
  available: boolean;
  enrolled: boolean;
  /** Raw BiometricManager.canAuthenticate code. */
  code: number;
  /** Lock currently enabled on this device. */
  enabled: boolean;
  /** Account the lock was enabled for (binding only, never a credential). */
  uid: string;
}

export interface BiometricResult {
  ok: boolean;
  code: string;
  message: string;
}

interface DawayaBiometricBridge {
  biometricStatus: () => string;
  isBiometricLockEnabled: () => boolean;
  setBiometricLockEnabled: (enabled: boolean, uid: string) => boolean;
  authenticateBiometric: (title: string, subtitle: string) => boolean;
  biometricFallbackAcknowledged: () => void;
  clearBiometricLock: () => void;
}

function bridge(): DawayaBiometricBridge | null {
  if (typeof window === 'undefined') return null;
  if (!Capacitor.isNativePlatform()) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const b = (window as any).DawayaBiometricBridge;
  if (!b || typeof b.biometricStatus !== 'function' || typeof b.authenticateBiometric !== 'function') {
    return null;
  }
  return b as DawayaBiometricBridge;
}

/** True only inside the Android app shell that ships the biometric bridge. */
export function hasBiometricBridge(): boolean {
  return bridge() !== null;
}

/** True inside any Dawaya Android shell (including pre-biometric ones). */
export function isAndroidAppShell(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export function biometricStatus(): BiometricStatus | null {
  const b = bridge();
  if (!b) return null;
  try {
    const parsed = JSON.parse(b.biometricStatus());
    return {
      available: parsed?.available === true,
      enrolled: parsed?.enrolled === true,
      code: typeof parsed?.code === 'number' ? parsed.code : -1,
      enabled: parsed?.enabled === true,
      uid: typeof parsed?.uid === 'string' ? parsed.uid : '',
    };
  } catch {
    return null;
  }
}

export function isBiometricLockEnabled(): boolean {
  const b = bridge();
  if (!b) return false;
  try {
    return b.isBiometricLockEnabled() === true;
  } catch {
    return false;
  }
}

let promptInFlight = false;

/**
 * Shows the native BiometricPrompt (fingerprint/face, with the device
 * PIN/pattern as fallback on Android 11+). Resolves, never rejects.
 */
export function authenticateBiometric(
  title = 'تأكيد الهوية',
  subtitle = 'استخدم بصمتك أو قفل الموبايل',
): Promise<BiometricResult> {
  const b = bridge();
  if (!b) {
    return Promise.resolve({ ok: false, code: 'unavailable', message: 'Biometric bridge is not present in this shell.' });
  }
  if (promptInFlight) {
    return Promise.resolve({ ok: false, code: 'busy', message: 'A biometric prompt is already open.' });
  }
  promptInFlight = true;
  return new Promise<BiometricResult>((resolve) => {
    let settled = false;
    const finish = (r: BiometricResult) => {
      if (settled) return;
      settled = true;
      promptInFlight = false;
      window.clearTimeout(timer);
      resolve(r);
    };
    const timer = window.setTimeout(
      () => finish({ ok: false, code: 'timeout', message: 'No answer from the biometric prompt.' }),
      120000,
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__onAndroidBiometricResult = (raw: string) => {
      try {
        const parsed = JSON.parse(raw);
        finish({
          ok: parsed?.ok === true,
          code: typeof parsed?.code === 'string' ? parsed.code : 'unknown',
          message: typeof parsed?.message === 'string' ? parsed.message : '',
        });
      } catch {
        finish({ ok: false, code: 'bad-response', message: String(raw).slice(0, 200) });
      }
    };
    try {
      if (!b.authenticateBiometric(title, subtitle)) {
        finish({ ok: false, code: 'start-failed', message: 'The biometric prompt could not start.' });
      }
    } catch (e) {
      finish({ ok: false, code: 'start-failed', message: String((e as Error)?.message || e) });
    }
  });
}

/**
 * Enables the lock for this account after a confirming prompt, so nobody
 * turns it on for a fingerprint that does not actually work on this phone.
 */
export async function enableBiometricLock(uid: string): Promise<BiometricResult> {
  const b = bridge();
  if (!b || !uid) return { ok: false, code: 'unavailable', message: 'Biometric lock is not available here.' };
  const status = biometricStatus();
  if (!status?.available) {
    return { ok: false, code: 'no-biometric', message: 'No enrolled fingerprint or face on this device.' };
  }
  const confirmed = await authenticateBiometric('تفعيل قفل البصمة', 'أكد ببصمتك عشان نقفل دوايا صيدليات بيها');
  if (!confirmed.ok) return confirmed;
  try {
    const saved = b.setBiometricLockEnabled(true, uid);
    return saved
      ? { ok: true, code: 'enabled', message: '' }
      : { ok: false, code: 'save-failed', message: 'Could not save the biometric lock setting.' };
  } catch (e) {
    return { ok: false, code: 'save-failed', message: String((e as Error)?.message || e) };
  }
}

/** Disables the lock after a confirming prompt. */
export async function disableBiometricLock(): Promise<BiometricResult> {
  const b = bridge();
  if (!b) return { ok: false, code: 'unavailable', message: 'Biometric lock is not available here.' };
  const confirmed = await authenticateBiometric('إيقاف قفل البصمة', 'أكد ببصمتك عشان نوقف قفل البصمة');
  if (!confirmed.ok) return confirmed;
  try {
    b.setBiometricLockEnabled(false, '');
    return { ok: true, code: 'disabled', message: '' };
  } catch (e) {
    return { ok: false, code: 'save-failed', message: String((e as Error)?.message || e) };
  }
}

/**
 * Clears the lock binding without a prompt. Used on normal sign-out: the
 * next account on this phone must never inherit the previous one's lock.
 */
export function clearBiometricLockBinding(): void {
  const b = bridge();
  if (!b) return;
  try {
    b.clearBiometricLock();
  } catch {
    /* best effort: sign-out must not fail because of the lock */
  }
}

/**
 * The native lock screen's "الدخول بحساب جوجل" fallback calls
 * window.__dawayaBiometricFallbackGoogle. The overlay stays up until the
 * handler finishes (sign-out + auth modal) and we acknowledge, so the saved
 * session is never visible before the fallback completes.
 */
export function registerBiometricFallbackHandler(handler: () => Promise<void>): void {
  if (typeof window === 'undefined') return;
  let running = false;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (window as any).__dawayaBiometricFallbackGoogle = () => {
    if (running) return;
    running = true;
    void (async () => {
      try {
        await handler();
      } catch {
        /* the handler owns its errors; the overlay must still come down */
      } finally {
        running = false;
        const b = bridge();
        try {
          b?.biometricFallbackAcknowledged();
        } catch {
          /* shell without the bridge: nothing to acknowledge */
        }
      }
    })();
  };
}

/** Plain Egyptian-Arabic message for a biometric result code. */
export function biometricErrorMessageAr(code: string): string {
  switch (code) {
    case 'user-cancelled':
    case 'negative-button':
      return 'اتلغت محاولة البصمة. تقدر تجرب تاني أو تدخل بحساب جوجل.';
    case 'lockout':
      return 'محاولات بصمة غلط كتير، فالبصمة وقفت شوية. استنى لحظات وجرب تاني، أو ادخل بقفل الموبايل أو حساب جوجل.';
    case 'lockout-permanent':
      return 'البصمة اتقفلت بعد محاولات غلط كتير. افتح بقفل الموبايل أو ادخل بحساب جوجل.';
    case 'no-biometric':
      return 'مفيش بصمة متسجلة على الموبايل ده. سجّل بصمتك من إعدادات الجهاز الأول.';
    case 'no-hardware':
      return 'الموبايل ده ما فيهوش بصمة، فالقفل مش متاح عليه.';
    case 'hw-unavailable':
      return 'حساس البصمة مش متاح دلوقتي. جرب تاني بعد لحظات أو ادخل بحساب جوجل.';
    case 'timeout':
      return 'محاولة البصمة خدت وقت طويل. جرب تاني.';
    case 'unavailable':
      return 'قفل البصمة محتاج أحدث نسخة من تطبيق دوايا صيدليات. حدّث التطبيق وجرب تاني.';
    default:
      return 'تعذر تأكيد البصمة. جرب تاني أو ادخل بحساب جوجل.';
  }
}
