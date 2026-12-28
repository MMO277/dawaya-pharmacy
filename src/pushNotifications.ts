/**
 * Pharmacy push notifications (client side).
 *
 * Two transports, one trusted server endpoint:
 * - Android APK: the native @capacitor/push-notifications plugin owns
 *   the FCM token; permission is asked only after a pharmacy account is
 *   signed in and bound to a pharmacy, the high-importance orders
 *   channel is created, and the token is registered with the trusted
 *   Dawaya server (POST https://dawaya.online/api/push/register).
 * - Web / iPhone: standard Web Push. iOS 16.4+ only allows it from the
 *   installed Home Screen app (manifest display: standalone), and the
 *   permission prompt must come from a user gesture — so subscribing
 *   happens only from the enable button in الحساب والإعدادات, never on
 *   sign-in. The subscription is created on the existing service-worker
 *   registration (public/sw.js, registered in main.tsx) and registered
 *   with the same server endpoint as platform 'web'.
 *
 * Privacy invariants:
 * - Registration bodies are exactly { token, platform, app, pharmacyId }
 *   (Android) or { subscription: { endpoint, keys }, platform, app,
 *   pharmacyId } (web). The server verifies from Firestore that this
 *   account really is a member of that pharmacy before storing
 *   anything, and tokens/subscriptions live in a server-only collection
 *   clients can neither read nor write. The VAPID *public* key below is
 *   public by design; the private key exists only as a main-server
 *   secret and never ships in this repo.
 * - Notification copy is chosen server-side and is generic ("new order"):
 *   no patient name, items, chat or prescription content ever rides FCM
 *   or Web Push or shows on the lock screen.
 * - Signing out (or disabling in settings) unregisters this device
 *   first, so a shared phone stops receiving the previous pharmacy's
 *   alerts.
 * - Everything is best-effort: push must never block sign-in or orders.
 */

export const PHARMACY_PUSH_CHANNEL_ID = 'dawaya_pharmacy_orders';
export const PHARMACY_PUSH_REGISTER_URL = 'https://dawaya.online/api/push/register';
export const PHARMACY_PUSH_UNREGISTER_URL = 'https://dawaya.online/api/push/unregister';

// VAPID public key (base64url, uncompressed P-256 point). Public by
// design — browsers need it to subscribe; signing uses the private key
// that only the main Dawaya server holds.
export const PHARMACY_WEB_PUSH_VAPID_PUBLIC_KEY =
  'BIEcangyh2MThUaUHTgaqSxHrSAHfxSFP9q79zc9GbaozxE0Jk0m0wTfzhF3WjjnC1jDtzmI-zuvXzHKAsD5kEk';

// Not dp-* keys: App.tsx wipes legacy dp-* state on every mount. These
// records are only { uid, pharmacyId, token|endpoint } for this device
// so sign-out can unregister exactly this device; they hold no
// patient/order data and are removed on unregister.
const STORAGE_KEY = 'dawaya-pharmacy-push-v1';
const WEB_STORAGE_KEY = 'dawaya-pharmacy-web-push-v1';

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

export interface PharmacyWebPushRegistration {
  subscription: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  };
  platform: 'web';
  app: 'pharmacy';
  pharmacyId: string;
}

const cleanId = (v: unknown): string =>
  (typeof v === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(v.trim()) ? v.trim() : '');

/** Pure validation of the exact Android registration body (unit-tested). */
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

const cleanBase64Url = (v: unknown, min: number, max: number): string => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s.length >= min && s.length <= max && /^[A-Za-z0-9_-]+$/.test(s) ? s : '';
};

/**
 * Pure validation of the exact web registration body from a
 * PushSubscription.toJSON() shape (unit-tested). Only the endpoint and
 * the two encryption keys are sent — never expirationTime or anything
 * else the browser attached.
 */
