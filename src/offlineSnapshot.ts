/*
 * دوايا صيدليات — offline last-opened snapshot (read-only).
 *
 * Rule (owner, 2026-12-26): online the app opens the latest live version
 * with live data; offline it opens the last version the pharmacy opened
 * online, with the same login, and live things wait for the net.
 *
 * The shell half is public/sw.js. This module is the data half: after a
 * server-confirmed online load we keep ONE small summary so a cold offline
 * start is not blank — {uidHash, pharmacyId, staffRole, operatingStatus,
 * orders summary (id/status/total/createdAt), inventory summary (sku/qty),
 * savedAt}. Nothing else: NO chat, NO Rx images/messages, NO customer
 * name/phone, NO prices/costs, NO payment identifiers.
 *
 * Storage: AES-GCM encrypted in IndexedDB. The key is derived (PBKDF2)
 * from the account uid + a random per-device salt stored beside the
 * ciphertext, and the uid hash is bound as additional authenticated data,
 * so a different account on the same device cannot decrypt or reuse it
 * (mismatch = discard). Cleared on sign-out and when an online role check
 * says this account is no longer pharmacy staff (revocation). Firestore
 * itself stays memory-cache-only; this summary is the only persisted
 * private data, and every write path stays closed while offline.
 */

export interface OfflineOrderSummary {
  id: string;
  status: string;
  total: number | null;
  createdAtMs: number;
}

export interface OfflineInventorySummary {
  sku: string;
  qty: number;
}

export interface OfflineSnapshot {
  v: 1;
  uidHash: string;
  pharmacyId: string;
  staffRole: string;
  operatingStatus: 'open' | 'busy' | 'closed';
  orders: OfflineOrderSummary[];
  inventory: OfflineInventorySummary[];
  savedAt: number;
}

export interface OfflineSnapshotInput {
  uid: string;
  pharmacyId: string;
  staffRole: string;
  operatingStatus: string;
  orders: Array<Record<string, unknown>>;
  inventory: Array<Record<string, unknown>>;
  savedAt?: number;
}

const MAX_ORDERS = 200;
const MAX_INVENTORY = 5000;
const OPERATING = new Set(['open', 'busy', 'closed']);
// UI order statuses the summary may carry; anything else is dropped to
// 'unknown' rather than resurrecting a status the UI cannot render safely.
const ORDER_STATUSES = new Set([
  'new', 'seen', 'awaiting_customer', 'accepted', 'preparing', 'delivery',
  'delivered', 'rejected', 'cancelled', 'returned', 'partial_return',
  'rerouted', 'unknown',
]);

const enc = new TextEncoder();
const dec = new TextDecoder();

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin);
}

function fromBase64(text: string): Uint8Array {
  const bin = atob(text);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export async function hashUid(uid: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(`dawaya-pharmacy-offline:${uid}`));
  return toBase64(new Uint8Array(digest));
}

/**
 * Builds the summary from live UI objects, copying ONLY the allowed
 * fields. Extra fields on the input (customer, phone, chat, Rx image,
 * payment, price, cost...) are never read into the snapshot.
 */
export async function buildOfflineSnapshot(input: OfflineSnapshotInput): Promise<OfflineSnapshot | null> {
  if (!input.uid || !input.pharmacyId || !input.staffRole) return null;
  const orders: OfflineOrderSummary[] = (input.orders || []).slice(0, MAX_ORDERS).map((o) => ({
    id: String(o.id || ''),
    status: ORDER_STATUSES.has(String(o.status)) ? String(o.status) : 'unknown',
    total: typeof o.total === 'number' && Number.isFinite(o.total) ? o.total : null,
    createdAtMs: Number(o.createdAtMs || 0) || 0,
  })).filter((o) => o.id);
  const inventory: OfflineInventorySummary[] = (input.inventory || []).slice(0, MAX_INVENTORY).map((i) => ({
    sku: String(i.id || i.sku || ''),
    qty: Number(i.qty || 0) || 0,
  })).filter((i) => i.sku);
  return {
    v: 1,
    uidHash: await hashUid(input.uid),
    pharmacyId: String(input.pharmacyId),
    staffRole: String(input.staffRole),
    operatingStatus: (OPERATING.has(input.operatingStatus) ? input.operatingStatus : 'closed') as OfflineSnapshot['operatingStatus'],
    orders,
    inventory,
    savedAt: input.savedAt ?? Date.now(),
  };
}

