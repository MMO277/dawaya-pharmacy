import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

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
