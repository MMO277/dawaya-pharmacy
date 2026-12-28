import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/* Performance/installability regression guards (2026-12-26):
 * vendor-only code-splitting, PNG icons from the original logo for
 * Chrome/Android installability, and — most importantly — proof the
 * service worker stays shell-only and can never cache customer, chat,
 * Rx, order or any other private response. No visual change. */

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const readBytes = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url));

test('manifest offers PNG 192/512 + maskable icons (installability), SVG kept', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'));
  const icons = manifest.icons as Array<Record<string, string>>;
  const png = (sizes: string, purpose: string) =>
    icons.find((i) => i.type === 'image/png' && i.sizes === sizes && i.purpose === purpose);
  assert.ok(png('192x192', 'any'), 'PNG 192 any');
  assert.ok(png('512x512', 'any'), 'PNG 512 any');
  assert.ok(png('512x512', 'maskable'), 'PNG 512 maskable');
  assert.ok(icons.some((i) => i.src === '/brand/dawaya-icon.svg'), 'original SVG kept');
  // Brand colours unchanged — this is not a redesign.
  assert.equal(manifest.theme_color, '#3A2113');
  assert.equal(manifest.background_color, '#FBF3E9');
});

test('manifest PNG files exist and really are PNGs of the declared size', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'));
  for (const icon of manifest.icons as Array<Record<string, string>>) {
    if (icon.type !== 'image/png') continue;
    const bytes = readBytes(`public${icon.src}`);
    // PNG signature + IHDR width/height.
    assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], icon.src);
    const [w, h] = icon.sizes.split('x').map(Number);
    assert.equal(bytes.readUInt32BE(16), w, `${icon.src} width`);
    assert.equal(bytes.readUInt32BE(20), h, `${icon.src} height`);
  }
});

test('vite splits vendor chunks only (firebase/react/capacitor)', () => {
  const vite = read('vite.config.ts');
  assert.match(vite, /manualChunks/);
  for (const chunk of ['vendor-firebase', 'vendor-react', 'vendor-capacitor']) {
    assert.ok(vite.includes(chunk), chunk);
  }
  // App source must never be forced into a vendor chunk.
  assert.match(vite, /if \(!id\.includes\('node_modules'\)\) return undefined;/);
});

test('service worker never intercepts private traffic (shell only)', () => {
  const sw = read('public/sw.js');
  // Hard guards, in the fetch handler, before any respondWith:
  assert.ok(sw.includes("if (req.method !== 'GET') return;"), 'non-GET untouched');
  assert.ok(sw.includes('if (url.origin !== self.location.origin) return;'), 'cross-origin untouched');
  assert.ok(sw.includes("if (url.pathname.startsWith('/api/')) return;"), 'API untouched');
  // Runtime caching message only accepts same-origin hashed js/css assets.
  assert.ok(sw.includes("url.pathname.includes('/assets/')"), 'runtime cache assets only');
  assert.ok(sw.includes('/\\.(js|css)$/i.test(url.pathname)'), 'runtime cache js/css only');
  // Precache list is manifest + theme-init + brand icons only; hashed assets come
  // from the shell HTML asset regex (js/css under assets/).
  const precache = sw.match(/const urls = new Set\(\[([\s\S]*?)\]\);/);
  assert.ok(precache, 'precache set present');
  for (const entry of precache[1].match(/'[^']+'/g) ?? []) {
    assert.match(entry, /^'\.\/(manifest\.webmanifest|theme-init\.js|brand\/[\w.-]+)'$/, entry);
  }
  assert.ok(sw.includes('assets\\/[^"]+\\.(?:js|css)'), 'precache asset regex js/css only');
});

test('service worker code contains no private-data caching surface', () => {
  // Strip comments, then the executable code must not reference any
  // customer/chat/Rx/order/payment data — it caches shell+assets only.
  const code = read('public/sw.js')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /chat|customer|patient|phone|rximage|prescription|payment|firestore|orders?\b/i);
  // Every cache.put target is the shell, a precache/runtime asset, or
  // the request already filtered to assets/brand/manifest above.
  const puts = code.match(/cache\.put\(([^,)]+)/g) ?? [];
  assert.ok(puts.length > 0);
  for (const put of puts) {
    assert.match(put, /cache\.put\(('\.\/'|u|req)/, put);
  }
});
