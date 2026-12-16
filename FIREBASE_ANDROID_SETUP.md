# Firebase Android setup for native Google sign-in

Native Google sign-in (account chooser bottom sheet) will fail until the Android app is registered in the same Firebase project as main Dawaya (`dawaya-343f8`).

1. Firebase Console → project DAWAYA (`dawaya-343f8`) → Add app → Android.
2. Package name: `online.dawaya.pharmacy`
3. Add the SHA-1 fingerprint of the signing keystore used for the APK. For a stable fingerprint, use a fixed release/debug keystore in GitHub Actions secrets instead of the ephemeral runner debug keystore.
4. Download `google-services.json` and place it at `android/app/google-services.json` in the build (do not commit a fake file).
5. Authentication → Sign-in method → Google must be enabled (same as main Dawaya).
6. Rebuild APK. The app then shows the native Google account chooser inside the app; web keeps popup sign-in.

Until step 4 is done, the APK shows a clear Arabic error instead of silently failing.
