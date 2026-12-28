import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PHARMACY_PUSH_CHANNEL, PHARMACY_PUSH_CHANNEL_ID,
  PHARMACY_PUSH_REGISTER_URL, PHARMACY_PUSH_UNREGISTER_URL,
  PHARMACY_WEB_PUSH_VAPID_PUBLIC_KEY,
  buildPharmacyPushRegistration, buildPharmacyWebPushRegistration,
  urlBase64ToUint8Array, isIosDevice, classifyWebPushSupport,
} from '../src/pushNotifications.ts';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const TOKEN = 'fcm-token-' + 'x'.repeat(120);

test('registration body is exactly token+platform+app+pharmacyId, bound to the pharmacy', () => {
  assert.deepEqual(buildPharmacyPushRegistration(TOKEN, 'ph-1'), {
    token: TOKEN, platform: 'android', app: 'pharmacy', pharmacyId: 'ph-1',
  });
  // No pharmacy binding = no registration (owner/admin alone never gets
  // order alerts); malformed tokens/ids are rejected before any request.
  assert.equal(buildPharmacyPushRegistration(TOKEN, ''), null);
  assert.equal(buildPharmacyPushRegistration(TOKEN, '../other'), null);
  assert.equal(buildPharmacyPushRegistration('short', 'ph-1'), null);
  assert.equal(buildPharmacyPushRegistration(`${TOKEN} has space`, 'ph-1'), null);
  assert.equal(buildPharmacyPushRegistration(null, 'ph-1'), null);
});

test('channel is high-importance and private on the lock screen', () => {
  assert.equal(PHARMACY_PUSH_CHANNEL_ID, 'dawaya_pharmacy_orders');
  assert.equal(PHARMACY_PUSH_CHANNEL.id, PHARMACY_PUSH_CHANNEL_ID);
  assert.equal(PHARMACY_PUSH_CHANNEL.importance, 5);
  assert.equal(PHARMACY_PUSH_CHANNEL.visibility, 0);
  assert.equal(PHARMACY_PUSH_CHANNEL.vibration, true);
});

test('client asks permission in context, registers server-side, unregisters on sign-out', () => {
  const src = read('src/pushNotifications.ts');
  assert.ok(src.includes('checkPermissions()'));
  assert.ok(src.includes('requestPermissions()'));
  assert.ok(src.includes('createChannel'));
  assert.equal(new URL(PHARMACY_PUSH_REGISTER_URL).origin, 'https://dawaya.online');
  assert.equal(new URL(PHARMACY_PUSH_REGISTER_URL).pathname, '/api/push/register');
  assert.equal(new URL(PHARMACY_PUSH_UNREGISTER_URL).origin, 'https://dawaya.online');
  assert.equal(new URL(PHARMACY_PUSH_UNREGISTER_URL).pathname, '/api/push/unregister');
  // Token goes to the trusted server with the account ID token, never to
  // a client-writable Firestore collection.
  assert.ok(!src.includes('pushDevices'));
  assert.ok(!/setDoc|addDoc|updateDoc/.test(src));
  const app = read('src/App.tsx');
  assert.ok(app.includes("role !== 'pharmacy' || !pharmacyId"));
  assert.ok(app.includes('unregisterPharmacyPush(user)'));
  // Stale "push not enabled" copy is gone.
  assert.ok(!app.includes('إشعارات Push لسه مش مفعّلة'));
});

test('APK build wires FCM: plugin, google-services, permission, default channel', () => {
  // The android/ project is generated fresh in CI; the cap-sync hook
  // patches the manifest and fails closed if plugin/gradle wiring drifts.
  const patch = read('scripts/patch-android-push.mjs');
  for (const needle of [
    '@capacitor/push-notifications',
    'com.google.gms:google-services',
    "apply plugin: 'com.google.gms.google-services'",
    'android.permission.POST_NOTIFICATIONS',
    'com.google.firebase.messaging.default_notification_channel_id',
    'dawaya_pharmacy_orders',
  ]) assert.ok(patch.includes(needle), needle);
  const workflow = read('.github/workflows/build-apk.yml');
  assert.ok(workflow.includes('resources/google-services.json'));
  assert.ok(workflow.includes('npx cap sync android'));
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.dependencies['@capacitor/push-notifications']);
  assert.equal(pkg.scripts['capacitor:sync:after'], 'node scripts/patch-android-push.mjs && node scripts/patch-android-biometric.mjs');
  const config = read('capacitor.config.ts');
  assert.ok(config.includes('PushNotifications'));
  assert.ok(!config.includes('LocalNotifications'));
});

const WEB_SUB = {
  endpoint: 'https://push.example.test/send/abc123',
  expirationTime: null,
  keys: { p256dh: 'B' + 'a'.repeat(86), auth: 'c'.repeat(22) },
};

