import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GOOGLE_REDIRECT_PENDING_KEY,
  authErrMsg,
  consumeGoogleRedirectPending,
  markGoogleRedirectPending,
  shouldFallbackToRedirect,
} from '../src/authErrors.ts';

function fakeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
    map,
  };
}

test('a plain visit never consumes a redirect result (no error banner)', () => {
  const storage = fakeStorage();
  assert.equal(consumeGoogleRedirectPending(storage), false);
  assert.equal(consumeGoogleRedirectPending(storage), false);
});

test('redirect result is consumed exactly once after we start a redirect', () => {
  const storage = fakeStorage();
  markGoogleRedirectPending(storage);
  assert.equal(storage.map.get(GOOGLE_REDIRECT_PENDING_KEY), '1');
  assert.equal(consumeGoogleRedirectPending(storage), true);
  assert.equal(consumeGoogleRedirectPending(storage), false);
});

test('missing/blocked storage fails safe instead of throwing', () => {
  assert.equal(consumeGoogleRedirectPending(null), false);
  markGoogleRedirectPending(null);
});

test('only a blocked popup falls back to redirect, not a user cancel', () => {
  assert.equal(shouldFallbackToRedirect({ code: 'auth/popup-blocked' }), true);
  assert.equal(shouldFallbackToRedirect({ code: 'auth/popup-closed-by-user' }), false);
  assert.equal(shouldFallbackToRedirect({ code: 'auth/cancelled-popup-request' }), false);
  assert.equal(shouldFallbackToRedirect({}), false);
});

test('error messages never leak raw codes or Firebase console instructions', () => {
  for (const code of [
    'auth/unauthorized-domain',
    'auth/operation-not-allowed',
    'auth/internal-error',
    'auth/network-request-failed',
    'native/no-id-token',
  ]) {
    const msg = authErrMsg({ code, message: `Firebase: Error (${code}).` });
    assert.ok(!msg.includes(code), msg);
    assert.ok(!msg.includes('Firebase'), msg);
    assert.ok(!msg.includes('Authorized domains'), msg);
  }
  assert.match(authErrMsg({ code: 'auth/popup-closed-by-user' }), /اتقفلت/);
});
