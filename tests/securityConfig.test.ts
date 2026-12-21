import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('Capacitor: no cleartext, no mixed content, exact navigation hosts', () => {
  const config = read('capacitor.config.ts');
  assert.match(config, /cleartext:\s*false/);
  assert.match(config, /allowMixedContent:\s*false/);
  assert.match(config, /webContentsDebuggingEnabled:\s*false/);
  // No wildcard navigation hosts: any site on those domains would load
  // inside the WebView with the native bridge exposed.
  for (const wildcard of ['*.pages.dev', '*.google.com', '*.firebaseapp.com', '*.googleapis.com', '*.gstatic.com']) {
    assert.ok(!config.includes(`'${wildcard}'`), wildcard);
  }
  for (const host of [
    'dawaya-pharmacy.pages.dev',
    'dawaya.online',
    'dawaya-343f8.firebaseapp.com',
    'accounts.google.com',
  ]) {
    assert.ok(config.includes(`'${host}'`), host);
  }
});

test('Cloudflare _headers carries the security headers', () => {
  const headers = read('public/_headers');
  for (const header of [
    'X-Frame-Options: DENY',
    'X-Content-Type-Options: nosniff',
    'Referrer-Policy: strict-origin-when-cross-origin',
    'Permissions-Policy:',
    'Strict-Transport-Security:',
    "Content-Security-Policy: default-src 'self'; script-src 'self' https://apis.google.com",
    "object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    'Content-Security-Policy-Report-Only:',
    // Tightened connect-src is report-only: the linking screen tests a
    // pharmacy-entered API/webhook URL (arbitrary https origin by design),
    // so enforcing it would break linking. Violations report to main Dawaya.
    'connect-src \'self\' https://dawaya.online https://firestore.googleapis.com wss://firestore.googleapis.com',
    'report-uri https://dawaya.online/api/csp-report',
    'Cache-Control: public, max-age=31536000, immutable',
  ]) {
    assert.ok(headers.includes(header), header);
  }
});

test('APK workflow signs release from secrets, never a committed key', () => {
  const workflow = read('.github/workflows/build-apk.yml');
  for (const secret of [
    'secrets.ANDROID_KEYSTORE_BASE64',
    'secrets.ANDROID_KEYSTORE_PASSWORD',
    'secrets.ANDROID_KEY_ALIAS',
    'secrets.ANDROID_KEY_PASSWORD',
  ]) {
    assert.ok(workflow.includes(secret), secret);
  }
  assert.ok(workflow.includes('assembleRelease'));
  // Passwords reach Gradle via the environment, not a written file.
  assert.ok(workflow.includes("System.getenv('ANDROID_KEYSTORE_PASSWORD')"));
  assert.ok(!/storePassword\s+'(?!android')/.test(workflow), 'no literal release password');
});

test('No SPA soft-404: unknown routes get a real 404, app is noindex', () => {
  // A /* -> /index.html 200 fallback made /bogus, /robots.txt and
  // /manifest.webmanifest all return the login shell with HTTP 200.
  // The app has no URL routing (single state page, Capacitor loads /),
  // so no fallback is needed: Cloudflare Pages serves 404.html with a
  // real 404 status for unknown paths.
  assert.throws(() => read('public/_redirects'), /ENOENT/);
  const notFound = read('public/404.html');
  assert.match(notFound, /noindex/);
  assert.match(notFound, /href="\/"/);
  assert.match(read('public/robots.txt'), /Disallow: \//);
  const index = read('index.html');
  assert.match(index, /name="robots" content="noindex, nofollow"/);
  assert.match(index, /rel="manifest"/);
  const manifest = JSON.parse(read('public/manifest.webmanifest'));
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.lang, 'ar');
  // Cache rules must not contradict: shell revalidates, assets immutable.
  const headers = read('public/_headers');
  assert.ok(!headers.startsWith('/*\n  Cache-Control'), 'no global cache rule');
  assert.match(headers, /\/index\.html\n {2}Cache-Control: no-cache/);
});
