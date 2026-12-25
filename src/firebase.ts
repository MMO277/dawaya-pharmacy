import { initializeApp, getApps, getApp } from 'firebase/app';
import { initializeAuth, getAuth, browserLocalPersistence, indexedDBLocalPersistence, GoogleAuthProvider, signInWithPopup, signInWithRedirect, signInWithCredential, getRedirectResult, onAuthStateChanged, connectAuthEmulator, signOut, type User, type Auth } from 'firebase/auth';
import { initializeFirestore, memoryLocalCache, doc, getDoc, getDocs, collection, query, where, onSnapshot, setDoc, updateDoc, serverTimestamp, runTransaction, writeBatch, FieldPath, connectFirestoreEmulator, limit, orderBy } from 'firebase/firestore';

// Same Firebase project as main Dawaya (dawaya-343f8, Spark free plan).
// Public web client config copied from main Dawaya firebase.ts.
// Staging/emulator builds may override the whole config via VITE_FIREBASE_*
// (see .env.staging.example). Without a complete override, production
// defaults below are used unchanged.
const env = (import.meta as any).env ?? {};
const envConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID,
};
const hasEnvConfig = Boolean(envConfig.apiKey && envConfig.authDomain && envConfig.projectId && envConfig.appId);
const defaultFirebaseConfig = {
  apiKey: 'AIzaSyAO4QpSm9mKGoa9XLWogBDMvP6EfMxjwQU',
  authDomain: 'dawaya-343f8.firebaseapp.com',
  projectId: 'dawaya-343f8',
  storageBucket: 'dawaya-343f8.firebasestorage.app',
  messagingSenderId: '587128607410',
  appId: '1:587128607410:web:7664a329cb54eb17c9efab',
};
const firebaseConfig = hasEnvConfig ? envConfig : defaultFirebaseConfig;
// Fail closed: a staging build must never target the production project.
if (env.VITE_APP_ENV === 'staging' && firebaseConfig.projectId === 'dawaya-343f8') {
  throw new Error('[DAWAYA Pharmacies] Staging build resolved to production project dawaya-343f8. Set VITE_FIREBASE_* to the staging project.');
}
export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

// Explicit LOCAL persistence so the session survives closing/reopening the
// Capacitor app. Default getAuth() persistence (IndexedDB) is unreliable in
// the Android WebView serving the remote Cloudflare bundle, which made the
// login disappear on every reopen. localStorage-backed persistence is kept
// by the WebView, with IndexedDB as fallback.
let authInstance: Auth;
try {
  authInstance = initializeAuth(app, {
    persistence: [browserLocalPersistence, indexedDBLocalPersistence],
  });
} catch {
  // Already initialized (e.g. hot reload) — reuse existing instance.
  authInstance = getAuth(app);
}
export const auth = authInstance;
// Memory-only Firestore cache, deliberately: orders/chat/Rx/inventory
// are private pharmacy data and must not persist on a shared device
// after sign-out, and a persisted cache could resurrect stale prices
// or stock offline. Trade-off, stated in the UI: no offline queue —
// writes fail closed while disconnected instead of pretending to save.
export const db = initializeFirestore(app, { localCache: memoryLocalCache() });
export const googleProvider = new GoogleAuthProvider();
export { signInWithPopup, signInWithRedirect, signInWithCredential, getRedirectResult, onAuthStateChanged, connectAuthEmulator, signOut, doc, getDoc, getDocs, collection, query, where, onSnapshot, setDoc, updateDoc, serverTimestamp, runTransaction, writeBatch, FieldPath, limit, orderBy };
export type { User };
export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
// Local emulator wiring: OFF by default (VITE_USE_FIREBASE_EMULATORS=true).
export const usingFirebaseEmulators =
  env.VITE_USE_FIREBASE_EMULATORS === 'true' && env.VITE_APP_ENV !== 'production';
if (usingFirebaseEmulators) {
  const host = env.VITE_FIREBASE_EMULATOR_HOST || '127.0.0.1';
  try { connectAuthEmulator(auth, `http://${host}:9099`, { disableWarnings: true }); } catch { /* already connected */ }
  try { connectFirestoreEmulator(db, host, 8080); } catch { /* already connected */ }
  console.warn(`[DAWAYA Pharmacies] Firebase emulators enabled (${host}). No production data is touched.`);
}