test('web registration body is exactly subscription+platform web+app+pharmacyId', () => {
  assert.deepEqual(buildPharmacyWebPushRegistration(WEB_SUB, 'ph-1'), {
    subscription: {
      endpoint: WEB_SUB.endpoint,
      keys: { p256dh: WEB_SUB.keys.p256dh, auth: WEB_SUB.keys.auth },
    },
    platform: 'web', app: 'pharmacy', pharmacyId: 'ph-1',
  });
  // expirationTime / extra browser fields never ride along.
  assert.ok(!('expirationTime' in buildPharmacyWebPushRegistration(WEB_SUB, 'ph-1')!.subscription));
  assert.equal(buildPharmacyWebPushRegistration(WEB_SUB, ''), null);
  assert.equal(buildPharmacyWebPushRegistration(WEB_SUB, '../other'), null);
  assert.equal(buildPharmacyWebPushRegistration({ ...WEB_SUB, endpoint: 'http://push.example.test/x' }, 'ph-1'), null);
  assert.equal(buildPharmacyWebPushRegistration({ ...WEB_SUB, endpoint: 'https://user:pass@push.example.test/x' }, 'ph-1'), null);
  assert.equal(buildPharmacyWebPushRegistration({ endpoint: WEB_SUB.endpoint, keys: { p256dh: 'short', auth: WEB_SUB.keys.auth } }, 'ph-1'), null);
  assert.equal(buildPharmacyWebPushRegistration({ endpoint: WEB_SUB.endpoint }, 'ph-1'), null);
  assert.equal(buildPharmacyWebPushRegistration(null, 'ph-1'), null);
});

test('VAPID public key decodes to an uncompressed P-256 point', () => {
  const bytes = urlBase64ToUint8Array(PHARMACY_WEB_PUSH_VAPID_PUBLIC_KEY);
  assert.equal(bytes.length, 65);
  assert.equal(bytes[0], 0x04);
  // Only the public key ships; no private-key material in the client.
  const src = read('src/pushNotifications.ts');
  assert.ok(!/privateKey|VAPID_PRIVATE/.test(src));
});

test('iOS needs the Home Screen app; classification drives the card', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15';
  assert.equal(isIosDevice(iphone), true);
  assert.equal(isIosDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel', 5), true);
  assert.equal(isIosDevice('Mozilla/5.0 (Linux; Android 14)'), false);
  const base = { isNative: false, isIos: true, standalone: false, supported: false, permission: 'default' };
  assert.equal(classifyWebPushSupport(base), 'ios-install');
  assert.equal(classifyWebPushSupport({ ...base, standalone: true, supported: true }), 'ready');
  assert.equal(classifyWebPushSupport({ ...base, standalone: true, supported: false }), 'ios-install');
  assert.equal(classifyWebPushSupport({ ...base, standalone: true, supported: true, permission: 'denied' }), 'denied');
  assert.equal(classifyWebPushSupport({ ...base, isIos: false, supported: false }), 'unsupported');
  assert.equal(classifyWebPushSupport({ ...base, isNative: true, isIos: false, supported: false }), 'native');
});

test('web push subscribes from the gesture on the existing SW, unregisters on disable/sign-out', () => {
  const src = read('src/pushNotifications.ts');
  assert.ok(src.includes('Notification.requestPermission()'));
  assert.ok(src.includes('navigator.serviceWorker.getRegistration()'));
  assert.ok(src.includes('pushManager.subscribe({'));
  assert.ok(src.includes('userVisibleOnly: true'));
  assert.ok(src.includes('applicationServerKey: urlBase64ToUint8Array(PHARMACY_WEB_PUSH_VAPID_PUBLIC_KEY)'));
  assert.ok(src.includes('subscription.unsubscribe()'));
  // Sign-out path covers the web subscription too.
  assert.ok(src.includes('disablePharmacyWebPush({'));
  const app = read('src/App.tsx');
  assert.ok(app.includes('إشعارات الطلبات والرسائل'));
  assert.ok(app.includes('تفعيل الإشعارات على الجهاز ده'));
  assert.ok(app.includes('إضافة إلى الشاشة الرئيسية'));
  assert.ok(app.includes('iOS 16.4'));
  assert.ok(app.includes('enablePharmacyWebPush({ user: pushUser, pharmacyId })'));
  assert.ok(app.includes('disablePharmacyWebPush({ user: pushUser, pharmacyId })'));
  // Stale Android-only copy is gone.
  assert.ok(!app.includes('بعد تثبيت نسخة Android والموافقة على الإشعارات'));
});

test('SW v5 shows generic push and opens only same-origin paths on tap', () => {
  const sw = read('public/sw.js');
  assert.match(sw, /SHELL_CACHE = CACHE_PREFIX \+ 'v5'/);
  assert.ok(sw.includes("addEventListener('push'"));
  assert.ok(sw.includes("addEventListener('notificationclick'"));
  assert.ok(sw.includes("addEventListener('pushsubscriptionchange'"));
  assert.ok(sw.includes('showNotification'));
  assert.ok(sw.includes('safePushPath'));
  assert.ok(sw.includes("path.startsWith('//')"));
  assert.ok(sw.includes('url.origin !== self.location.origin'));
  const manifest = JSON.parse(read('public/manifest.webmanifest'));
  assert.equal(manifest.display, 'standalone');
});