interface StoredRecord {
  v: 1;
  salt: string;
  iv: string;
  ciphertext: string;
}

async function deriveKey(uid: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', enc.encode(uid), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations: 120_000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptSnapshot(snapshot: OfflineSnapshot, uid: string): Promise<StoredRecord> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(uid, salt);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: enc.encode(snapshot.uidHash) as BufferSource },
    key,
    enc.encode(JSON.stringify(snapshot)) as BufferSource,
  );
  return { v: 1, salt: toBase64(salt), iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(ciphertext)) };
}

/**
 * Decrypts only for the same account: a different uid derives a different
 * key (and a different uidHash AAD), so decryption fails and the caller
 * discards the record instead of showing another pharmacy's summary.
 */
export async function decryptSnapshot(record: StoredRecord, uid: string): Promise<OfflineSnapshot | null> {
  try {
    if (!record || record.v !== 1) return null;
    const uidHash = await hashUid(uid);
    const key = await deriveKey(uid, fromBase64(record.salt));
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(record.iv) as BufferSource, additionalData: enc.encode(uidHash) as BufferSource },
      key,
      fromBase64(record.ciphertext) as BufferSource,
    );
    const parsed = JSON.parse(dec.decode(plain)) as OfflineSnapshot;
    if (parsed?.v !== 1 || parsed.uidHash !== uidHash || !parsed.pharmacyId) return null;
    return parsed;
  } catch {
    return null;
  }
}

/* ── Storage (IndexedDB; injectable for tests) ─────────────────────────── */

export interface SnapshotStorage {
  read(): Promise<StoredRecord | null>;
  write(record: StoredRecord): Promise<void>;
  clear(): Promise<void>;
}

const IDB_NAME = 'dawaya_pharmacy_offline_v1';
const IDB_STORE = 'snapshot';
const IDB_KEY = 'last-opened';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const indexedDbSnapshotStorage: SnapshotStorage = {
  async read() {
    if (typeof indexedDB === 'undefined') return null;
    const db = await openDb();
    return new Promise((resolve) => {
      const req = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve((req.result as StoredRecord) || null);
      req.onerror = () => resolve(null);
    });
  },
  async write(record) {
    if (typeof indexedDB === 'undefined') return;
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(record, IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },
  async clear() {
    if (typeof indexedDB === 'undefined') return;
    const db = await openDb();
    return new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  },
};

export async function saveOfflineSnapshot(
  input: OfflineSnapshotInput,
  storage: SnapshotStorage = indexedDbSnapshotStorage,
): Promise<boolean> {
  try {
    const snapshot = await buildOfflineSnapshot(input);
    if (!snapshot) return false;
    await storage.write(await encryptSnapshot(snapshot, input.uid));
    return true;
  } catch {
    return false;
  }
}

/**
 * Loads the summary for this account only. A record that does not decrypt
 * for this uid (different account, tampered, old format) is discarded.
 */
export async function loadOfflineSnapshot(
  uid: string,
  storage: SnapshotStorage = indexedDbSnapshotStorage,
): Promise<OfflineSnapshot | null> {
  try {
    if (!uid) return null;
    const record = await storage.read();
    if (!record) return null;
    const snapshot = await decryptSnapshot(record, uid);
    if (!snapshot) {
      await storage.clear().catch(() => {});
      return null;
    }
    return snapshot;
  } catch {
    return null;
  }
}

export async function clearOfflineSnapshot(
  storage: SnapshotStorage = indexedDbSnapshotStorage,
): Promise<void> {
  try {
    await storage.clear();
  } catch {
    /* best effort: sign-out must not hang on local cleanup */
  }
}
