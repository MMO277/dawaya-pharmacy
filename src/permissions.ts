/*
 * Least-privilege staff permissions (client gate).
 *
 * This matrix is the UI/action gate for Dawaya Pharmacies. It is NOT a
 * substitute for Firestore rules: the main Dawaya repo owns
 * firestore.rules and must enforce the same matrix server-side (see
 * docs/SECURITY_DEPENDENCIES.md). Until those rules land, a modified
 * client could still attempt writes the rules allow — which is why the
 * dependency is called out explicitly instead of claiming this file
 * secures the data by itself.
 *
 * Roles (canonical, as resolved by roleResolution.ts):
 *   pharmacy_owner    full pharmacy operations, incl. payment account
 *                     settings, pharmacy-system linking keys and the
 *                     «فريق العمل» team section (assign/suspend/remove
 *                     staff roles by Dawaya code — owner only, the
 *                     manager never manages the team)
 *   pharmacy_manager  day-to-day management: orders, prices/inventory,
 *                     discounts, operating state, delivery fee, payment
 *                     receipt confirmation and payment account settings
 *                     (main rules: isPharmacyManagerOrOwnerStrict).
 *                     No linking keys, no Rx identity verification.
 *   pharmacist        clinical work: order decisions, chat, Rx
 *                     verification, inventory view + clinical flags
 *                     (Rx-only / low-stock threshold), operating state.
 *                     No prices, discounts, payment or linking.
 *   pharmacy_employee counter work only: view orders/inventory/chat (never quote
 *                     an Rx or send chat) and
 *                     move an accepted order through preparation. Viewing
 *                     a thread never marks it read for the pharmacy.
 *                     No decisions, prices, discounts, payment, linking.
 *   owner/super_admin/admin (platform)
 *                     platform admin (join review list) only. Platform
 *                     admin alone never reads a pharmacy's orders, chat,
 *                     Rx, inventory, payment or linking data.
 *   chain_owner / regional_manager
 *                     no access in this app until a scoped chain/region
 *                     assignment exists to check against. Fail closed
 *                     instead of treating them as platform owners.
 */

export type Permission =
  | 'viewOrders'
  | 'decideOrders'
  | 'progressOrders'
  | 'reportFailedDelivery'
  | 'assignCourier'
  | 'confirmPaymentReceipt'
  | 'viewChat'
  | 'markChatRead'
  | 'sendChat'
  | 'quoteRx'
  | 'verifyRx'
  | 'viewInventory'
  | 'editInventoryPrices'
  | 'editInventoryClinical'
  | 'manageDiscounts'
  | 'manageOperating'
  | 'manageDeliveryFee'
  | 'viewReports'
  | 'viewCostPrices'
  | 'managePaymentSettings'
  | 'manageLinking'
  | 'manageTeam'
  | 'platformAdmin';

const MATRIX: Record<string, readonly Permission[]> = {
  pharmacy_owner: [
    'viewOrders', 'decideOrders', 'progressOrders', 'reportFailedDelivery', 'assignCourier',
    'confirmPaymentReceipt', 'viewChat', 'markChatRead', 'sendChat', 'quoteRx', 'verifyRx',
    'viewInventory', 'editInventoryPrices', 'editInventoryClinical',
    'manageDiscounts', 'manageOperating', 'manageDeliveryFee',
    'viewReports', 'managePaymentSettings', 'manageLinking', 'viewCostPrices',
    'manageTeam',
  ],
  pharmacy_manager: [
    'viewOrders', 'decideOrders', 'progressOrders', 'reportFailedDelivery', 'assignCourier',
    'confirmPaymentReceipt', 'viewChat', 'markChatRead', 'sendChat', 'quoteRx',
    'viewInventory', 'editInventoryPrices', 'editInventoryClinical',
    'manageDiscounts', 'manageOperating', 'manageDeliveryFee',
    'viewReports', 'managePaymentSettings', 'viewCostPrices',
  ],
  pharmacist: [
    'viewOrders', 'decideOrders', 'progressOrders', 'reportFailedDelivery', 'assignCourier',
    'viewChat', 'markChatRead', 'sendChat', 'quoteRx', 'verifyRx',
    'viewInventory', 'editInventoryClinical',
    'manageOperating',
  ],
  pharmacy_employee: [
    'viewOrders', 'progressOrders', 'assignCourier',
    'viewChat',
    'viewInventory',
  ],
  owner: ['platformAdmin'],
  super_admin: ['platformAdmin'],
  admin: ['platformAdmin'],
  // Deliberately empty: no scoped assignment to verify in this app.
  chain_owner: [],
  regional_manager: [],
};

export function can(staffRole: string, permission: Permission): boolean {
  const granted = MATRIX[String(staffRole || '').trim().toLowerCase()];
  return Boolean(granted && granted.includes(permission));
}

export function permissionsFor(staffRole: string): readonly Permission[] {
  return MATRIX[String(staffRole || '').trim().toLowerCase()] || [];
}

export const STAFF_ROLE_LABELS: Record<string, string> = {
  pharmacy_owner: 'صاحب الصيدلية',
  pharmacy_manager: 'مدير الصيدلية',
  pharmacist: 'صيدلي',
  pharmacy_employee: 'موظف صيدلية',
  owner: 'صاحب المنصة',
  super_admin: 'إدارة المنصة',
  admin: 'إدارة المنصة',
};
