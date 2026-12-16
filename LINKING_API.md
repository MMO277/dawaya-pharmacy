# Dawaya Pharmacies — Pharmacy System Linking API

Per-pharmacy linking. Each pharmacy generates its own API key in the app
(Account → ربط سيستم الصيدلية). Only the SHA-256 hash + last 4 chars are
stored, in Firestore `commercePharmacyPrivate/{pharmacyId}.linking`
(`method`, `apiBaseUrl`, `webhookUrl`, `keyHash`, `keyLast4`, `lastSync`).
Regenerating a key invalidates the old one.

## Works today (client-side, in the app)
- API base URL + webhook URL fields, saved per pharmacy (Firestore + local).
- API key generation (shown once, hash stored).
- Connection test: `GET {apiBaseUrl}/health` (Bearer key if just generated),
  8s timeout, real status/CORS error reported.
- Webhook ping: `POST {webhookUrl}` with `{"type":"dawaya.ping",...}`.

## Pharmacy system must implement
- `GET {apiBaseUrl}/health` → 200.
- `POST {webhookUrl}` — receives order events from Dawaya:
  `order.created`, `order.accepted`, `order.rejected`, `stock.deduct`,
  `stock.restore`. Header `Authorization: Bearer {apiKey}`.
  Body: `{type, pharmacyId, orderId, lines:[{barcode,name,qty,price}], at}`.
  Must allow CORS from `https://dawaya-pharmacy.pages.dev` for browser tests.
- Bridge/agent and periodic-file methods use the same payloads.

## Needs backend (not live yet)
Server-side endpoints Dawaya must host (Cloudflare Worker or Firebase
Functions, free tier) with a Firebase service account — cannot run in the
browser because verifying key hashes and writing other pharmacies' data
requires privileged access:
- `POST /api/pharmacy/inventory` — header `Authorization: Bearer {apiKey}`;
  body `{items:[{barcode,name,ingredient,price,qty,rxOnly}]}`; server hashes
  key, finds pharmacy, writes `commercePharmacyPrivate/{pharmacyId}.inventories`,
  sets `linking.lastSync`.
- `GET /api/pharmacy/orders` — pending orders for that pharmacy only.
- Order-event webhook dispatch from server on order create/accept/reject
  (reliable retries + signing), instead of browser dispatch.
- Firestore rules must keep `linking.keyHash` unreadable by other pharmacies
  and customers.