export function buildPharmacyWebPushRegistration(
  subscription: unknown,
  pharmacyId: unknown,
): PharmacyWebPushRegistration | null {
  const id = cleanId(pharmacyId);
  if (!id || !subscription || typeof subscription !== 'object') return null;
  const sub = subscription as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const endpoint = typeof sub.endpoint === 'string' ? sub.endpoint.trim() : '';
  if (!endpoint || endpoint.length > 2048 || /[\s"'<>]/.test(endpoint)) return null;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
  } catch { return null; }
  // p256dh is a 65-byte uncompressed point (~87 base64url chars); auth
  // is a 16-byte secret (~22 chars). Bound both, charset-checked.
  const p256dh = cleanBase64Url(sub.keys?.p256dh, 40, 200);
  const auth = cleanBase64Url(sub.keys?.auth, 8, 64);
  if (!p256dh || !auth) return null;
  return {
    subscription: { endpoint, keys: { p256dh, auth } },
    platform: 'web',
    app: 'pharmacy',
    pharmacyId: id,
  };
}

/** base64url -> bytes, for pushManager.subscribe applicationServerKey. */
export function urlBase64ToUint8Array(base64Url: string): Uint8Array {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** iPhone/iPad Safari (incl. iPadOS desktop UA with touch). */
export function isIosDevice(userAgent: string, platform = '', maxTouchPoints = 0): boolean {
  if (/iPad|iPhone|iPod/.test(userAgent)) return true;
  return platform === 'MacIntel' && maxTouchPoints > 1;
}

export type WebPushSupport =
  | 'native'        // Android APK: FCM path owns notifications
  | 'ios-install'   // iOS browser tab: must Add to Home Screen first
  | 'unsupported'   // no service worker / PushManager / Notification
  | 'denied'        // permission blocked in device/browser settings
  | 'ready';        // can ask (or already granted) from the button

/** Pure support classification for the settings card (unit-tested). */
export function classifyWebPushSupport(env: {
  isNative: boolean;
  isIos: boolean;
  standalone: boolean;
  supported: boolean;
  permission: string;
}): WebPushSupport {
  if (env.isNative) return 'native';
  // iOS exposes PushManager only inside the installed Home Screen app
  // (16.4+); in a Safari tab it is absent, so "unsupported" on iOS
  // means "install first", not "this phone can never".
  if (env.isIos && !env.standalone) return 'ios-install';
  if (!env.supported) return env.isIos ? 'ios-install' : 'unsupported';
  if (env.permission === 'denied') return 'denied';
  return 'ready';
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
interface StoredWebRegistration { uid: string; pharmacyId: string; endpoint: string }

function readStoredJson<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch { return null; }
}

function writeStoredJson(key: string, value: unknown): void {
  try {
    if (value) window.localStorage.setItem(key, JSON.stringify(value));
    else window.localStorage.removeItem(key);
  } catch { /* private mode: sign-out unregister falls back to memory */ }
}

function readStored(): StoredRegistration | null {
  const parsed = readStoredJson<Partial<StoredRegistration>>(STORAGE_KEY);
  if (!parsed?.uid || !parsed.pharmacyId || !parsed.token) return null;
  return { uid: String(parsed.uid), pharmacyId: String(parsed.pharmacyId), token: String(parsed.token) };
}

function writeStored(value: StoredRegistration | null): void {
  writeStoredJson(STORAGE_KEY, value);
}

function readStoredWeb(): StoredWebRegistration | null {
  const parsed = readStoredJson<Partial<StoredWebRegistration>>(WEB_STORAGE_KEY);
  if (!parsed?.uid || !parsed.pharmacyId || !parsed.endpoint) return null;
  return { uid: String(parsed.uid), pharmacyId: String(parsed.pharmacyId), endpoint: String(parsed.endpoint) };
}

function writeStoredWeb(value: StoredWebRegistration | null): void {
  writeStoredJson(WEB_STORAGE_KEY, value);
}

let memoryToken = '';
let memoryWeb: PharmacyWebPushRegistration | null = null;

async function postRegistration(
  user: PushAccount,
  url: string,
  body: PharmacyPushRegistration | PharmacyWebPushRegistration,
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
 * Start Android push for a signed-in pharmacy account. Safe to call on
 * every sign-in/session restore; returns a cleanup that removes
 * listeners. No-ops on web (Web Push needs the settings-button gesture)
 * and when permission is denied (in-app alerts still work).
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

// ---------------------------------------------------------------------
// Web Push (iPhone Home Screen app + desktop/mobile browsers)
// ---------------------------------------------------------------------

function isNativeShell(): boolean {
  try {
    const cap = (window as any).Capacitor;
    return Boolean(cap?.isNativePlatform?.());
  } catch { return false; }
}

function webPushEnv() {
  const nav = window.navigator as Navigator & { standalone?: boolean };
  const standalone = Boolean(nav.standalone)
    || window.matchMedia?.('(display-mode: standalone)').matches === true;
  const supported = 'serviceWorker' in nav && 'PushManager' in window && 'Notification' in window;
  return {
    isNative: isNativeShell(),
    isIos: isIosDevice(nav.userAgent || '', nav.platform || '', nav.maxTouchPoints || 0),
    standalone,
    supported,
    permission: supported ? Notification.permission : 'default',
  };
}

export interface WebPushStatus {
  support: WebPushSupport;
  /** This device is subscribed AND registered for this account+pharmacy. */
  enabled: boolean;
}

/** Current state for the settings card; never prompts. */
export async function getPharmacyWebPushStatus(options: {
  user: PushAccount | null | undefined;
  pharmacyId: string;
}): Promise<WebPushStatus> {
  const support = classifyWebPushSupport(webPushEnv());
  if (support !== 'ready' || !options.user?.uid) return { support, enabled: false };
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    const stored = readStoredWeb();
    const enabled = Boolean(subscription && stored
      && stored.uid === options.user.uid
      && stored.pharmacyId === options.pharmacyId
      && stored.endpoint === subscription.endpoint);
    return { support, enabled };
  } catch {
    return { support, enabled: false };
  }
}

async function existingServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
  // main.tsx registers ./sw.js on load; subscribe on that registration.
  // serviceWorker.ready only as a fallback while it is still installing.
  const existing = await navigator.serviceWorker.getRegistration();
  if (existing) return existing;
  return navigator.serviceWorker.ready.catch(() => null);
}

function sameApplicationServerKey(subscription: PushSubscription): boolean {
  try {
    const current = subscription.options?.applicationServerKey;
    if (!current) return true; // browser did not expose it; keep the sub
    const expected = urlBase64ToUint8Array(PHARMACY_WEB_PUSH_VAPID_PUBLIC_KEY);
    const actual = new Uint8Array(current as ArrayBuffer);
    return actual.length === expected.length
      && actual.every((byte, i) => byte === expected[i]);
  } catch { return true; }
}

export type WebPushEnableResult =
  | { ok: true }
  | { ok: false; reason: 'ios-install' | 'unsupported' | 'denied' | 'no-pharmacy' | 'register-failed' | 'error' };

/**
 * Enable Web Push for this device. MUST be called from a user gesture
 * (the settings button): iOS only shows the permission prompt from a
 * tap inside the installed Home Screen app. Permission is requested
 * before any other await so the gesture is still live.
 */
export async function enablePharmacyWebPush(options: {
  user: PushAccount | null | undefined;
  pharmacyId: string;
}): Promise<WebPushEnableResult> {
  const { user, pharmacyId } = options;
  if (!user?.uid || !cleanId(pharmacyId)) return { ok: false, reason: 'no-pharmacy' };
  const support = classifyWebPushSupport(webPushEnv());
  if (support === 'ios-install') return { ok: false, reason: 'ios-install' };
  if (support === 'native' || support === 'unsupported') return { ok: false, reason: 'unsupported' };
  if (support === 'denied') return { ok: false, reason: 'denied' };
  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return { ok: false, reason: 'denied' };
    const registration = await existingServiceWorkerRegistration();
    if (!registration?.pushManager) return { ok: false, reason: 'unsupported' };
    let subscription = await registration.pushManager.getSubscription();
    if (subscription && !sameApplicationServerKey(subscription)) {
      // Subscribed under an old VAPID key: the server could never sign
      // for it, so replace it instead of registering a dead endpoint.
      await subscription.unsubscribe().catch(() => false);
      subscription = null;
    }
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(PHARMACY_WEB_PUSH_VAPID_PUBLIC_KEY),
      });
    }
    const body = buildPharmacyWebPushRegistration(subscription.toJSON(), pharmacyId);
    if (!body) return { ok: false, reason: 'error' };
    memoryWeb = body;
    const registered = await postRegistration(user, PHARMACY_PUSH_REGISTER_URL, body);
    if (!registered) return { ok: false, reason: 'register-failed' };
    writeStoredWeb({ uid: user.uid, pharmacyId, endpoint: body.subscription.endpoint });
    return { ok: true };
  } catch {
    return { ok: false, reason: 'error' };
  }
}

