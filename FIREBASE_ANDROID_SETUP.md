# Firebase Android setup for native Google sign-in

Native Google sign-in (account chooser bottom sheet) will fail until the Android app is registered in the same Firebase project as main Dawaya (`dawaya-343f8`).

1. Firebase Console → project DAWAYA (`dawaya-343f8`) → Add app → Android.
2. Package name: `online.dawaya.pharmacy`
3. Add the SHA-1 and SHA-256 fingerprints of the signing keystore used for the APK. The release keystore lives only in GitHub Actions secrets (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`) — never in git. Full one-time setup, backup rules, and the reinstall step for existing installs: `ANDROID_RELEASE_SIGNING.md`. Until those secrets are set, the APK workflow fails closed and publishes nothing — there is no debug-signed fallback and no keystore in the repo.
4. Download `google-services.json` and commit it at `resources/google-services.json` (the workflow copies it to `android/app/google-services.json` in the build; do not commit a fake file).
5. Authentication → Sign-in method → Google must be enabled (same as main Dawaya).
6. Rebuild APK. The app then shows the native Google account chooser inside the app; web keeps popup sign-in.

Until step 4 is done, the APK shows a clear Arabic error instead of silently failing.

## Push notifications (FCM, new order on a locked phone)

Implemented in code (2026-12-26): `@capacitor/push-notifications` in the
APK, Android 13+ permission asked after pharmacy sign-in, high-importance
channel `dawaya_pharmacy_orders` (private on the lock screen), token
registered with the trusted Dawaya server bound to the account + pharmacy
(server verifies membership; tokens are server-only), and the server
sends a generic "new order" push — no patient name, items, chat or
prescription content. FCM is free on the Spark plan; no billing.

What still gates real delivery, in order:

1. The release signing key + four GitHub secrets
   (`ANDROID_RELEASE_SIGNING.md`) — without them no APK is published.
2. Registering the release SHA-1/SHA-256 in Firebase (step 3 above) and
   committing the refreshed `resources/google-services.json` if Firebase
   issues a new one. The committed file currently carries only the old
   debug certificate for `online.dawaya.pharmacy`; FCM token minting
   itself works from the package + project config, but Google sign-in
   needs the release fingerprint.
3. Installing that release APK once on a real pharmacy phone, signing in
   as a pharmacy member, and allowing notifications — then a staging
   order proves locked-device delivery end to end.
