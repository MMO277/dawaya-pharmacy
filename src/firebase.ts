import { initializeApp, getApps, getApp } from 'firebase/app';
import { initializeAuth, getAuth, browserLocalPersistence, indexedDBLocalPersistence, GoogleAuthProvider, signInWithPopup, signInWithRedirect, signInWithCredential, getRedirectResult, onAuthStateChanged, signOut, type User, type Auth } from 'firebase/auth';
import { getFirestore, doc, getDoc, collection, query, where, onSnapshot, setDoc, updateDoc, serverTimestamp } from 'firebase/firestore';

// Same Firebase project as main Dawaya (dawaya-343f8, Spark free plan).
// Public web client config copied from main Dawaya firebase.ts.
const firebaseConfig = {
  apiKey: 'AIzaSyAO4QpSm9mKGoa9XLWogBDMvP6EfMxjwQU',
  authDomain: 'dawaya-343f8.firebaseapp.com',
  projectId: 'dawaya-343f8',
  storageBucket: 'dawaya-343f8.firebasestorage.app',
  messagingSenderId: '587128607410',
  appId: '1:587128607410:web:7664a329cb54eb17c9efab',
};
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
export const db = getFirestore(app);
export const googleProvider = new GoogleAuthProvider();
export { signInWithPopup, signInWithRedirect, signInWithCredential, getRedirectResult, onAuthStateChanged, signOut, doc, getDoc, collection, query, where, onSnapshot, setDoc, updateDoc, serverTimestamp };
export type { User };
export const FIREBASE_PROJECT_ID = 'dawaya-343f8';