/**
 * Silent re-register on sign-in/session restore for a device that
 * already enabled Web Push for this account+pharmacy (endpoint may have
 * rotated via pushsubscriptionchange). Never prompts and never creates
 * a subscription — that stays behind the settings-button gesture.
 */
export async function refreshPharmacyWebPush(options: {
  user: PushAccount | null | undefined;
  pharmacyId: string;
}): Promise<void> {
  const { user, pharmacyId } = options;
  if (!user?.uid || !cleanId(pharmacyId)) return;
  const stored = readStoredWeb();
  if (!stored || stored.uid !== user.uid || stored.pharmacyId !== pharmacyId) return;
  if (classifyWebPushSupport(webPushEnv()) !== 'ready') return;
  if (Notification.permission !== 'granted') return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    if (!subscription) return;
    const body = buildPharmacyWebPushRegistration(subscription.toJSON(), pharmacyId);
    if (!body) return;
    memoryWeb = body;
    if (body.subscription.endpoint === stored.endpoint) return; // unchanged
    const ok = await postRegistration(user, PHARMACY_PUSH_REGISTER_URL, body);
    if (ok) writeStoredWeb({ uid: user.uid, pharmacyId, endpoint: body.subscription.endpoint });
  } catch { /* best-effort; the settings button can re-enable */ }
}

