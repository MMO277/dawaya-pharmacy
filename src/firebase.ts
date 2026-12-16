// Same Firebase project as the main Dawaya app: dawaya-343f8 (Spark free plan).
// Do NOT hardcode secrets here. Fill the web config from the Firebase console
// (project settings) or environment variables at build time.
// Auth: same Google account; pharmacy_owner role granted in main Dawaya opens
// this app directly. Admin (owner/super_admin/admin) approves join requests.
// Per-pharmacy isolation and private customer<->pharmacy chat are enforced by
// Firestore rules in the main project.
export const FIREBASE_PROJECT_ID = 'dawaya-343f8';
