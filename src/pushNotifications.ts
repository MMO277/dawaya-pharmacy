/**
 * Pharmacy push notifications (client side, Android APK only).
 *
 * A locked pharmacy phone must hear about a new order. The native
 * @capacitor/push-notifications plugin owns the FCM token; this module
 * asks for the Android 13+ notification permission only after a pharmacy
 * account is signed in and bound to a pharmacy, creates the
 * high-importance orders channel, and registers the token with the
 * trusted Dawaya server (POST https://dawaya.online/api/push/register).
 *
 * Privacy invariants:
 * - The registration body is exactly { token, platform, app, pharmacyId }.
 *   The server verifies from Firestore that this account really is a
 *   member of that pharmacy before storing anything, and the token lives
 *   in a server-only collection clients can neither read nor write.
 * - Notification copy is chosen server-side and is generic ("new order"):
 *   no patient name, items, chat or prescription content ever rides FCM
 *   or shows on the lock screen.
 * - Signing out unregisters this device first, so a shared phone stops
 *   receiving the previous pharmacy's alerts.
 * - Everything is best-effort: push must never block sign-in or orders,
 *   and on the web (no native plugin) this module is a quiet no-op.
 */

export const PHARMACY_PUSH_CHANNEL_ID = 'dawaya_pharmacy_orders';
export const PHARMACY_PUSH_REGISTER_URL = 'https://dawaya.online/api/push/register';
export const PHARMACY_PUSH_UNREGISTER_URL = 'https://dawaya.online/api/push/unregister';

// Not a dp-* key: App.tsx wipes legacy dp-* state on every mount. This
// record is only { uid, pharmacyId, token } for this device so sign-out
// can unregister exactly this token; it holds no patient/order data and
// is removed on unregister.
const STORAGE_KEY = 'dawaya-pharmacy-push-v1';

export interface PushAccount {
  uid: string;
  getIdToken?: () => Promise<string>;
}

export interface PharmacyPushRegistration {
  token: string;
  platform: 'android';
  app: 'pharmacy';
  pharmacyId: string;
}

const cleanId = (v: unknown): string =>
  (typeof v === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(v.trim()) ? v.trim() : '');

/** Pure validation of the exact registration body (unit-tested). */
export function buildPharmacyPushRegistration(
  token: unknown,
  pharmacyId: unknown,
): PharmacyPushRegistration | null {
  const t = typeof token === 'string' ? token.trim() : '';
  // FCM registration tokens are long opaque strings; bound them hard,
  // matching the server-side validator.
  if (t.length < 20 || t.length > 4096 || /[\s"'<>]/.test(t)) return null;
  const id = cleanId(pharmacyId);
  if (!id) return null;
  return { token: t, platform: 'android', app: 'pharmacy', pharmacyId: id };
}

/** High-importance channel: heads-up + sound/vibration, private on the
 * lock screen (generic copy only, redacted by Android when locked). */
export const PHARMACY_PUSH_CHANNEL = {
  id: PHARMACY_PUSH_CHANNEL_ID,
  name: 'طلبات الصيدلية',
  description: 'تنبيه فوري عند وصول طلب أو رسالة جديدة للصيدلية',
  importance: 5 as const, // IMPORTANCE_HIGH
  visibility: 0 as const, // VISIBILITY_PRIVATE
  vibration: true,
  lights: true,
};

interface StoredRegistration { uid: string; pharmacyId: string; token: string }

function readStored(): StoredRegistration | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredRegistration>;
    if (!parsed.uid || !parsed.pharmacyId || !parsed.token) return null;
    return { uid: String(parsed.uid), pharmacyId: String(parsed.pharmacyId), token: String(parsed.token) };
  } catch { return null; }
}

