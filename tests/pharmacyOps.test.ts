import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildJoinApplication, buildPromoDoc, clearDpLocalStorage, isCspAllowedConnectUrl, performSignOut,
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
  assert.ok(app.includes('القرار والتفعيل والمتابعة بيتموا من إدارة دوايا الرئيسي'));
  assert.ok(app.includes('https://dawaya.online/admin?tab=pharmacy_followup'));
  assert.ok(!app.includes('اتقبلت، وتظهر للعملاء'));
});

import {
  matchSheetRows, mergeInventoryEntry, parseInventorySheet, planRxReply,
  rxUnreadCount, validateDeliveryFee, validateLinkingUrl,
} from '../src/pharmacyOps.ts';

test('Rx reply is append-only, pharmacy-bound and anti-spam checked on cloud copy', () => {
  const thread = {
    pharmacyId: 'ph1',
    messages: [{ sender: 'patient', text: 'سلام', time: 'x', sentAt: 1000 }],
  };
  const plan = planRxReply({
    thread, expectedPharmacyId: 'ph1', text: ' أهلًا ', now: 5000, messageId: 'm-1',
  });
  assert.equal(plan.messages.length, 2);
  assert.deepEqual(plan.messages[0], thread.messages[0]);
  assert.deepEqual(plan.messages[1],
    { id: 'm-1', sender: 'pharmacist', text: 'أهلًا', time: 'الآن', sentAt: 5000 });
  assert.throws(
    () => planRxReply({ thread, expectedPharmacyId: 'ph2', text: 'x', now: 5000, messageId: 'm' }),
    /rx-other-pharmacy/,
  );
  const recent = { pharmacyId: 'ph1', messages: [{ sender: 'pharmacist', text: 'x', sentAt: 4000 }] };
  assert.throws(
    () => planRxReply({ thread: recent, expectedPharmacyId: 'ph1', text: 'y', now: 5000, messageId: 'm' }),
    /rx-too-fast/,
  );
  assert.throws(
    () => planRxReply({ thread: null, expectedPharmacyId: 'ph1', text: 'y', now: 5000, messageId: 'm' }),
    /rx-not-found/,
  );
});

test('unread counts patient messages after the pharmacy read stamp', () => {
  assert.equal(rxUnreadCount({
    pharmacistReadAt: 2000,
    messages: [
      { sender: 'patient', sentAt: 1000 },
      { sender: 'pharmacist', sentAt: 3000 },
      { sender: 'patient', sentAt: 4000 },
      { sender: 'patient', sentAt: 5000 },
    ],
  }), 2);
  assert.equal(rxUnreadCount({ messages: [] }), 0);
});

test('sheet parsing validates price/qty and caps rows', () => {
  const ok = parseInventorySheet('الاسم,المادة,السعر,الكمية\nدواء أ,مادة,50,3');
  assert.equal(ok.error, '');
  assert.deepEqual(ok.rows, [{ name: 'دواء أ', ingredient: 'مادة', price: 50, qty: 3 }]);
  assert.notEqual(parseInventorySheet('h\nدواء,مادة,0,3').error, '');
  assert.notEqual(parseInventorySheet('h\nدواء,مادة,50,-1').error, '');
  assert.notEqual(parseInventorySheet('h\nدواء,مادة,50,1.5').error, '');
  assert.notEqual(parseInventorySheet('only-header').error, '');
});

test('sheet rows match existing inventory only; unmatched are never invented', () => {
  const rows = [
    { name: 'دواء أ', ingredient: 'م', price: 10, qty: 2 },
    { name: 'دواء جديد', ingredient: 'م', price: 10, qty: 2 },
    { name: 'دواء أ', ingredient: 'م', price: 11, qty: 5 },
  ];
  const { matched, unmatched, duplicateMedIds } = matchSheetRows(rows, [{ id: 'med1', name: 'دواء أ' }]);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].medId, 'med1');
  assert.equal(unmatched.length, 1);
  assert.deepEqual(duplicateMedIds, ['med1']);
});

