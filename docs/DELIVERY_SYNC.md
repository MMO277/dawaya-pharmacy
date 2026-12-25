# Delivery sync + partial delivery (pharmacy app side)

One `commerceOrders` document is the single source of truth for the
customer, the pharmacy and the courier. This app reads the same fields
every other screen reads and never writes delivery stages directly.

## Contract with main Dawaya (trusted base, default https://dawaya.online)

- `POST /api/orders/:orderId/delivery-progress` `{ stage }`
  - `stage`: `picked_up` -> `arrived` -> `delivered`
  - Server checks the assigned courier/pharmacy and stage order, then
    stamps `deliveryStage`, `pickedUpAt` / `arrivedAt` / `deliveredAt`
    and `timeline` on the order. Repeating a stage answers
    `already: true` (noop).
  - Until main Dawaya serves this route, the pharmacy progress buttons
    (طلع للتوصيل / اتسلم) fail closed with an Arabic message and
    nothing changes. There is no direct-Firestore fallback.
- `POST /api/orders/:orderId/courier-return` `{ reason, lines: [{ index, returnedQty }] }`
  - Existing service for a partial/full door refusal. The server
    restocks refused quantities exactly once, adjusts the cash due,
    and stamps `payment.refund = { state: 'refund_due', amount }` for
    prepaid transfers.

## What this app shows (existing UI elements only)

- Status pill / timeline text: خرج مع المندوب -> المندوب وصل ->
  تم التسليم, or تسليم جزئي for `partial_return`.
- Returned items, `refund_due` amount and cash due inside the existing
  return pill.
- The «المندوب وصل» button is a new visual element, so it ships behind
  `VITE_DELIVERY_ARRIVED_BUTTON=1` (staging only) until before/after
  screenshots are approved for production. The partial-exception
  selection UI likewise waits for design approval; the validated
  service layer (`recordPartialReturn`) is ready behind it.

## Safety

- Production commerce stays closed (`acceptingOrders=false` on main);
  no billing, no design/CSS change in this change.
- Client gates (`canAdvanceDelivery`, partial-selection validation,
  role permissions) are UX only — the trusted endpoints re-check
  everything server-side.