function writeStored(value: StoredRegistration | null): void {
  try {
    if (value) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch { /* private mode: sign-out unregister falls back to memory */ }
}

let memoryToken = '';

async function postRegistration(
  user: PushAccount,
  url: string,
  body: PharmacyPushRegistration,
): Promise<boolean> {
  try {
    if (!user?.uid || typeof user.getIdToken !== 'function') return false;
    const idToken = await user.getIdToken();
    if (!idToken) return false;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
      body: JSON.stringify(body),
      keepalive: true,
    });
    return resp.ok;
  } catch { return false; }
}

/**
 * Start push for a signed-in pharmacy account. Safe to call on every
 * sign-in/session restore; returns a cleanup that removes listeners.
 * No-ops on web and when permission is denied (in-app alerts still work).
 */
export async function initPharmacyPush(options: {
  user: PushAccount | null | undefined;
  pharmacyId: string;
  onOpenOrders?: () => void;
}): Promise<() => void> {
  const noop = () => {};
  const { user, pharmacyId } = options;
  if (!user?.uid || !cleanId(pharmacyId)) return noop;
  try {
    const { Capacitor } = await import('@capacitor/core');
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return noop;
    const { PushNotifications } = await import('@capacitor/push-notifications');

    // Android 13+ runtime permission, asked in context (pharmacy signed
    // in), never on the login screen. Denied = stay quiet, no nag loop:
    // requestPermissions is only called while Android still allows a
    // prompt ('prompt' / 'prompt-with-rationale').
    let permission = await PushNotifications.checkPermissions();
    if (permission.receive === 'prompt' || permission.receive === 'prompt-with-rationale') {
      permission = await PushNotifications.requestPermissions();
    }
    if (permission.receive !== 'granted') return noop;

    await PushNotifications.createChannel({ ...PHARMACY_PUSH_CHANNEL }).catch(() => {});

    const handles = await Promise.all([
      PushNotifications.addListener('registration', (token) => {
        const body = buildPharmacyPushRegistration(token?.value, pharmacyId);
        if (!body) return;
        memoryToken = body.token;
        // Same device + same account + same pharmacy already registered:
        // skip the server round-trip. A rotated token, a different
        // account or a different pharmacy always re-registers (the
        // server rebinds the token and drops the old binding).
        const stored = readStored();
        if (stored && stored.uid === user.uid
          && stored.pharmacyId === pharmacyId && stored.token === body.token) return;
        void postRegistration(user, PHARMACY_PUSH_REGISTER_URL, body).then((ok) => {
          if (ok) writeStored({ uid: user.uid, pharmacyId, token: body.token });
        });
      }),
      PushNotifications.addListener('registrationError', () => {
        // No Play Services / blocked: in-app alerts remain the fallback.
      }),
      PushNotifications.addListener('pushNotificationActionPerformed', () => {
        // Tap opens the orders tab. The payload carries no patient data,
        // so there is nothing sensitive to route on.
        try { options.onOpenOrders?.(); } catch { /* ignore */ }
      }),
    ]);
    await PushNotifications.register();
    return () => { handles.forEach((h) => { void h.remove().catch(() => {}); }); };
  } catch {
    return noop; // older APK without the plugin: stay quiet
  }
}

/**
 * Unregister this device before sign-out so the next account on a shared
 * phone never receives this pharmacy's alerts. Best-effort and bounded:
 * sign-out must not hang on push.
 */
export async function unregisterPharmacyPush(user: PushAccount | null | undefined): Promise<void> {
  const stored = readStored();
  const token = memoryToken || stored?.token || '';
  const pharmacyId = stored?.pharmacyId || '';
  memoryToken = '';
  writeStored(null);
  if (!user?.uid || !token || !pharmacyId) return;
  const body = buildPharmacyPushRegistration(token, pharmacyId);
  if (!body) return;
  await Promise.race([
    postRegistration(user, PHARMACY_PUSH_UNREGISTER_URL, body),
    new Promise((resolve) => { window.setTimeout(resolve, 3000); }),
  ]).catch(() => {});
}
