# Firebase Android setup for native Google sign-in

Native Google sign-in (account chooser bottom sheet) will fail until the Android app is registered in the same Firebase project as main Dawaya (`dawaya-343f8`).

1. Firebase Console → project DAWAYA (`dawaya-343f8`) → Add app → Android.
2. Package name: `online.dawaya.pharmacy`
3. Add the SHA-1 and SHA-256 fingerprints of the signing keystore used for the APK. The release keystore lives only in GitHub Actions secrets (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`) — never in git. Full one-time setup, backup rules, and the reinstall step for existing installs: `ANDROID_RELEASE_SIGNING.md`. Until those secrets are set, the APK workflow fails closed and publishes nothing — there is no debug-signed fallback and no keystore in the repo.
4. Download `google-services.json` and commit it at `resources/google-services.json` (the workflow copies it to `android/app/google-services.json` in the build; do not commit a fake file).
5. Authentication → Sign-in method → Google must be enabled (same as main Dawaya).
6. Rebuild APK. The app then shows the native Google account chooser inside the app; web keeps popup sign-in.

Until step 4 is done, the APK shows a clear Arabic error instead of silently failing.
