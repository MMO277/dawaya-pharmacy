import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const patch = read('scripts/patch-android-biometric.mjs');
const workflow = read('.github/workflows/build-apk.yml');
const app = read('src/App.tsx');
const lock = read('src/biometricLock.ts');
const pkg = JSON.parse(read('package.json'));

test('native shell gets a real BiometricPrompt app lock on cap sync', () => {
  for (const needle of [
    'androidx.biometric:biometric:1.1.0',
    'android.permission.USE_BIOMETRIC',
    'android.permission.USE_FINGERPRINT',
    'android.hardware.fingerprint" android:required="false"',
    'DawayaBiometricLock.java',
    'new BiometricPrompt(activity, executor',
    'BIOMETRIC_STRONG',
    'DEVICE_CREDENTIAL',
    'canAuthenticate',
    'DawayaBiometricBridge',
    'biometricStatus()',
    'setBiometricLockEnabled',
    'authenticateBiometric',
    '__onAndroidBiometricResult',
    '__dawayaBiometricFallbackGoogle',
    'biometricFallbackAcknowledged',
    'فتح بالبصمة',
    'الدخول بحساب جوجل',
    'RELOCK_AFTER_MS = 30000',
    'onCreateLock()',
    'onResumeLock()',
    'online.dawaya.pharmacy',
    '"دوايا صيدليات"',
    'appNameAr + " مقفول"',
  ]) assert.ok(patch.includes(needle), needle);
  // Wired both as the cap-sync hook and explicitly in the APK workflow.
  assert.match(pkg.scripts['capacitor:sync:after'], /patch-android-biometric\.mjs/);
  assert.match(pkg.scripts['capacitor:sync:after'], /patch-android-push\.mjs/);
  assert.match(workflow, /node scripts\/patch-android-biometric\.mjs/);
});

test('release signing stays fail-closed; no debug APK path added', () => {
  assert.match(workflow, /Refusing to build or publish a debug-signed APK/);
  assert.match(workflow, /ephemeral_release_test/);
  assert.match(workflow, /ANDROID_KEYSTORE_BASE64/);
  assert.ok(!patch.includes('signingConfig'), 'patch script must not touch signing');
  assert.ok(!patch.includes('keystore'), 'patch script must not touch keystores');
});

test('Google popup/redirect stay web-only; native sheet in-app', () => {
  const login = app.slice(app.indexOf('function Login'));
  const nativeBranch = login.indexOf('if (Capacitor.isNativePlatform())');
  const popup = login.indexOf('signInWithPopup');
  assert.ok(nativeBranch > -1 && popup > nativeBranch, 'popup only after native branch');
  assert.match(login, /FirebaseAuthentication\.signInWithGoogle\(\)/);
  assert.ok(!app.includes('AccountManager'));
});

test('biometric lock never creates a Firebase session', () => {
  assert.ok(!/signInWith|createUser/.test(lock), 'biometricLock.ts must not sign in');
  assert.match(lock, /Capacitor\.isNativePlatform\(\)/);
  assert.match(lock, /enableBiometricLock/);
  assert.match(lock, /disableBiometricLock/);
  assert.match(lock, /clearBiometricLockBinding/);
  assert.match(lock, /registerBiometricFallbackHandler/);
  assert.match(lock, /authenticateBiometric\('تفعيل قفل البصمة'/);
  for (const code of ['lockout', 'lockout-permanent', 'no-biometric', 'no-hardware', 'user-cancelled']) {
    assert.ok(lock.includes(`case '${code}'`), code);
  }
});

test('fallback signs out everywhere; sign-out clears the lock binding', () => {
  assert.match(app, /registerBiometricFallbackHandler\(async \(\) => \{/);
  assert.match(app, /handleSignOutRef\.current\(\)/);
  const signOut = app.slice(app.indexOf('async function signOutEverywhere'));
  assert.match(signOut.slice(0, 300), /clearBiometricLockBinding\(\)/);
});

test('toggle card hidden unless signed in, in-app, and biometric available', () => {
  assert.match(app, /hasBiometricBridge\(\)/);
  assert.match(app, /status\?\.available/);
  assert.match(app, /\{biometricAvailable && \(/);
  assert.match(app, /role="switch"/);
  assert.match(app, /قفل التطبيق بالبصمة/);
  assert.match(app, /uid=\{user\?\.uid \|\| ''\}/);
});

test('native overlay covers the dashboard before any content shows', () => {
  // Cold start: overlay added in onCreate, before the web layer can render
  // orders/chat; auto-prompt and 30s re-lock on resume.
  assert.match(patch, /biometricLock\.onCreateLock\(\);/);
  assert.match(patch, /biometricLock\.onResumeLock\(\);/);
  assert.match(patch, /overlay\.bringToFront\(\)/);
  assert.match(patch, /processUnlocked = false;/);
});
