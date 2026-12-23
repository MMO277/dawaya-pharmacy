import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildJoinApplication, buildPromoDoc, clearDpLocalStorage, isCspAllowedConnectUrl,
  mapJoinApplication, mapPromo, normalizePromoCode, validateJoinForm, validatePromo,
} from '../src/pharmacyOps.ts';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const form = { pharmacy: 'صيدلية النور', owner: 'أحمد', phone: '01012345678', licence: 'LIC-1', area: 'المنصورة' };

test('join application record matches the pharmacyApplications rules contract', () => {
  assert.equal(validateJoinForm(form), '');
  assert.notEqual(validateJoinForm({ ...form, licence: 'x' }), '');
  const rec: any = buildJoinApplication({
    id: 'pharm_app_1', uid: 'u1', email: 'a@b.c', form,
    licenseDocumentUrl: '', nowIso: '2026-12-23T00:00:00.000Z',
  });
  assert.equal(rec.applicantUid, 'u1');
  assert.equal(rec.pharmacyNameAr, 'صيدلية النور');
  assert.equal(rec.licenseNumber, 'LIC-1');
  assert.equal(rec.status, 'pending_review');
  // Rules reject a create carrying approval fields.
  assert.ok(!('approvedPharmacyId' in rec));
  assert.ok(!('reviewedByUid' in rec));
  const view = mapJoinApplication('pharm_app_1', rec);
  assert.equal(view.state, 'pending');
  assert.equal(mapJoinApplication('x', { status: 'approved' }).state, 'approved');
  assert.equal(mapJoinApplication('x', { status: 'rejected' }).state, 'rejected');
});

test('promo doc matches commercePromos shape and the 30% rules cap', () => {
  assert.equal(normalizePromoCode(' save10 '), 'SAVE10');
  assert.equal(normalizePromoCode('كود'), '');
  assert.equal(normalizePromoCode('ab'), '');
  assert.equal(validatePromo({ code: 'SAVE10', pct: 10, maxUses: 1 }), '');
  assert.notEqual(validatePromo({ code: 'SAVE10', pct: 31, maxUses: 1 }), '');
  assert.notEqual(validatePromo({ code: 'SAVE10', pct: 0, maxUses: 1 }), '');
  const doc: any = buildPromoDoc({
    code: 'save10', pharmacyId: 'ph1', ownerLabel: 'النور', pct: 10, maxUses: 2, now: 123,
  });
  assert.deepEqual(
    { code: doc.code, scope: doc.scope, discountPct: doc.discountPct, maxUsesPerUser: doc.maxUsesPerUser, usedCount: doc.usedCount, active: doc.active },
    { code: 'SAVE10', scope: 'ph1', discountPct: 10, maxUsesPerUser: 2, usedCount: 0, active: true },
  );
  // No unenforced fields are promised.
  for (const k of ['minOrderEgp', 'expiresAt', 'targetPatientUid']) assert.ok(!(k in doc), k);
  assert.deepEqual(mapPromo('SAVE10', doc), { code: 'SAVE10', pct: 10, maxUses: 2, used: 0, active: true });
});

test('logout clears every dp-* key and nothing else', () => {
  const store = new Map<string, string>([
    ['dp-logo', 'x'], ['dp-link-api', 'x'], ['dp-waitlist', 'x'], ['dp-open', 'x'],
    ['firebase:authUser:abc', 'keep'], ['other', 'keep'],
  ]);
  const removed = clearDpLocalStorage({
    get length() { return store.size; },
    key: (i) => [...store.keys()][i] ?? null,
    removeItem: (k) => { store.delete(k); },
  });
  assert.deepEqual(removed.sort(), ['dp-link-api', 'dp-logo', 'dp-open', 'dp-waitlist']);
  assert.deepEqual([...store.keys()].sort(), ['firebase:authUser:abc', 'other']);
});

test('CSP connect allowlist: pharmacy URLs are blocked, Dawaya/Firebase allowed', () => {
  assert.equal(isCspAllowedConnectUrl('https://dawaya.online/api/x'), true);
  assert.equal(isCspAllowedConnectUrl('https://firestore.googleapis.com/v1'), true);
  assert.equal(isCspAllowedConnectUrl('https://pharmacy.example.com/api'), false);
  assert.equal(isCspAllowedConnectUrl('http://dawaya.online/api'), false);
  assert.equal(isCspAllowedConnectUrl('not a url'), false);
});

test('App wiring: join/discounts/open-status are Firestore, not localStorage', () => {
  const app = read('src/App.tsx');
  assert.ok(app.includes("collection(db, 'pharmacyApplications')"));
  assert.ok(app.includes("doc(db, 'pharmacyApplications', id)"));
  assert.ok(app.includes("collection(db, 'commercePromos')"));
  assert.ok(app.includes("doc(db, 'commercePromos', code)"));
  assert.ok(app.includes('runTransaction'));
  // No local resurrection/persistence of Firestore-sourced state.
  for (const key of ['dp-discounts', 'dp-joins', 'dp-open', 'dp-items', 'dp-link-api', 'dp-link-key4']) {
    assert.ok(!app.includes(`load('${key}`), `load ${key}`);
    assert.ok(!app.includes(`save('${key}`), `save ${key}`);
  }
  // Logout path clears dp-* and resets in-memory account state.
  assert.ok(app.includes('clearDpLocalStorage(localStorage)'));
  assert.ok(app.includes('handleSignOut'));
  // Admin decision is honestly deferred to main Dawaya provisioning.
  assert.ok(app.includes('الموافقة والتفعيل بيتموا من إدارة دوايا الرئيسي'));
  assert.ok(!app.includes('اتقبلت، وتظهر للعملاء'));
});
