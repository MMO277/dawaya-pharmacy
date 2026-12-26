import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildOfflineSnapshot, clearOfflineSnapshot, loadOfflineSnapshot,
  saveOfflineSnapshot, type SnapshotStorage,
} from '../src/offlineSnapshot.ts';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

function memoryStorage(): SnapshotStorage & { record: unknown } {
  const box: { record: unknown } = { record: null };
  return {
    get record() { return box.record; },
    async read() { return box.record as never; },
    async write(record) { box.record = record; },
    async clear() { box.record = null; },
  };
}

const input = {
  uid: 'uid-pharmacy-a',
  pharmacyId: 'ph-1',
  staffRole: 'pharmacist',
  operatingStatus: 'open',
  orders: [{
    id: 'ord-1', status: 'new', total: 250, createdAtMs: 123,
    // Private fields that must NEVER enter the snapshot:
    customer: 'Patient Name', phone: '01000000000',
    lines: [{ name: 'Secret Med', price: 250 }],
    payment: { transferId: 'TX-SECRET' },
    rxImage: 'data:image/png;base64,SECRET',
    messages: [{ text: 'private chat secret' }],
  }],
  inventory: [{ id: 'eg-2', qty: 7, price: 99, cost: 50, name: 'Med', barcode: '622' }],
};

test('snapshot keeps only the allowed summary fields, no chat/Rx/customer/payment', async () => {
  const snap = await buildOfflineSnapshot(input);
  assert.ok(snap);
  assert.deepEqual(Object.keys(snap).sort(), [
    'inventory', 'operatingStatus', 'orders', 'pharmacyId', 'savedAt',
    'staffRole', 'uidHash', 'v',
  ]);
  assert.deepEqual(snap.orders, [{ id: 'ord-1', status: 'new', total: 250, createdAtMs: 123 }]);
  assert.deepEqual(snap.inventory, [{ sku: 'eg-2', qty: 7 }]);
  const text = JSON.stringify(snap);
  for (const secret of ['Patient Name', '01000000000', 'TX-SECRET', 'private chat', 'data:image', 'Secret Med']) {
    assert.ok(!text.includes(secret), secret);
  }
});

test('snapshot is encrypted at rest and bound to the account', async () => {
  const storage = memoryStorage();
  assert.equal(await saveOfflineSnapshot(input, storage), true);
  const stored = JSON.stringify(storage.record);
  assert.ok(!stored.includes('ph-1') && !stored.includes('ord-1'), 'ciphertext only at rest');

  const loaded = await loadOfflineSnapshot('uid-pharmacy-a', storage);
  assert.equal(loaded?.pharmacyId, 'ph-1');
  assert.equal(loaded?.operatingStatus, 'open');

  // A different account on the same device cannot read it, and the
  // record is discarded instead of being shown to the wrong pharmacy.
  assert.equal(await loadOfflineSnapshot('uid-other-account', storage), null);
  assert.equal(storage.record, null);
});

test('sign-out clearing removes the snapshot', async () => {
  const storage = memoryStorage();
  await saveOfflineSnapshot(input, storage);
  await clearOfflineSnapshot(storage);
  assert.equal(await loadOfflineSnapshot('uid-pharmacy-a', storage), null);
});

test('invalid input never creates a snapshot; unknown status fails closed', async () => {
  assert.equal(await buildOfflineSnapshot({ ...input, uid: '' }), null);
  assert.equal(await buildOfflineSnapshot({ ...input, pharmacyId: '' }), null);
  const snap = await buildOfflineSnapshot({
    ...input, operatingStatus: 'whatever',
    orders: [{ id: 'o2', status: 'hacked-status', total: 'x', createdAtMs: 'y' }],
  });
  assert.equal(snap?.operatingStatus, 'closed');
  assert.deepEqual(snap?.orders, [{ id: 'o2', status: 'unknown', total: null, createdAtMs: 0 }]);
});

test('shell worker: last-opened shell only, never private/API data', () => {
  const sw = read('public/sw.js');
  assert.match(sw, /dawaya-pharmacy-shell-/);
  assert.match(sw, /req\.mode === 'navigate'/);
  assert.match(sw, /url\.origin !== self\.location\.origin\) return;/);
  assert.match(sw, /url\.pathname\.startsWith\('\/api\/'\)\) return;/);
  assert.match(sw, /req\.method !== 'GET'\) return;/);
  // No Firestore/Auth endpoints are ever handled by the worker.
  assert.ok(!sw.includes(['firestore','googleapis','com'].join('.')));
  assert.ok(!sw.includes('identitytoolkit'));
  const main = read('src/main.tsx');
  assert.match(main, /serviceWorker\.register\('\.\/sw\.js'/);
  assert.match(main, /updateViaCache: 'none'/);
  assert.match(main, /addEventListener\('online'/);
  assert.ok(read('public/_headers').includes('/sw.js'));
});

test('app wiring: snapshot saved online only, cleared on logout/revocation, read-only offline', () => {
  const app = read('src/App.tsx');
  assert.match(app, /saveOfflineSnapshot\(/);
  assert.match(app, /if \(!online \|\| fromCache \|\| snapshotMode \|\| lastSyncAt === 0\) return;/);
  assert.match(app, /loadOfflineSnapshot\(u\.uid\)/);
  // Logout + online non-staff (revoked) both wipe it.
  assert.ok((app.match(/clearOfflineSnapshot\(\)/g) || []).length >= 3);
  assert.match(app, /const readOnly = snapshotMode && !online;/);
  assert.match(app, /readOnly=\{readOnly\}/);
  // Firestore stays memory-only: no persistent cache resurrecting chat/Rx.
  const firebase = read('src/firebase.ts');
  assert.match(firebase, /memoryLocalCache\(\)/);
  assert.ok(!firebase.includes('persistentLocalCache'));
});

test('payment-proof image/reason never enter the offline snapshot', async () => {
  const snap = await buildOfflineSnapshot({
    ...input,
    orders: [{
      id: 'ord-proof', status: 'preparing', total: 235, createdAtMs: 456,
      payment: {
        method: 'vodafone_cash', status: 'transfer_reported',
        proofStatus: 'submitted', proofDecisionReason: 'PROOF-REASON-SECRET',
        imageDataUrl: 'data:image/jpeg;base64,PROOFIMAGESECRET',
      },
      paymentProof: { imageDataUrl: 'data:image/jpeg;base64,PROOFIMAGESECRET' },
    }],
  });
  assert.ok(snap);
  assert.deepEqual(snap.orders, [{ id: 'ord-proof', status: 'preparing', total: 235, createdAtMs: 456 }]);
  const text = JSON.stringify(snap);
  for (const secret of ['PROOFIMAGESECRET', 'PROOF-REASON-SECRET', 'imageDataUrl', 'transfer_reported']) {
    assert.ok(!text.includes(secret), secret);
  }
});
