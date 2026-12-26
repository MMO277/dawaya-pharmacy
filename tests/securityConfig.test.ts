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
    // Enforced connect-src is an allowlist (Dawaya + Firebase/Google auth):
    // no bare https:/wss: scheme that would let injected script exfiltrate
    // anywhere. The linking screen's browser test of a pharmacy-entered
    // URL is therefore honestly unavailable (server-side test is the fix).
    'connect-src \'self\' https://dawaya.online https://firestore.googleapis.com wss://firestore.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com',
    'Cache-Control: public, max-age=31536000, immutable',
  ]) {
    assert.ok(headers.includes(header), header);
  }
  const enforced = headers.split('\n').find((l) => l.includes('Content-Security-Policy:')) || '';
  assert.ok(!/connect-src[^;]*\bhttps:(\s|;|$)/.test(enforced), 'no bare https: in enforced connect-src');
  assert.ok(!/connect-src[^;]*\bwss:(\s|;|$)/.test(enforced), 'no bare wss: in enforced connect-src');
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
  // No keystore of any kind is tracked in the repo.
  assert.throws(() => read('resources/debug.keystore'), /ENOENT/);
  assert.ok(read('.gitignore').includes('*.keystore'));
  assert.ok(read('ANDROID_RELEASE_SIGNING.md').includes('اتشال من الريبو'));
  // Fail closed: no debug-signed build/publish path at all. Without the
  // signing secret a manual run errors before building anything; a push
  // run skips with a warning (nothing built or published) instead of a
  // red failure on every merge commit.
  assert.ok(!workflow.includes('assembleDebug'));
  assert.ok(!workflow.includes('mode=debug'));
  assert.ok(!workflow.includes('resources/debug.keystore'));
  assert.ok(workflow.includes('Refusing to build or publish a debug-signed APK'));
  assert.match(workflow, /ANDROID_KEYSTORE_BASE64 secret is not set[\s\S]{0,200}exit 1/);
  assert.ok(workflow.includes('mode=skip'));
  assert.ok(workflow.includes("steps.signing.outputs.mode == 'release'"));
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
  assert.match(headers, /\/manifest\.webmanifest\n {2}Cache-Control: no-cache/);
});

test('Firestore cache is memory-only: private data is not persisted on device', () => {
  const fb = read('src/firebase.ts');
  assert.ok(fb.includes('memoryLocalCache()'));
  assert.ok(!fb.includes('persistentLocalCache'));
  assert.ok(!fb.includes('enableIndexedDbPersistence'));
});
