import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import { initAppearance } from './theme';

// المظهر: فاتح افتراضيًا لحد ما المستخدم يغيّره (theme.ts).
initAppearance();

// Capacitor WebView draws under the Android status bar; mark native so CSS
// can reserve safe-area space (env(safe-area-inset-top) is 0 in Android WebView).
const cap = (window as any).Capacitor;
if (cap?.isNativePlatform?.() || cap?.getPlatform?.() === 'android') {
  document.documentElement.classList.add('native-app');
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// Offline = last version opened online, same login: the shell worker
// (public/sw.js) caches only the shell + hashed assets on this origin, so
// a cold offline start opens the last saved version instead of a blank
// page, and the Firebase session on this origin is still there. Online
// navigation is network-first (latest version). No private data is cached
// by the worker; the read-only summary is encrypted in IndexedDB
// (offlineSnapshot.ts). Registration must not compete with first paint.
if ('serviceWorker' in navigator && window.location.protocol !== 'file:') {
  const registerSw = () => {
    navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' })
      .then((reg) => {
        const askPrecache = () => {
          const target = reg.active || reg.waiting || reg.installing || navigator.serviceWorker.controller;
          target?.postMessage({ type: 'PRECACHE_SHELL_ASSETS' });
          if ('performance' in window) {
            const urls = performance.getEntriesByType('resource')
              .map((entry) => entry.name)
              .filter((name) => name.includes('/assets/') && /\.(js|css)(\?|$)/i.test(name));
            if (urls.length) target?.postMessage({ type: 'CACHE_RUNTIME_ASSETS', urls });
          }
        };
        askPrecache();
        // Net returned while open on the saved shell: pick up the latest
        // worker/shell immediately; live data listeners reconnect alone,
        // no restart and no re-login.
        window.addEventListener('online', () => {
          void reg.update().catch(() => {});
          askPrecache();
        });
      })
      .catch(() => { /* offline shell is best-effort; app still works online */ });
  };
  if (document.readyState === 'complete') registerSw();
  else window.addEventListener('load', registerSw, { once: true });
}