test('inventory merge preserves fields the sheet does not own', () => {
  const merged = mergeInventoryEntry(
    { shelfUnits: 40, costPrice: 30, barcode: '123', rxOnly: true, minShelfBoxes: 4 },
    { medId: 'med1', name: 'دواء أ', ingredient: '', price: 55, qty: 0 },
    999,
  );
  assert.equal(merged.shelfUnits, 40);
  assert.equal(merged.costPrice, undefined); // cost lives in commercePharmacyCostPrivate
  assert.equal(merged.barcode, '123');
  assert.equal(merged.rxOnly, true);
  assert.equal(merged.boxPrice, 55);
  assert.equal(merged.warehouseBoxes, 0);
  assert.equal(merged.outOfStock, true);
});

test('delivery fee and linking URL validation fail closed', () => {
  assert.equal(validateDeliveryFee(0), '');
  assert.equal(validateDeliveryFee(500), '');
  assert.notEqual(validateDeliveryFee(-1), '');
  assert.notEqual(validateDeliveryFee(501), '');
  assert.notEqual(validateDeliveryFee(10.5), '');
  assert.equal(validateLinkingUrl(''), '');
  assert.equal(validateLinkingUrl('https://pharmacy.example.com/api'), '');
  for (const bad of [
    'http://pharmacy.example.com/api',
    'https://localhost/api',
    'https://127.0.0.1/api',
    'https://192.168.1.5/api',
    'https://10.0.0.5/api',
    'https://172.16.0.5/api',
    'https://169.254.169.254/latest/meta-data',
    'https://user:pass@pharmacy.example.com/api',
    'https://pharmacy.example.com/api#frag',
    'https://intranet/api',
    'not a url',
  ]) {
    assert.notEqual(validateLinkingUrl(bad), '', bad);
  }
});

test('App wiring: chat/inventory are Firestore, linking test locked, push wired', () => {
  const app = read('src/App.tsx');
  assert.ok(app.includes("doc(db, 'commerceRxThreads', thread.id)"));
  assert.ok(app.includes('planRxReply'));
  assert.ok(app.includes('pharmacistReadAt'));
  assert.ok(app.includes('mergeInventoryEntry'));
  assert.ok(app.includes("doc(db, 'commercePharmacyPrivate', pharmacyId)"));
  // No browser fetch of a pharmacy-entered URL, no local success state.
  assert.ok(!app.includes('testConnection'));
  assert.ok(!app.includes('isCspAllowedConnectUrl'));
  assert.ok(!app.includes("load('dp-"));
  assert.ok(!app.includes("save('dp-"));
  assert.ok(!app.includes('اتعمل طلب جديد'));
  assert.ok(!app.includes('إشعارات Push لسه مش مفعّلة'));
  assert.ok(app.includes('initPharmacyPush'));
  assert.ok(app.includes('اختبار الاتصال (غير متاح بعد)'));
  // Join approval is a real main-admin link, not a fake/disabled action.
  assert.ok(app.includes('فتح متابعة وتحكم الصيدليات في إدارة دوايا الرئيسي'));
  assert.ok(!app.includes('موافقة وتفعيل — من إدارة دوايا الرئيسي'));
  assert.ok(!app.includes('toast(\'الموافقة والتفعيل'));
});

test('logout never fakes success when the web session survives', async () => {
  const base = { isNative: false, nativeSignOut: async () => {}, clearLocal: () => {} };
  await assert.rejects(
    performSignOut({ ...base, webSignOut: async () => { throw new Error('network'); }, currentUser: () => null }),
    /network/);
  await assert.rejects(
    performSignOut({ ...base, webSignOut: async () => {}, currentUser: () => ({ uid: 'u1' }) }),
    /sign-out-session-remains/);
  const ok = await performSignOut({ ...base, webSignOut: async () => {}, currentUser: () => null });
  assert.deepEqual(ok, { nativeFailed: false, localClearFailed: false });
  const nativeBad = await performSignOut({
    isNative: true, nativeSignOut: async () => { throw new Error('native'); },
    webSignOut: async () => {}, currentUser: () => null,
    clearLocal: () => { throw new Error('storage'); },
  });
  assert.deepEqual(nativeBad, { nativeFailed: true, localClearFailed: true });
  const app = read('src/App.tsx');
  assert.ok(app.includes('الخروج ما تمش، وجلستك لسه شغالة'));
  assert.ok(!app.includes('await signOut(auth).catch(() => {})'));
});
