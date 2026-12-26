/**
 * Runs automatically after `npx cap sync android` (Capacitor CLI hook
 * `capacitor:sync:after`), including in the APK workflow where the
 * android/ project is generated fresh on every build.
 *
 * Wires FCM push into the generated Android project:
 * - declares POST_NOTIFICATIONS (Android 13+ runtime permission; without
 *   the manifest declaration the in-app prompt can never appear),
 * - sets the default FCM notification channel/icon for alerts that
 *   arrive while the app process is dead (same high-importance channel
 *   the app creates at runtime; generic copy only),
 * - fails the sync if the push plugin or the google-services Gradle
 *   wiring drifted out of the generated project, instead of silently
 *   shipping an APK whose push token can never mint.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const manifestPath = 'android/app/src/main/AndroidManifest.xml';
if (!existsSync(manifestPath)) {
  console.log('patch-android-push: no android project, skipping');
  process.exit(0);
}

const plugins = readFileSync('android/app/src/main/assets/capacitor.plugins.json', 'utf8');
if (!plugins.includes('@capacitor/push-notifications'))
  throw new Error('patch-android-push: @capacitor/push-notifications missing from generated project');
const rootGradle = readFileSync('android/build.gradle', 'utf8');
if (!rootGradle.includes('com.google.gms:google-services'))
  throw new Error('patch-android-push: google-services classpath missing from android/build.gradle');
const appGradle = readFileSync('android/app/build.gradle', 'utf8');
if (!appGradle.includes("apply plugin: 'com.google.gms.google-services'"))
  throw new Error('patch-android-push: google-services plugin not applied in android/app/build.gradle');

let manifest = readFileSync(manifestPath, 'utf8');
if (!manifest.includes('android.permission.POST_NOTIFICATIONS')) {
  const anchor = '<uses-permission android:name="android.permission.INTERNET" />';
  if (!manifest.includes(anchor))
    throw new Error('patch-android-push: INTERNET permission anchor not found in AndroidManifest.xml');
  manifest = manifest.replace(anchor,
    `${anchor}\n    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />`);
}
if (!manifest.includes('default_notification_channel_id')) {
  if (!manifest.includes('    </application>'))
    throw new Error('patch-android-push: </application> anchor not found in AndroidManifest.xml');
  manifest = manifest.replace('    </application>',
    '        <meta-data android:name="com.google.firebase.messaging.default_notification_channel_id" android:value="dawaya_pharmacy_orders" />\n'
    + '        <meta-data android:name="com.google.firebase.messaging.default_notification_icon" android:resource="@mipmap/ic_launcher" />\n'
    + '    </application>');
}
writeFileSync(manifestPath, manifest);
const check = readFileSync(manifestPath, 'utf8');
if (!check.includes('android.permission.POST_NOTIFICATIONS')
  || !check.includes('dawaya_pharmacy_orders'))
  throw new Error('patch-android-push: manifest patch did not stick');
console.log('patch-android-push: FCM permission + default channel wired');
