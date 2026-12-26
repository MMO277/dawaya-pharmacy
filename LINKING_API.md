# Dawaya Pharmacies — Pharmacy System Linking API

Status: **not live**. Pharmacy-system sync (API/Webhook, bridge agent,
periodic files) is fail-closed in the app until a real pharmacy
system is trialled. What works today is the manual Excel/CSV sheet
in the Inventory tab (matched rows only, applied to Firestore) and
manual editing. Nothing in the app claims automatic sync.

Staging track 2026-12-26 (main Dawaya repo, staging-gated, DO NOT
MERGE without approval): `POST /api/pharmacy/linking/test-connection`
validates the stored config SSRF-safe (HTTPS/443 only, no
credentials, DNS answers must all be public incl. metadata ranges)
and runs the health contract against a **mock adapter** — it never
fetches the pharmacy URL and never reports "linked"
(`mock_contract_ok_not_linked`). `POST
/api/pharmacy/linking/inventory-dry-run` authenticates the API key
by hash and validates the inventory contract applying nothing.
Live fetch/webhook/inventory-apply still need a real system, a
pinned-egress or host allow-list decision, and HMAC webhook
signing (never send the API key itself to the webhook).

Per-pharmacy preparation: the pharmacy owner can store API base URL +
webhook URL and generate an API key in the app (Account → ربط سيستم
الصيدلية, owner only). Only the SHA-256 hash + last 4 chars are
stored, in the owner-only Firestore document
`commercePharmacyLinkingPrivate/{pharmacyId}` (shape
`{ pharmacyId, linking, updatedAt }`; `linking` holds `method`,
`apiBaseUrl`, `webhookUrl`, `keyHash`, `keyLast4`, `lastSync`).
Only the pharmacy owner fetches or writes it — other staff roles
never request it in the client, and main Dawaya rules (PR40) enforce
owner-only server-side. It no longer lives in the member-readable
`commercePharmacyPrivate` inventory document. Regenerating a key
invalidates the old one. URLs are
shape-validated client-side (HTTPS, public hostname, no credentials,
no fragment, no private/loopback IP literal) before storage.

## Explicitly disabled (SSRF)

- The browser never fetches a pharmacy-entered URL: no connection
  test, no webhook ping, no health check from the client. A browser
  fetch to a user-chosen URL is an SSRF/exfiltration surface and CSP
  blocks it anyway; the old test button is locked with that reason.
- No order-event dispatch, inventory push or order pull exists yet.

## Server endpoint required before enabling (main Dawaya)

Host on the existing trusted backend (Cloudflare Worker / Firebase
Functions, free tier) with privileged Firestore access. Requirements:

- Authenticate the pharmacy API key by hash lookup; scope every
  read/write to that one pharmacy; rate-limit per pharmacy/IP.
- Connection test / webhook dispatch SSRF defences: HTTPS only;
  resolve DNS and block private, loopback, link-local and cloud
  metadata ranges after resolution with a pinned connection
  (DNS-rebinding safe); refuse redirects to another origin; ~5s
  timeout; response-size cap; no Dawaya credentials sent; sign webhook
  payloads (HMAC with a per-pharmacy secret) with retry/backoff.
- Inventory push validation: `medId` must exist in the catalogue,
  price/qty ranges, row cap, merge without wiping fields the push
  does not own; set `linking.lastSync` only on success.

Endpoints to implement:

- `POST /api/pharmacy/inventory` — pharmacy system pushes inventory
  `{items:[{medId,barcode,name,ingredient,price,qty,rxOnly}]}` with
  its API key; writes `commercePharmacyPrivate/{pharmacyId}.inventories`.
- `GET /api/pharmacy/orders` — pending orders for that pharmacy only.
- Order-event webhook dispatch on order create/accept/reject:
  `order.created`, `order.accepted`, `order.rejected`, `stock.deduct`,
  `stock.restore`. Body `{type, pharmacyId, orderId, lines, at}`.
- Connection test: server-side `GET {apiBaseUrl}/health` under the
  SSRF rules above.

## Rules dependency

Done client-side: linking settings (incl. `keyHash`) read/write only
the owner-only `commercePharmacyLinkingPrivate/{pharmacyId}` document
(main Dawaya PR40 rules). Any legacy `linking` field left in
`commercePharmacyPrivate/{pharmacyId}` from before the move must be
purged server-side in main Dawaya — this client no longer reads or
writes it, and commerce is still closed. See
`docs/SECURITY_DEPENDENCIES.md` for the remaining private-document
items.