/**
 * Disable Web Push on this device (settings button): unregister with
 * the server, then drop the browser subscription itself so no endpoint
 * for this pharmacy survives on a shared phone.
 */
export async function disablePharmacyWebPush(options: {
  user: PushAccount | null | undefined;
  pharmacyId: string;
}): Promise<boolean> {
  const { user, pharmacyId } = options;
  const stored = readStoredWeb();
  writeStoredWeb(null);
  let subscription: PushSubscription | null = null;
  try {
    const registration = await navigator.serviceWorker?.getRegistration?.();
    subscription = (await registration?.pushManager.getSubscription()) || null;
  } catch { /* fall through to the stored/memory body */ }
  const body = (subscription
    ? buildPharmacyWebPushRegistration(subscription.toJSON(), pharmacyId || stored?.pharmacyId)
    : null) || memoryWeb;
  memoryWeb = null;
  if (user?.uid && body) {
    await Promise.race([
      postRegistration(user, PHARMACY_PUSH_UNREGISTER_URL, body),
      new Promise((resolve) => { window.setTimeout(resolve, 3000); }),
    ]).catch(() => {});
  }
  if (subscription) return subscription.unsubscribe().catch(() => false);
  return true;
}

/**
 * Unregister this device (Android FCM and/or Web Push) before sign-out
 * so the next account on a shared phone never receives this pharmacy's
 * alerts. Best-effort and bounded: sign-out must not hang on push.
 */
export async function unregisterPharmacyPush(user: PushAccount | null | undefined): Promise<void> {
  const stored = readStored();
  const token = memoryToken || stored?.token || '';
  const pharmacyId = stored?.pharmacyId || '';
  memoryToken = '';
  writeStored(null);
  const jobs: Promise<unknown>[] = [];
  if (user?.uid && token && pharmacyId) {
    const body = buildPharmacyPushRegistration(token, pharmacyId);
    if (body) jobs.push(postRegistration(user, PHARMACY_PUSH_UNREGISTER_URL, body));
  }
  // Web: same device may hold a browser subscription instead of (or in
  // addition to) an FCM token. Only touch it if this device enabled it.
  const storedWeb = readStoredWeb();
  if (storedWeb || memoryWeb) {
    jobs.push(disablePharmacyWebPush({
      user,
      pharmacyId: storedWeb?.pharmacyId || memoryWeb?.pharmacyId || '',
    }));
  }
  if (!jobs.length) return;
  await Promise.race([
    Promise.allSettled(jobs),
    new Promise((resolve) => { window.setTimeout(resolve, 3000); }),
  ]).catch(() => {});
}
