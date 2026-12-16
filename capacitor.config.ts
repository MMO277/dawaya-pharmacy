import type { CapacitorConfig } from '@capacitor/cli';

// دوايا صيدليات — modeled on the main Dawaya app's capacitor.config.ts
// (com.dawaya.health / DAWAYA | دوايا / webDir dist / navy #101E36 splash+status bar).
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
    cleartext: true,
    allowNavigation: [
      'dawaya-pharmacy.pages.dev',
      '*.pages.dev',
      'dawaya.online',
      'www.dawaya.online',
      '*.firebaseapp.com',
      '*.google.com',
      '*.googleapis.com',
      '*.gstatic.com',
    ],
  },
  android: {
    allowMixedContent: true,
  },
  plugins: {
    FirebaseAuthentication: {
      skipNativeAuth: false,
      providers: ['google.com'],
    },
    LocalNotifications: {
      smallIcon: 'ic_launcher',
      iconColor: '#00BFD0',
    },
    SplashScreen: {
      launchShowDuration: 1800,
      launchAutoHide: true,
      backgroundColor: '#101E36',
      androidSplashResourceName: 'splash',
      androidScaleType: 'CENTER_CROP',
      showSpinner: false,
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#101E36',
    },
  },
};

export default config;
