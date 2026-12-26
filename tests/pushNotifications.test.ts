import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PHARMACY_PUSH_CHANNEL, PHARMACY_PUSH_CHANNEL_ID,
  PHARMACY_PUSH_REGISTER_URL, PHARMACY_PUSH_UNREGISTER_URL,
  buildPharmacyPushRegistration,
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
