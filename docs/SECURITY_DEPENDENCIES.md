# Security dependencies on main Dawaya (firestore.rules / trusted endpoints)

This repo has no `firestore.rules`, no Cloud Functions and no server
code. It shares the main Dawaya Firebase project (`dawaya-343f8`), so
every client-side gate here (`src/permissions.ts`, role resolution,
offline fail-closed writes) is only as strong as the main repo's rules
and trusted endpoints. Commerce must stay closed until the items below
are enforced server-side and adversarially tested there. This file is
the exact dependency list for the Batch C client fixes; it does not
claim the server side is done.

## Staff least privilege (mirror of src/permissions.ts)

Canonical roles: `pharmacy_owner`, `pharmacy_manager`, `pharmacist`,
`pharmacy_employee` (main rules also spell it `employee` — pick one
spelling everywhere). Platform `owner`/`super_admin`/`admin` get no
pharmacy tenant data. `chain_owner`/`regional_manager` get nothing
until a scoped chain/region assignment is checked in rules.

Required rule changes in main Dawaya:

1. `commercePharmacyPrivate/{pharmacyId}` — today any pharmacy member
   (incl. employee, and couriers by email/uid, and admin) can get and
   update/delete the whole document, which mixes inventory, cost
   prices, courier contacts and unit rules. Split it:
   - inventory/prices write: owner/manager only; pharmacist clinical
     flags (`rxOnly`, `minShelfBoxes`) only; employee read-only or no
     read of cost fields.
   - `linking` (key hash, URLs, method): done — this client now
     reads/writes only the owner-only
     `commercePharmacyLinkingPrivate/{pharmacyId}` document (shape
     `{ pharmacyId, linking, updatedAt }`, main PR40 rules); other
     roles never fetch it. Main must still purge any legacy `linking`
     field left in `commercePharmacyPrivate` server-side and keep it
     member/courier/admin unreadable.
   - delete: nobody client-side.
   - field-level validation: price/qty ranges, no payment identifiers
     (already), inventory entry shape.
2. `commercePharmacies/{pharmacyId}` — today any member can update
   most fields. Restrict: `operatingStatus`/`prepMinutes`
   owner/manager/pharmacist; `deliveryFee`/`paymentMethods`
   owner/manager; identity/verification fields admin only (already);
   validate `deliveryFee` 0–500 and `prepMinutes` range in rules.
3. `commercePromos/{code}` — today any member can create/update/
   delete the pharmacy's codes. Restrict create/update/delete to
   owner/manager of `scope`; keep the 30% cap and the redeem-only
   `usedCount +1` path.
4. `commerceOrders` / `commerceRxThreads` — participant-only read
   (already strict), plus:
   - order decision/progress/payment-confirm transitions by role:
     decide (accept/reject/cancel/return) owner/manager/pharmacist via
     trusted endpoint; progress also employee; payment receipt
     confirmation owner/manager only (trusted endpoint must check the
     caller's role, not just pharmacy membership).
   - Rx chat append-only: a pharmacy update may only append one
     `sender:'pharmacist'` message (plus `updatedAt`,
     `pharmacistLastReplyAt`, `pharmacistReadAt`); existing messages,
     `patientUid`, `pharmacyId`, quote fields immutable; message text
     length cap; employee cannot send. Same for patient side.
   - no client delete (already).
5. `commercePharmacyPaymentPrivate/{pharmacyId}` — already
   owner/manager strict; keep. Payment identifier reveal only via
   trusted endpoint to the order's patient after acceptance (already).
6. Staff assignment: `commerceStaffRoles/{email}` and `roles/{uid}`
   must always carry an explicit role. A binding with no role must not
   default to owner anywhere server-side (client now defaults to
   employee). Deactivation (`active:false`) must revoke in rules and
   in trusted endpoints, not only in this client. Email-keyed binding
   requires a verified email claim in rules.
7. Join approval: provisioning (pharmacy + role + registry docs) stays
   in main Dawaya admin; this app only lists applications and locks
   the decision buttons.

## Linking server (not built — client is fail-closed)

No browser fetch of pharmacy URLs exists anymore. Before linking is
enabled, main Dawaya needs a server endpoint that:

- authenticates the pharmacy API key by hash lookup, rate-limits per
  pharmacy/IP, and scopes every read/write to that pharmacy;
- for connection tests and webhook dispatch: HTTPS only, resolves DNS
  and blocks private/loopback/link-local/metadata ranges after
  resolution (DNS-rebinding safe, pinned connection), refuses
  redirects to a different origin, caps timeout (~5s) and response
  size, sends no Dawaya credentials, and signs webhook payloads;
- validates inventory pushes (medId must exist in catalogue, price/qty
  ranges, row cap) before writing `commercePharmacyPrivate`.

## Push notifications (not built — client says so)

No FCM token registration, no sender. Enabling push needs: device
token storage scoped to the staff user/pharmacy, server send on
order/Rx events with role filtering, token cleanup on sign-out, and a
native build with the messaging plugin. Until then the UI only claims
in-app notifications while open.

## Retention / Rx identity verification (not built — locked in UI)

- Automatic deletion of Rx images/messages after 12/24h needs a
  server job; the client no longer offers it as a working setting.
- Rx + ID-card name verification needs the ID image bound to the
  thread/order and a recorded decision field the accept endpoint
  checks; buttons are locked until then.

## Offline / cache

- Firestore uses memory-only cache here on purpose: private
  orders/chat/Rx are not persisted on the device, and writes fail
  closed offline. Server rules must not assume queued client writes.
- The Capacitor shell loads the latest web bundle from Cloudflare
  Pages; shell/manifest are `no-store`, hashed assets immutable.

## APK release gate

- No keystore in this repo; workflow fails closed without the four
  release signing secrets and verifies the signer is not the debug
  certificate. The owner must create the release key outside git,
  back it up, register its fingerprints in Firebase, and set the
  secrets (`ANDROID_RELEASE_SIGNING.md`). Existing debug-signed
  installs need one uninstall/reinstall. Remove the debug fingerprint
  from Firebase after transition.

## Fake-order policy (client support landed; server decides)

This app now reads the structured policy fields off `commerceOrders`
(`src/orderPolicy.ts`: contacts, `cancelledBy`, not-received /
failed-delivery, courier, customer standing / prepaid-required) and
can send two trusted-endpoint reports. No screen renders the new data
and no button calls the new services yet — that UI needs approved
before/after pictures first. Nothing here decides a warning,
restriction, prepayment requirement or ban; those stay server-side
after review.

Main Dawaya must serve, authorizing the assigned pharmacy's
owner/manager/pharmacist (failed delivery) and dispatch roles
(assign courier), validating stage and fields server-side, restoring
stock exactly once, and failing closed while commerce is closed:

- `POST /api/pharmacy/orders/:id/failed-delivery`
  `{ reasonCode, note, contactAttempts, feeResponsibility }` where
  `reasonCode` is one of `customer_unreachable`, `customer_absent`,
  `customer_refused`, `wrong_address`, `address_inaccessible`,
  `pharmacy_error`, `courier_error`, `other`. `feeResponsibility`
  (`customer` / `pharmacy` / `review`) is only the client's proposal;
  the server records the reviewed liability. Only from
  `picked_up`/`delivery`.
- `POST /api/pharmacy/orders/:id/assign-courier` `{ courierId }`,
  only after acceptance and before the order closes; the courier must
  belong to the same pharmacy.

Until those routes exist the client calls fail closed (HTTP error,
nothing changed) — there is no direct-Firestore fallback.
