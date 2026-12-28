import type { CapacitorConfig } from '@capacitor/cli';

// دوايا صيدليات — modeled on the main Dawaya app's capacitor.config.ts
// (com.dawaya.health / DAWAYA | دوايا / webDir dist / warm-sandy #FBF3E9 splash+status bar).
// Same web code becomes the mobile app, so site/code updates reach the app after cap sync.
const config: CapacitorConfig = {
  appId: 'online.dawaya.pharmacy',
  appName: 'دوايا صيدليات',
  webDir: 'dist',
  server: {
    // Live updates: app loads latest web bundle from Cloudflare Pages on every launch.
    // Any deploy to dawaya-pharmacy.pages.dev reaches installed app without reinstalling APK.
    // Native plugins (Google sign-in, notifications) remain available via Capacitor bridge.
    url: 'https://dawaya-pharmacy.pages.dev',
    androidScheme: 'https',
    // HTTPS only: the remote bundle and every backend (Firebase, trusted
    // orders on dawaya.online) are HTTPS, so cleartext HTTP is never needed.
    cleartext: false,
    // Exact hosts only. Wildcards like *.pages.dev / *.google.com would let
    // any site on those domains load inside the WebView with the native
    // Capacitor bridge exposed. API/font subresources (googleapis/gstatic)
    // are not top-level navigation and do not belong here.
    allowNavigation: [
      'dawaya-pharmacy.pages.dev',
      'dawaya.online',
      'www.dawaya.online',
      // Firebase Auth handler for this project + Google sign-in page
      // (web popup/redirect fallback; native sign-in does not navigate).
      'dawaya-343f8.firebaseapp.com',
      'accounts.google.com',
    ],
  },
  android: {
    // No HTTP subresources inside the HTTPS app.
    allowMixedContent: false,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    FirebaseAuthentication: {
      skipNativeAuth: true,
      providers: ['google.com'],
    },
    PushNotifications: {
      // Foreground: banner + sound too, so a new order is heard even
      // while the pharmacy is looking at another tab. Background/locked
      // delivery is FCM + the dawaya_pharmacy_orders channel.
      presentationOptions: ['banner', 'list', 'sound'],
    },
    SplashScreen: {
      launchShowDuration: 1800,
      launchAutoHide: true,
      backgroundColor: '#FBF3E9',
      androidSplashResourceName: 'splash',
      androidScaleType: 'CENTER_CROP',
      showSpinner: false,
    },
    StatusBar: {
      style: 'LIGHT',
      backgroundColor: '#FBF3E9',
    },
  },
};

export default config;
