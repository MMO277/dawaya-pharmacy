import { useEffect, useMemo, useRef, useState } from 'react';
import { UnslopIcon } from './UnslopIcons';
import SmartChoiceSelect from './SmartChoiceSelect';
import { APPEARANCE_OPTIONS, readAppearance, setAppearance, type AppearancePreference } from './theme';
import { Capacitor } from '@capacitor/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import { auth, db, googleProvider, signInWithPopup, signInWithRedirect, signInWithCredential, getRedirectResult, onAuthStateChanged, signOut, doc, getDoc, getDocs, collection, query, where, onSnapshot, setDoc, updateDoc, runTransaction, writeBatch, limit, orderBy, type User } from './firebase';
import {
  ACTIVE_REMOTE_ORDER_STATUSES, ACTIVE_RX_STATUSES,
  ORDER_ACTIVE_LISTENER_LIMIT, ORDER_RECENT_LISTENER_LIMIT,
  RX_ACTIVE_LISTENER_LIMIT, RX_RECENT_LISTENER_LIMIT,
  isMissingIndexError, listenerWindowCutoff, unionListenerDocs,
} from './listenerBounds';
import { runOrderAction, confirmPaymentReceipt, decidePaymentProof } from './orderActions';
import { readOrderPolicyFields, type OrderPolicyFields } from './orderPolicy.ts';
import { readDeliverySync, type DeliverySyncFields } from './deliverySync.ts';
import {
  PAYMENT_METHOD_LABELS, PAYMENT_STATUS_LABELS, orderPaymentOf,
  normalizeEgyptianMobile, normalizeInstapayId, normalizePaymentMethods,
  isPaymentProofReviewable, isTransferDispatchBlocked, isTransferMethod,
  normalizePaymentProof, PAYMENT_PROOF_REASON_MAX,
  type OrderPayment, type PaymentMethod, type PaymentProof, type PaymentProofDecision,
} from './paymentMethods';
import {
  ORDER_STATUS_LABEL, REASON_PRESETS, buildDecisionPayload, canDecideLines, canReject, canReturn,
  isPartialDecision, mapRemoteOrderStatus, parseCatalogue, rankInventoryAlternatives, resolveReason,
  searchCatalogue, unitLabelAr, validateLineChoices,
  type AlternativeCandidate, type CatalogueEntry, type LineChoice, type ReasonKind, type UiOrderStatus,
} from './orderDecisions';
import { unitRulesMirrorPatch } from './unitRules.ts';
import {
  COL_PHARMACY_COST_PRIVATE, sanitizeCosts, splitInventoriesCost,
} from './pharmacyCostPrivate';
import { resolveStaffRole, ADMIN_ROLES, PHARMACY_ROLES } from './roleResolution';
import { can, STAFF_ROLE_LABELS } from './permissions';
import { buildOperatingStatusPatch, resolveOperatingStatusSnapshot, type OperatingStatus } from './pharmacyRegistry';
import {
  buildJoinApplication, buildPromoDoc, clearDpLocalStorage, performSignOut,
  mapJoinApplication, mapPromo, matchSheetRows, mergeInventoryEntry,
  normalizePromoCode, parseInventorySheet, parseRxQuoteTotal, planRxQuote, planRxReply, rxUnreadCount,
  validateChatText, validateDeliveryFee, validateJoinForm, validateLinkingUrl, validateRxQuote,
  validatePromo,
  PROMO_MAX_PCT, type DiscountView, type JoinReqView,
} from './pharmacyOps';
import { GoogleAuthProvider as WebGoogleAuthProvider } from 'firebase/auth';
import { authErrMsg, consumeGoogleRedirectPending, markGoogleRedirectPending, shouldFallbackToRedirect } from './authErrors';
import {
  initPharmacyPush, unregisterPharmacyPush,
  enablePharmacyWebPush, disablePharmacyWebPush,
  getPharmacyWebPushStatus, refreshPharmacyWebPush,
  type PushAccount, type WebPushStatus,
} from './pushNotifications';
import {
  biometricErrorMessageAr, biometricStatus, clearBiometricLockBinding,
  disableBiometricLock, enableBiometricLock, hasBiometricBridge,
  registerBiometricFallbackHandler,
} from './biometricLock';
import { clearOfflineSnapshot, loadOfflineSnapshot, saveOfflineSnapshot } from './offlineSnapshot';
import {
  ORDER_CHAT_COLLECTION, orderChatViewMessages, planOrderChatReply,
  stripLegacyOrderChatFields,
} from './orderChat.ts';
import {
  TEAM_ROLE_OPTIONS, TEAM_ROLES, TEAM_ROLE_LABELS, TEAM_ROLE_DESCRIPTIONS,
  assignTeamRole, assignableTeamRole, canManageTeam, isTeamMemberSuspended,
  listTeamMembers, lookupTeamPerson, normalizeDawayaCode, removeTeamMember,
  suspendTeamMember, teamRoleLabel, teamStatusLabel,
  type TeamMember, type TeamPerson, type TeamRole,
} from './pharmacyTeam.ts';

/*
 * دوايا صيدليات — واجهة كاملة من البروتوتايب المعتمد (Space dwy-llsydlyt).
 * تسجيل Google حقيقي على نفس Firebase بتاع دوايا الأساسي (dawaya-343f8).
 * الدور بييجي من claims أو roles/{uid} أو commerceStaffRoles/{email} بس (P0-2).
 * commerceConfig/global مش مصدر صلاحيات لأنه مقروء لأي مستخدم مسجل.
 * الطلبات/الروشتات/المخزون مربوطة Firestore بنفس مجموعات دوايا الأساسي:
 * commerceOrders, commerceOrderChats, commerceRxThreads,
 * commercePharmacyPrivate/{pharmacyId}.inventories
 * شات الطلب في commerceOrderChats/{orderId} بس، عمره ما بييجي من مستند
 * الطلب (المندوب بيقرأ الطلب كله للتوصيل): أي chat قديم على الطلب بيتمسح
 * من النسخة اللي في الذاكرة قبل ما يوصل لأي شاشة (orderChat.ts).
 * العزل: الصيدلية تقرأ pharmacyId بتاعها بس. صاحب المنصة مالوش listener على
 * الطلبات/شات الطلب/الروشتات، والقواعد بتمنع الأدمن والمندوب من قراءة
 * الشات، فالتطبيق ما بيطلبوش أصلًا من غير ربط صيدلية.
 * الليسنرز محدودة: النشط كله + نافذة آخر ١٨٠ يوم، بسقوف عددية (listenerBounds).
 */

type Role = 'guest' | 'applicant' | 'pharmacy' | 'owner';
type Tab = 'orders' | 'messages' | 'inventory' | 'discount' | 'reports' | 'team' | 'account' | 'admin';
type OrderStatus = UiOrderStatus;

interface Item {
  id: string; name: string; ingredient: string; price: number; qty: number;
  barcode: string; rxOnly: boolean; lowAt: number;
}
interface OrderLine {
  itemId: string; name: string; qty: number; price: number;
  unit?: string; ingredient?: string;
  availability?: 'available' | 'unavailable' | 'alternative';
  alternative?: { medId: string; name: string; price?: number };
}
interface CustomLine {
  customId: string; name: string; qty: number; note?: string;
  unitPrice: number | null;
  pricingStatus: 'pending_pharmacy' | 'priced' | 'rejected';
  availability: 'pending' | 'available' | 'unavailable';
}
interface Order {
  id: string; customer: string; phone: string;
  lines: OrderLine[]; customLines?: CustomLine[];
  status: OrderStatus; createdAt: string; createdAtMs: number;
  rx?: boolean; idCard?: boolean; verified?: 'pending' | 'approved' | 'rejected';
  rejectionReason?: string; returnReason?: string; deducted?: boolean;
  rating?: number; discount?: string;
  payment?: OrderPayment; total?: number; remoteStatus?: string;
  // Patient uid from the order document: only used to bind a legacy
  // order's first commerceOrderChats document on reply. Never rendered,
  // never in the offline snapshot (allowlist summary drops it).
  patientUid?: string;
  // Fake-order policy data layer (contacts / cancelledBy / not-received /
  // courier / customer standing), read from the server-stamped document.
  // Data only for now: no screen renders it until a before/after design
  // is approved, so nothing visual changes with this field.
  policy?: OrderPolicyFields;
  // Delivery sync (خرج/وصل/تم التسليم/تسليم جزئي + returned items +
  // refund_due), read from the same server-stamped order document the
  // customer and courier see. Labels/timeline text only — no new
  // visual element ships without before/after approval.
  delivery?: DeliverySyncFields;
}
interface Msg { from: 'customer' | 'pharmacy' | 'admin'; text: string; time: string; rx?: boolean }
interface Thread { id: string; customer: string; orderId: string; unread: number; rx?: boolean; status: string; quotedTotalEgp?: number; rxImage: string; messages: Msg[];
  // 'order' = commerceOrderChats/{orderId}; 'rx' = commerceRxThreads.
  kind: 'rx' | 'order'; patientUid?: string; updatedAtMs: number }
type Discount = DiscountView;
type JoinReq = JoinReqView;

const seedItems: any[] = [];

const seedOrders: any[] = [];

const seedThreads: any[] = [];

const loyal: {name:string;orders:number;spend:number;last:string}[] = [];

const linkMethods = [
  { id: 'api', name: 'API + Webhook مباشر', speed: 'غير مفعّل بعد', need: 'سيستم صيدلية حديث بيدعم API', desc: 'الهدف إن الطلب يوصل لحظيًا والخصم يتبعت لسيستم الصيدلية — المزامنة دي لسه مش مفعّلة، والإعدادات هنا تجهيز بس.' },
  { id: 'agent', name: 'برنامج وسيط على كمبيوتر الصيدلية', speed: 'غير متاح بعد', need: 'تثبيت برنامج صغير وقراءة قاعدة بياناتهم المحلية', desc: 'للأنظمة القديمة اللي مفيهاش API — الوسيط لسه مش متاح، فالطريقة دي مقفولة دلوقتي.' },
  { id: 'files', name: 'ملفات جرد دورية تلقائية', speed: 'غير متاح بعد', need: 'تصدير ملف من سيستمهم في مجلد/رابط ثابت', desc: 'قراءة دورية تلقائية لسه مش متاحة — الشيت اليدوي من تبويب المخزون هو الشغال دلوقتي.' },
  { id: 'excel', name: 'شيت Excel يدوي ذكي', speed: 'عند الرفع', need: 'الصيدلي يرفع الشيت', desc: 'الموقع يقرأ الشيت لوحده ويعرض معاينة قبل تطبيق الأسعار والكميات.' },
  { id: 'manual', name: 'إدخال يدوي', speed: 'يدوي', need: 'تعديل من التطبيق', desc: 'آخر حل لو مفيش أي ربط: الكميات والأسعار تتعدل من هنا.' },
];

const statusLabel: Record<OrderStatus, string> = ORDER_STATUS_LABEL;

// No dp-* local persistence at all: logo/retention/linking/prices/
// waitlist used to resurrect a previous pharmacy's state on a shared
// device before auth resolved. Everything operational is Firestore;
// anything not yet backed by Firestore is locked/unavailable in the UI
// instead of saved locally with a success message.
const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
const egp = (n: number) => `${n.toLocaleString('ar-EG')} ج.م`;
const stampAr = (ms?: number) => (ms && Number.isFinite(ms)
  ? new Date(ms).toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' })
  : '');

// Sign out of BOTH layers: web Firebase session and native Google/Firebase
// session. Signing out of web only left a stale native session, so the next
// sign-in failed with a generic error. Every dp-* local key is cleared too:
// logo, linking URLs/key suffix, waitlist, retention etc. belong to the
// pharmacy that just signed out and must never surface for the next account
// on a shared device (legacy keys from older builds).
async function signOutEverywhere() {
  clearBiometricLockBinding();
  return performSignOut({
    isNative: Capacitor.isNativePlatform(),
    nativeSignOut: () => FirebaseAuthentication.signOut(),
    webSignOut: () => signOut(auth),
    currentUser: () => auth.currentUser,
    clearLocal: () => clearDpLocalStorage(localStorage),
  });
}

export default function App() {
  const [splash, setSplash] = useState(true);
  const [role, setRole] = useState<Role>('guest');
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState('');
  const [tab, setTab] = useState<Tab>('orders');
  // Inventory, orders, Rx, discounts, join applications and operating
  // status are Firestore data: never resurrect them from localStorage
  // (a previous account's copy on a shared device is not this pharmacy's
  // truth). The listeners below repopulate them.
  const [items, setItems] = useState<Item[]>(seedItems);
  const [orders, setOrders] = useState<Order[]>(seedOrders);
  const [threads, setThreads] = useState<Thread[]>(seedThreads);
  const [orderChats, setOrderChats] = useState<Thread[]>([]);
  const [discounts, setDiscounts] = useState<Discount[]>([]);
  const [joins, setJoins] = useState<JoinReq[]>([]);
  const [openState, setOpenState] = useState<OperatingStatus>('closed');
  const [openStateKnown, setOpenStateKnown] = useState(false);
  const openStateChangedAt = useRef(0);
  const handleSignOutRef = useRef<() => Promise<void>>(async () => {});
  const [pharmacyName, setPharmacyName] = useState('');
  const [prep, setPrep] = useState(20);
  const [notice, setNotice] = useState('');
  const [showNotifs, setShowNotifs] = useState(false);
  const [staffRole, setStaffRole] = useState('');
  const [deliveryFee, setDeliveryFee] = useState<number | null>(null);
  const [pharmacyId, setPharmacyId] = useState('');
  const [syncError, setSyncError] = useState('');
  const [online, setOnline] = useState(() => !isOffline());
  // Offline last-opened summary (encrypted, account-bound; see
  // offlineSnapshot.ts). snapshotMode = showing that summary read-only
  // because live role/data could not load; it ends when the net returns.
  const [snapshotMode, setSnapshotMode] = useState(false);
  const [snapshotSavedAt, setSnapshotSavedAt] = useState(0);
  const snapshotModeRef = useRef(false);
  const [syncEpoch, setSyncEpoch] = useState(0);
  const [fromCache, setFromCache] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState(0);
  // Prices are "uploaded" exactly when Firestore inventory exists —
  // never a local flag that can claim prices the cloud does not have.
  const pricesUploaded = items.length > 0;

  useEffect(() => { const t = setTimeout(() => setSplash(false), 1250); return () => clearTimeout(t); }, []);
  useEffect(() => {
    registerBiometricFallbackHandler(async () => {
      await handleSignOutRef.current().catch(() => {});
    });
  }, []);
  useEffect(() => {
    const on = () => {
      setOnline(true);
      if (snapshotModeRef.current) {
        snapshotModeRef.current = false;
        setSnapshotMode(false);
        setSyncEpoch((n) => n + 1);
      }
    };
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  useEffect(() => {
    // Only consume a redirect result when this tab actually started a
    // redirect sign-in. Running it on every load showed its rejection
    // (stale state / domain config) as an error banner to every visitor.
    if (consumeGoogleRedirectPending()) {
      getRedirectResult(auth).catch((e: any) => setAuthError(authErrMsg(e)));
    }
    // Restore from native Google session if web persistence was lost in WebView.
    if (Capacitor.isNativePlatform()) {
      FirebaseAuthentication.getCurrentUser().then(async (cur: any) => {
        if (cur?.user && !auth.currentUser) {
          const t = await FirebaseAuthentication.getIdToken().catch(() => null);
          if (t?.token) await signInWithCredential(auth, WebGoogleAuthProvider.credential(t.token)).catch((e:any)=>setAuthError(authErrMsg(e)));
        }
      }).catch(() => {});
    }
    const unsub = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      if (!u) { setAuthLoading(false); setRole('guest'); setPharmacyId(''); setStaffRole(''); setThreads([]); setOrderChats([]); return; }
      try {
        const email = (u.email || '').trim().toLowerCase();
        const token = await u.getIdTokenResult(true).catch(() => u.getIdTokenResult().catch(() => null));
        // P0-2: trusted sources only — claims, roles/{uid}, and this user's own
        // commerceStaffRoles/{email} document. commerceConfig/global is readable
        // by every signed-in user and is never a source of staff roles, and there
        // is no hardcoded owner email (rules trust claims + roles/{uid} only).
        const [roleSnap, staffSnap] = await Promise.all([
          getDoc(doc(db, 'roles', u.uid)).catch(() => null),
          email ? getDoc(doc(db, 'commerceStaffRoles', email)).catch(() => null) : Promise.resolve(null),
        ]);
        const { role: r, pharmacyId } = resolveStaffRole({
          uid: u.uid,
          email,
          emailVerified: u.emailVerified === true,
          claims: token?.claims || {},
          roleDoc: roleSnap?.exists() ? (roleSnap.data() as any) : null,
          staffDoc: staffSnap?.exists() ? (staffSnap.data() as any) : null,
        });
        // Platform admin alone gets no pharmacy binding here: admin must
        // not read a pharmacy's orders/chat/Rx/inventory/payment data.
        // A pharmacy dashboard needs an explicit pharmacy role AND its
        // pharmacyId — a bare pharmacyId no longer grants access.
        if (ADMIN_ROLES.includes(r)) {
          setStaffRole(r);
          await clearOfflineSnapshot();
          setPharmacyId(''); setRole('owner'); setTab('admin');
        } else if (PHARMACY_ROLES.includes(r) && pharmacyId) {
          setStaffRole(r);
          snapshotModeRef.current = false; setSnapshotMode(false);
          setPharmacyId(pharmacyId); setRole('pharmacy'); setTab('orders');
        } else if (isOffline() || (!roleSnap && !staffSnap)) {
          // Offline (or role reads unreachable): same login, last saved
          // summary read-only. The snapshot is account-bound + encrypted;
          // another account's summary cannot decrypt and is discarded.
          // Live writes stay closed; server rules still decide on reconnect.
          const snap = await loadOfflineSnapshot(u.uid);
          if (snap) {
            snapshotModeRef.current = true; setSnapshotMode(true);
            setSnapshotSavedAt(snap.savedAt);
            setStaffRole(snap.staffRole);
            setPharmacyId(snap.pharmacyId);
            setOpenState(snap.operatingStatus); setOpenStateKnown(true);
            setOrders(snap.orders.map((o) => ({
              id: o.id, customer: '—', phone: '', lines: [],
              status: o.status as OrderStatus,
              createdAt: o.createdAtMs ? new Date(o.createdAtMs).toLocaleString('ar-EG') : '',
              createdAtMs: o.createdAtMs, total: o.total ?? undefined,
            })));
            setItems(snap.inventory.map((i) => ({
              id: i.sku, name: i.sku, ingredient: '', price: 0, qty: i.qty,
              barcode: '', rxOnly: false, lowAt: 3,
            })));
            setThreads([]); setOrderChats([]);
            setRole('pharmacy'); setTab('orders');
          } else {
            setStaffRole(r); setPharmacyId(''); setRole('applicant');
          }
        } else {
          // Online and this account is not pharmacy staff (never was, or
          // the role was revoked): any saved summary must not survive.
          setStaffRole(r);
          await clearOfflineSnapshot();
          setPharmacyId(''); setRole('applicant');
        }
      } catch (e: any) { setAuthError(authErrMsg(e)); setStaffRole(''); setPharmacyId(''); setRole('applicant'); }
      setAuthLoading(false);
    });
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live Firestore wiring — same collections as main Dawaya.
  useEffect(() => {
    // Showing the offline summary: keep it exactly as saved until the net
    // returns (syncEpoch then re-runs this effect for live data).
    if (snapshotModeRef.current && isOffline()) return;
    // Identity/tenant changed: never show the previous pharmacy's (or a
    // downgraded role's) data while new listeners load.
    setItems([]); setOrders([]); setThreads([]); setOrderChats([]); setDiscounts([]);
    setOpenStateKnown(false); setPharmacyName(''); setDeliveryFee(null);
    setFromCache(false);
    if (!user || (role !== 'pharmacy' && role !== 'owner')) { setJoins([]); return; }
    const isPharmacy = role === 'pharmacy' && !!pharmacyId;
    const mapLine = (l: any): OrderLine => ({
      itemId: l.medId || l.medName, name: l.medName || '', qty: Number(l.qty || 0), price: Number(l.unitPrice || 0),
      unit: l.unit || 'box', ingredient: l.ingredient || l.activeIngredient || '',
      availability: ['available', 'unavailable', 'alternative'].includes(l.availability) ? l.availability : undefined,
      alternative: (l.alternativeMedId || l.alternative?.medId)
        ? { medId: l.alternativeMedId || l.alternative.medId,
            name: l.alternativeName || l.alternative?.name || l.alternative?.medName || '',
            price: Number(l.alternativePrice ?? l.alternative?.price ?? l.alternative?.unitPrice ?? 0) || undefined }
        : undefined,
    });
    const mapOrder = (d: any): Order => { const policy = readOrderPolicyFields(d);
      return ({ id: d.id, customer: d.patientName || 'عميل دوايا', phone: policy.contacts.phone,
      lines: (d.items || []).map(mapLine),
      customLines: (Array.isArray(d.customItems) ? d.customItems : []).map((c: any): CustomLine => ({
        customId: String(c.customId || ''), name: String(c.name || ''), qty: Number(c.qty || 0),
        note: c.note ? String(c.note) : undefined,
        unitPrice: typeof c.unitPrice === 'number' ? c.unitPrice : null,
        pricingStatus: ['priced', 'rejected'].includes(c.pricingStatus) ? c.pricingStatus : 'pending_pharmacy',
        availability: ['available', 'unavailable'].includes(c.availability) ? c.availability : 'pending',
      })),
      // Missing/unknown status stays unknown (fail closed), never 'new'.
      status: mapRemoteOrderStatus(String(d.status || '')), createdAt: d.time || '',
      createdAtMs: Number(d.createdAt || d.updatedAt || 0), rating: d.rating?.stars,
      rejectionReason: d.rejectionReason || policy.cancelledBy.reason || '', returnReason: d.returnReason || '', deducted: d.deducted === true,
      payment: orderPaymentOf(d), total: typeof d.total === 'number' ? d.total : undefined,
      policy, delivery: readDeliverySync(d), patientUid: String(d.patientUid || d.uid || ''),
      remoteStatus: String(d.status || '') }); };
    // Staleness is per-listener: the banner shows while ANY listener is
    // still cache-only, and clears only when every listener has a
    // server-confirmed snapshot. A single boolean let whichever listener
    // fired last hide (or fake) the stale warning for all the others.
    const cacheByListener = new Map<string, boolean>();
    const publishCacheState = () => setFromCache([...cacheByListener.values()].some(Boolean));
    const onErr = (e: any, key = 'unknown') => {
      cacheByListener.set(key, true);
      publishCacheState();
      setSyncError('تعذر مزامنة بيانات الصيدلية من Firestore، واللي ظاهر ممكن يكون قديم: ' + String(e?.code || e?.message || e));
    };
    const noteSnapshot = (key: string, snap: any) => {
      const cached = Boolean(snap?.metadata?.fromCache);
      cacheByListener.set(key, cached);
      publishCacheState();
      if (!cached) {
        setLastSyncAt(Date.now());
        if (![...cacheByListener.values()].some(Boolean)) setSyncError('');
      }
    };
    // Bounded, pharmacy-scoped listeners only (see listenerBounds.ts):
    // everything still active + the last 180 days, each capped. Owner/admin
    // get no whole-collection order/Rx listener (private chat/Rx privacy;
    // rules deny it too) — without a pharmacyId there is nothing to listen to.
    const listenerUnsubs: Array<() => void> = [];
    let listenersDisposed = false;
    if (isPharmacy) {
      const cutoff = listenerWindowCutoff(Date.now());
      const orderSets = new Map<string, Map<string, any>>();
      const rxSets = new Map<string, Map<string, any>>();
      const publishOrders = () => setOrders(
        unionListenerDocs(orderSets.values())
          .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))
          .map(mapOrder)
      );
      const publishRx = () => setThreads(
        unionListenerDocs(rxSets.values())
          .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))
          .map((d: any) => ({ id: d.id, customer: d.patientName || 'عميل دوايا', orderId: d.id,
            kind: 'rx' as const, updatedAtMs: Number(d.updatedAt || d.createdAt || 0),
            unread: rxUnreadCount(d), rx: true, status: String(d.status || ''),
            quotedTotalEgp: typeof d.quotedTotalEgp === 'number' && d.quotedTotalEgp > 0 ? d.quotedTotalEgp : undefined,
            rxImage: typeof d.prescriptionImageUrl === 'string' && d.prescriptionImageUrl.startsWith('data:image/')
              ? d.prescriptionImageUrl : '',
            messages: (d.messages || []).map((m: any) => ({ from: m.sender === 'pharmacist' ? 'pharmacy' : 'customer', text: m.text || '', time: m.time || '' })) }))
      );
      // Order chat: commerceOrderChats only, scoped to this pharmacy.
      // The chat document carries no patient name (identity fields only),
      // so the customer label is joined from the order list at render;
      // a document that is not this pharmacy's never renders (fail
      // closed in orderChatViewMessages). No read stamp exists in the
      // rules shape for order chat, so unread stays 0 rather than
      // inventing local persistence of private content.
      const chatSets = new Map<string, Map<string, any>>();
      const publishOrderChats = () => setOrderChats(
        unionListenerDocs(chatSets.values())
          .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))
          .flatMap((d: any): Thread[] => {
            const messages = orderChatViewMessages(d, pharmacyId);
            // Purged (24h) chat documents stay out of the list entirely.
            if (!messages || messages.length === 0) return [];
            return [{ id: `order:${d.id}`, customer: 'عميل دوايا', orderId: String(d.orderId || d.id),
              kind: 'order', patientUid: String(d.patientUid || ''),
              updatedAtMs: Number(d.updatedAt || d.createdAt || 0),
              unread: 0, rx: false, status: '', rxImage: '', messages }];
          })
      );
      const attach = (
        key: string, qRef: any, sets: Map<string, Map<string, any>>,
        publish: () => void, fallbackQuery?: () => any
      ) => {
        if (listenersDisposed) return;
        listenerUnsubs.push(onSnapshot(qRef, (snap: any) => {
          if (listenersDisposed) return;
          noteSnapshot(key, snap);
          const set = new Map<string, any>();
          snap.docs.forEach((x: any) => set.set(x.id, key.startsWith('orders:')
            // Legacy embedded chat never enters memory/screens/snapshot:
            // order chat is read from commerceOrderChats only.
            ? stripLegacyOrderChatFields({ id: x.id, ...x.data() })
            : { id: x.id, ...x.data() }));
          sets.set(key, set);
          publish();
        }, (e: any) => {
          // Only a not-yet-deployed composite index falls back, to a capped
          // query in the same pharmacy scope. Permission errors stay denied.
          if (!listenersDisposed && fallbackQuery && isMissingIndexError(e)) attach(key, fallbackQuery(), sets, publish);
          else onErr(e, key);
        }));
      };
      attach('orders:active',
        query(collection(db, 'commerceOrders'), where('pharmacyId', '==', pharmacyId),
          where('status', 'in', [...ACTIVE_REMOTE_ORDER_STATUSES]), limit(ORDER_ACTIVE_LISTENER_LIMIT)),
        orderSets, publishOrders);
      attach('orders:recent',
        query(collection(db, 'commerceOrders'), where('pharmacyId', '==', pharmacyId),
          where('updatedAt', '>=', cutoff), orderBy('updatedAt', 'desc'), limit(ORDER_RECENT_LISTENER_LIMIT)),
        orderSets, publishOrders,
        () => query(collection(db, 'commerceOrders'), where('pharmacyId', '==', pharmacyId),
          limit(ORDER_ACTIVE_LISTENER_LIMIT + ORDER_RECENT_LISTENER_LIMIT)));
      attach('rx:active',
        query(collection(db, 'commerceRxThreads'), where('pharmacyId', '==', pharmacyId),
          where('status', 'in', [...ACTIVE_RX_STATUSES]), limit(RX_ACTIVE_LISTENER_LIMIT)),
        rxSets, publishRx);
      attach('rx:recent',
        query(collection(db, 'commerceRxThreads'), where('pharmacyId', '==', pharmacyId),
          where('updatedAt', '>=', cutoff), orderBy('updatedAt', 'desc'), limit(RX_RECENT_LISTENER_LIMIT)),
        rxSets, publishRx,
        () => query(collection(db, 'commerceRxThreads'), where('pharmacyId', '==', pharmacyId),
          limit(RX_ACTIVE_LISTENER_LIMIT + RX_RECENT_LISTENER_LIMIT)));
      // Recent-window only: chat content is purged 24h after the last
      // message, so an active-status listener would only re-read empty
      // documents. Same bound + missing-index fallback as orders/Rx;
      // employee sessions get the same read (view-only, rules-enforced).
      attach('order-chats:recent',
        query(collection(db, ORDER_CHAT_COLLECTION), where('pharmacyId', '==', pharmacyId),
          where('updatedAt', '>=', cutoff), orderBy('updatedAt', 'desc'), limit(ORDER_RECENT_LISTENER_LIMIT)),
        chatSets, publishOrderChats,
        () => query(collection(db, ORDER_CHAT_COLLECTION), where('pharmacyId', '==', pharmacyId),
          limit(ORDER_RECENT_LISTENER_LIMIT)));
    }
    const unsubOrders = () => { listenersDisposed = true; listenerUnsubs.forEach((u) => { try { u(); } catch { /* ignore */ } }); };
    const unsubRx = () => {};
    // Phase 3.4: repair the private conversion mirror from the canonical
    // public unitRules on open, so the first accept already converts a
    // custom pack correctly. Conversion only — no prices, no inventory
    // field is touched, and an absent public map never wipes the mirror.
    let publicUnitRules: any = undefined;
    let privateUnitRules: any = undefined;
    let mirrorChecked = '';
    const maybeRepairUnitRulesMirror = () => {
      if (!pharmacyId || publicUnitRules === undefined || privateUnitRules === undefined) return;
      const signature = JSON.stringify([publicUnitRules, privateUnitRules]);
      if (signature === mirrorChecked) return;
      mirrorChecked = signature;
      if (!can(staffRole, 'editInventoryPrices') || isOffline()) return;
      const patch = unitRulesMirrorPatch(publicUnitRules, privateUnitRules);
      if (patch) {
        void setDoc(doc(db, 'commercePharmacyPrivate', pharmacyId),
          { pharmacyId, unitRules: patch }, { mergeFields: ['pharmacyId', 'unitRules'] }).catch((e: any) => onErr(e, 'inventory'));
      }
    };
    let unsubInv = () => {};
    let legacyCostMigrationStarted = false;
    if (isPharmacy) unsubInv = onSnapshot(doc(db, 'commercePharmacyPrivate', pharmacyId), (snap) => {
      noteSnapshot('inventory', snap);
      privateUnitRules = snap.exists() ? (snap.data()?.unitRules ?? null) : null;
      maybeRepairUnitRulesMirror();
      const inv: any = snap.data()?.inventories || {};
      // Legacy cost migration: only an owner/manager session may read
      // or write the cost document, so only it moves legacy cost keys
      // out of this member-readable document (one transaction, cost
      // document values win). Staff sessions never request it.
      if (!legacyCostMigrationStarted && can(staffRole, 'viewCostPrices')
          && splitInventoriesCost(inv).hadLegacyCost) {
        legacyCostMigrationStarted = true;
        void runTransaction(db, async (tx: any) => {
          const privateRef = doc(db, 'commercePharmacyPrivate', pharmacyId);
          const costRef = doc(db, COL_PHARMACY_COST_PRIVATE, pharmacyId);
          const [privateSnap, costSnap] = await Promise.all([tx.get(privateRef), tx.get(costRef)]);
          if (!privateSnap.exists()) return;
          const split = splitInventoriesCost(privateSnap.data()?.inventories || {});
          if (!split.hadLegacyCost) return;
          const existing = sanitizeCosts(costSnap.exists() ? costSnap.data()?.costs : null);
          const now = Date.now();
          tx.set(privateRef, { pharmacyId, inventories: split.inventories, updatedAt: now },
            { mergeFields: ['pharmacyId', 'inventories', 'updatedAt'] });
          tx.set(costRef, { pharmacyId, costs: { ...split.costs, ...existing }, updatedAt: now },
            { mergeFields: ['pharmacyId', 'costs', 'updatedAt'] });
        }).catch(() => { legacyCostMigrationStarted = false; });
      }
      const list: Item[] = Object.entries(inv).map(([medId, v]: any) => ({ id: medId, name: v.medName || medId, ingredient: v.ingredient || '', price: Number(v.boxPrice || v.price || 0),
        qty: Number(v.warehouseBoxes ?? v.qty ?? 0), barcode: v.barcode || '', rxOnly: !!v.rxOnly, lowAt: Number(v.minShelfBoxes ?? 3) }));
      // Empty/missing inventory clears the list: stale items/prices from
      // an earlier snapshot must not keep selling.
      setItems(list);
    }, (e: any) => onErr(e, 'inventory'));
    // P1: operating status is registry data, not device data. It lives on
    // commercePharmacies/{canonicalId} so the patient app and every device
    // of the pharmacy see the same open/busy/closed state. Until the first
    // snapshot lands the UI says it is loading instead of guessing.
    let unsubProfile = () => {};
    if (isPharmacy) unsubProfile = onSnapshot(doc(db, 'commercePharmacies', pharmacyId), (snap) => {
      noteSnapshot('profile', snap);
      publicUnitRules = snap.exists() ? (snap.data()?.unitRules ?? null) : null;
      maybeRepairUnitRulesMirror();
      // A server-confirmed document with no operatingStatus yet (trial
      // pharmacy) resolves to closed+known so the owner can pick a
      // state; requiring the field first deadlocked the loading label.
      const resolved = resolveOperatingStatusSnapshot(
        { exists: snap.exists(), fromCache: Boolean(snap.metadata?.fromCache), data: snap.data() as any },
        openStateChangedAt.current,
      );
      if (resolved.status) setOpenState(resolved.status);
      setOpenStateKnown(resolved.known);
      const prepRemote = Number((snap.data() as any)?.prepMinutes);
      if (Number.isFinite(prepRemote) && prepRemote > 0) setPrep(prepRemote);
      const feeRemote = (snap.data() as any)?.deliveryFee;
      setDeliveryFee(typeof feeRemote === 'number' && Number.isFinite(feeRemote) ? feeRemote : null);
      setPharmacyName(String((snap.data() as any)?.nameAr || (snap.data() as any)?.name || (snap.data() as any)?.pharmacyName || ''));
    }, (e: any) => onErr(e, 'profile'));
    // Discount codes: commercePromos scoped to this pharmacy (the same
    // documents main Dawaya checkout reads). No local copy.
    let unsubPromos = () => {};
    if (isPharmacy && can(staffRole, 'manageDiscounts')) unsubPromos = onSnapshot(
      query(collection(db, 'commercePromos'), where('scope', '==', pharmacyId), limit(100)),
      (snap) => { noteSnapshot('promos', snap); setDiscounts(snap.docs.map((d) => mapPromo(d.id, d.data()))
        .sort((a, b) => a.code.localeCompare(b.code))); },
      (e: any) => onErr(e, 'promos'),
    );
    else setDiscounts([]);
    // Join applications: owner/admin only (rules: applicant, regional
    // manager or admin may read). Real list for review; the decision and
    // provisioning happen in the main Dawaya admin.
    let unsubJoins = () => {};
    if (role === 'owner') unsubJoins = onSnapshot(
      query(collection(db, 'pharmacyApplications'), limit(100)),
      (snap) => setJoins(snap.docs.map((d) => mapJoinApplication(d.id, d.data()))
        .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso))),
      (e: any) => onErr(e, 'joins'),
    );
    else setJoins([]);
    return () => { unsubOrders(); unsubRx(); unsubInv(); unsubProfile(); unsubPromos(); unsubJoins(); };
  }, [user, role, pharmacyId, staffRole, syncEpoch]);
  useEffect(() => {
    // Legacy cleanup: older builds persisted dp-* state locally. It is
    // never read now; delete it so it cannot leak to the next account.
    try { clearDpLocalStorage(localStorage); } catch { /* ignore */ }
  }, []);
  useEffect(() => {
    // Push: only a pharmacy-bound account registers this device, so a
    // locked phone hears about a new order. Owner/admin alone never
    // registers — no pharmacy binding, no order alerts, and never any
    // chat/Rx content (generic server copy only). Android APK uses FCM;
    // web/iPhone Web Push is enabled only from the settings button
    // (user gesture), here we just re-register an already-enabled
    // subscription whose endpoint may have rotated.
    if (!user || role !== 'pharmacy' || !pharmacyId) return;
    void refreshPharmacyWebPush({ user, pharmacyId }).catch(() => {});
    let cleanup: (() => void) | undefined;
    let cancelled = false;
    void initPharmacyPush({ user, pharmacyId, onOpenOrders: () => setTab('orders') })
      .then((fn) => { if (cancelled) fn(); else cleanup = fn; })
      .catch(() => {});
    return () => { cancelled = true; cleanup?.(); };
  }, [user, role, pharmacyId]);

  // Keep the offline summary fresh: only from server-confirmed online
  // data (never from cache, never while showing the summary itself).
  useEffect(() => {
    if (!user || role !== 'pharmacy' || !pharmacyId || !staffRole) return;
    if (!online || fromCache || snapshotMode || lastSyncAt === 0) return;
    const timer = setTimeout(() => {
      void saveOfflineSnapshot({
        uid: user.uid, pharmacyId, staffRole,
        operatingStatus: openState,
        orders: orders as unknown as Array<Record<string, unknown>>,
        inventory: items as unknown as Array<Record<string, unknown>>,
      });
    }, 1500);
    return () => clearTimeout(timer);
  }, [user, role, pharmacyId, staffRole, online, fromCache, snapshotMode, lastSyncAt, openState, orders, items]);

  // One messages list, same UI: Rx threads + order chats, newest first.
  // Order-chat customer labels join from the order list (the chat
  // document itself carries identity fields only, no name).
  const allThreads = [...threads, ...orderChats.map((t) => ({
    ...t,
    customer: orders.find((o) => o.id === t.orderId)?.customer || t.customer,
    patientUid: t.patientUid || orders.find((o) => o.id === t.orderId)?.patientUid || '',
  }))].sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  const unread = allThreads.reduce((a, t) => a + t.unread, 0);
  const lowItems = items.filter((i) => i.qty <= i.lowAt);
  const toast = (m: string) => { setNotice(m); setTimeout(() => setNotice(''), 4200); };
  // Cloud-first: the UI flips only after Firestore confirms, and a failure
  // is shown honestly instead of claiming the pharmacy state changed.
  const updateOpenState = async (next: OperatingStatus) => {
    if (!can(staffRole, 'manageOperating')) { toast('تغيير حالة التشغيل للمالك/المدير/الصيدلي بس.'); return; }
    if (isOffline()) { toast('مفيش اتصال، فحالة التشغيل ما اتغيرتش.'); return; }
    if (!pharmacyId) { toast('حسابك مش مربوط بصيدلية، فحالة التشغيل مش هتتزامن.'); return; }
    try {
      const patch = buildOperatingStatusPatch(next, prep, Date.now());
      await setDoc(doc(db, 'commercePharmacies', pharmacyId), patch, { merge: true });
      openStateChangedAt.current = patch.updatedAt;
      setOpenState(next);
      setOpenStateKnown(true);
      toast(next === 'open' ? 'الصيدلية مفتوحة وبتستقبل طلبات.' : next === 'busy' ? 'الصيدلية مشغولة — وقت تجهيز أطول باين للعميل.' : 'الاستقبال اتقفل مؤقتًا.');
    } catch (e: any) {
      toast('تعذر حفظ حالة التشغيل في السحابة، الحالة ما اتغيرتش. ' + String(e?.code || e?.message || ''));
    }
  };
  // Prep time is registry data too: saved to the same document on blur,
  // never claimed saved while it only sits in local state.
  const savePrep = async () => {
    if (!can(staffRole, 'manageOperating')) { toast('وقت التجهيز للمالك/المدير/الصيدلي بس، وما اتحفظش.'); return; }
    if (isOffline()) { toast('مفيش اتصال، فوقت التجهيز ما اتحفظش.'); return; }
    if (!pharmacyId) { toast('حسابك مش مربوط بصيدلية، فوقت التجهيز مش هيتزامن.'); return; }
    try {
      await setDoc(doc(db, 'commercePharmacies', pharmacyId),
        { prepMinutes: Math.min(240, Math.max(0, Math.round(prep) || 20)), updatedAt: Date.now() },
        { mergeFields: ['prepMinutes', 'updatedAt'] });
      toast('اتحفظ وقت التجهيز وباين للعميل.');
    } catch (e: any) {
      toast('تعذر حفظ وقت التجهيز في السحابة. ' + String(e?.code || e?.message || ''));
    }
  };
  // Delivery fee is real registry data (commercePharmacies.deliveryFee,
  // read by main Dawaya checkout unless a platform override is set).
  const saveDeliveryFee = async (fee: number) => {
    if (!can(staffRole, 'manageDeliveryFee')) { toast('رسوم التوصيل للمالك/المدير بس، وما اتحفظتش.'); return; }
    if (isOffline()) { toast('مفيش اتصال، فرسوم التوصيل ما اتحفظتش.'); return; }
    if (!pharmacyId) { toast('حسابك مش مربوط بصيدلية، فرسوم التوصيل مش هتتزامن.'); return; }
    const invalid = validateDeliveryFee(fee);
    if (invalid) { toast(invalid); return; }
    try {
      await setDoc(doc(db, 'commercePharmacies', pharmacyId),
        { deliveryFee: fee, updatedAt: Date.now() },
        { mergeFields: ['deliveryFee', 'updatedAt'] });
      setDeliveryFee(fee);
      toast('اتحفظت رسوم التوصيل وباينة للعميل، إلا لو الإدارة مفعّلة رسوم موحّدة لكل الصيدليات.');
    } catch (e: any) {
      toast('تعذر حفظ رسوم التوصيل في السحابة، وما اتغيرتش. ' + String(e?.code || e?.message || ''));
    }
  };
  // Logout: clear dp-* storage (in signOutEverywhere) AND every in-memory
  // trace of this account, so the next sign-in on this device starts clean.
  const handleSignOut = async () => {
    // Stop this device receiving this pharmacy's push alerts before the
    // session goes away (shared phone: next account must not hear them).
    await unregisterPharmacyPush(user).catch(() => {});
    // The offline summary belongs to this account only: wipe it on logout
    // so the next account on this device never sees it.
    await clearOfflineSnapshot();
    snapshotModeRef.current = false; setSnapshotMode(false); setSnapshotSavedAt(0);
    let result;
    try {
      result = await signOutEverywhere();
    } catch (e: any) {
      // Session deletion failed: stay signed in and say so plainly
      // instead of showing the login screen over a live session.
      toast('الخروج ما تمش، وجلستك لسه شغالة. جرّب تاني. ' + String(e?.code || e?.message || ''));
      return;
    }
    setItems([]); setOrders([]); setThreads([]); setOrderChats([]); setDiscounts([]); setJoins([]);
    setOpenState('closed'); setOpenStateKnown(false); openStateChangedAt.current = 0;
    setStaffRole(''); setDeliveryFee(null); setFromCache(false); setLastSyncAt(0);
    setPharmacyId(''); setPharmacyName('');
    setSyncError(''); setPrep(20); setTab('orders'); setShowNotifs(false);
    setAuthError(''); setStaffRole(''); setRole('guest');
    if (result.nativeFailed) setAuthError('خرجت من التطبيق، بس جلسة جوجل على الجهاز ما اتمسحتش. اقفل التطبيق وافتحه قبل ما حد تاني يدخل.');
    else if (result.localClearFailed) setAuthError('خرجت، بس بيانات الجهاز المحلية ما اتمسحتش كلها.');
  };
  handleSignOutRef.current = handleSignOut;

  if (splash) return (
    <main className="splash">
      <img src="./brand/dawaya-icon.svg" alt="لوجو دوايا الأصلي" />
      <h1>دوايا <span>صيدليات</span></h1>
      <p>تطبيق الصيدليات الشريكة في دوايا</p><div className="splash-progress"><i /></div>
    </main>
  );

  if (authLoading) return <main className="splash"><img src="./brand/dawaya-icon.svg" alt="لوجو دوايا الأصلي" /><h1>دوايا <span>صيدليات</span></h1><p>بنجهز دوايا صيدليات</p><div className="splash-progress"><i /></div></main>;
  if (role === 'guest') return <Login authError={authError} setAuthError={setAuthError} />;
  if (role === 'applicant') return <JoinFlow user={user} onBack={() => void handleSignOut()} toast={toast} notice={notice} />;

  const allTabs: { id: Tab; label: string; badge?: number; show: boolean }[] = [
    { id: 'orders', label: 'الطلبات', badge: orders.filter((o) => o.status === 'new' || o.status === 'seen').length, show: can(staffRole, 'viewOrders') },
    { id: 'messages', label: 'الرسائل والروشتات', badge: unread, show: can(staffRole, 'viewChat') },
    { id: 'inventory', label: 'المخزون', show: can(staffRole, 'viewInventory') },
    { id: 'discount', label: 'الخصم', show: can(staffRole, 'manageDiscounts') },
    { id: 'reports', label: 'تقارير', show: can(staffRole, 'viewReports') },
    // «فريق العمل» لصاحب الصيدلية بس — المدير والصيدلي والموظف
    // والمندوب وإدارة المنصة ما يشوفوش القسم أصلًا، والخادم بيتحقق
    // من الدور تاني قبل أي تعيين أو إيقاف أو إزالة.
    { id: 'team', label: 'فريق العمل', show: canManageTeam(staffRole) },
    { id: 'account', label: 'الحساب', show: true },
    { id: 'admin', label: 'الإدارة العليا', badge: joins.filter((j) => j.state === 'pending').length, show: role === 'owner' },
  ];
  const tabs = allTabs.filter((t) => t.show);
  const readOnly = snapshotMode && !online;
  const activeTab: Tab = tabs.some((t) => t.id === tab) ? tab : (tabs[0]?.id || 'account');

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <img src="./brand/dawaya-icon.svg" alt="لوجو دوايا الأصلي" />
          <div>
            <strong>دوايا <span className="word-pill">صيدليات</span></strong>
            <small>{[user?.displayName, STAFF_ROLE_LABELS[staffRole], pharmacyName].filter(Boolean).join(' · ') || 'حساب الصيدلية'}</small>
          </div>
        </div>
        <div className="top-actions">
          <button className="icon-btn" aria-label="التنبيهات" aria-expanded={showNotifs} onClick={() => setShowNotifs(!showNotifs)}>
            <UnslopIcon name="bell" size={19} />{(orders.filter((o) => o.status === 'new' || o.status === 'seen').length + unread + lowItems.length) > 0 &&
              <em>{orders.filter((o) => o.status === 'new' || o.status === 'seen').length + unread + lowItems.length}</em>}
          </button>
          {role === 'owner' && <button className="admin-pill" onClick={() => setTab(tab === 'admin' ? 'orders' : 'admin')}>{tab === 'admin' ? 'رجوع' : <><UnslopIcon name="lock" size={15} /> إدارة دوايا</>}</button>}
          <span className="avatar-m" aria-hidden="true">{(user?.displayName || 'د').trim().charAt(0).toUpperCase()}</span><button className="ghost" onClick={() => void handleSignOut()}>خروج</button>
        </div>
      </header>

      
      {role === 'pharmacy' && <button className="open-bar" disabled={(!openStateKnown && !!pharmacyId) || !can(staffRole, 'manageOperating') || !online} onClick={() => void updateOpenState(openState === 'open' ? 'closed' : 'open')}><span className={openStateKnown && openState !== 'closed' ? 'pulse-dot' : 'pulse-dot off'} />{!pharmacyId ? 'حسابك مش مربوط بصيدلية' : !openStateKnown ? 'بنحمّل حالة التشغيل…' : openState === 'open' ? 'مفتوحة — بيستقبل طلبات' : openState === 'busy' ? 'مشغولة — وقت تجهيز أطول' : 'مغلقة مؤقتًا'}</button>}
      {notice && <div className="toast" role="status">{notice}</div>}
      {(!online || fromCache) && role === 'pharmacy' && (
        <div className="auth-error" role="alert">
          {!online
            ? snapshotMode
              ? `مفيش اتصال دلوقتي — ده ملخص آخر مرة فتحت فيها أونلاين${snapshotSavedAt ? ` (${new Date(snapshotSavedAt).toLocaleString('ar-EG')})` : ''}، للعرض بس والإجراءات مقفولة لحد ما النت يرجع. الشات والروشتات مش محفوظة أوفلاين.`
              : 'مفيش اتصال دلوقتي — اللي ظاهر آخر بيانات وصلت، والإجراءات مقفولة لحد ما النت يرجع عشان مفيش حاجة تتحفظ وهميًا.'
            : 'البيانات الظاهرة ممكن تكون قديمة (لسه ما اتزامنتش مع السحابة) — استنى لحظة قبل أي قرار.'}
          {lastSyncAt > 0 && <> آخر مزامنة ناجحة: {new Date(lastSyncAt).toLocaleTimeString('ar-EG')}.</>}
        </div>
      )}
      {syncError && <div className="auth-error" role="alert">{syncError}</div>}

      {showNotifs && (
        <section className="notif-panel card">
          <div className="row between"><h2>التنبيهات</h2><button className="ghost" onClick={() => setShowNotifs(false)}>إغلاق</button></div>
          <ul>
            {orders.filter((o) => o.status === 'new' || o.status === 'seen').map((o) => <li key={o.id}>طلب جديد {o.id} من {o.customer} — مستني قرار الصيدلية.</li>)}
            {threads.filter((t) => t.unread).map((t) => <li key={t.id}>{t.unread} رسالة جديدة من {t.customer} ({t.orderId}).</li>)}
            {lowItems.map((i) => <li key={i.id}>صنف قرب يخلص: {i.name} — فاضل {i.qty}.</li>)}
            {!orders.some((o) => o.status === 'new' || o.status === 'seen') && !unread && !lowItems.length && <li>مفيش تنبيهات جديدة.</li>}
          </ul>
        </section>
      )}

      <nav className="tabs" aria-label="أقسام التطبيق">
        {tabs.map((t) => (
          <button key={t.id} className={activeTab === t.id ? 'active' : ''} aria-current={activeTab === t.id ? 'page' : undefined} onClick={() => setTab(t.id)}>
            {t.label}{!!t.badge && <em>{t.badge}</em>}
          </button>
        ))}
      </nav>

      <main className="content">
        {activeTab === 'orders' && <Orders orders={orders} items={items} pharmacyId={pharmacyId} staffRole={staffRole} readOnly={readOnly} openState={openState} openStateKnown={openStateKnown} setOpenState={(v: OperatingStatus) => void updateOpenState(v)} prep={prep} toast={toast} goMessages={() => setTab('messages')} />}
        {activeTab === 'messages' && <Messages threads={allThreads} pharmacyId={pharmacyId} staffRole={staffRole} toast={toast} />}
        {activeTab === 'inventory' && <Inventory items={items} pharmacyId={pharmacyId} staffRole={staffRole} toast={toast} pricesUploaded={pricesUploaded} readOnly={readOnly} />}
        {activeTab === 'discount' && <Discounts discounts={discounts} pharmacyId={pharmacyId} pharmacyName={pharmacyName} staffRole={staffRole} toast={toast} />}
        {activeTab === 'reports' && <Reports orders={orders} items={items} />}
        {activeTab === 'team' && canManageTeam(staffRole) && (
          <Team
            key={`${user?.uid || ''}:${pharmacyId}:${staffRole}`}
            staffRole={staffRole} pharmacyId={pharmacyId} currentUid={user?.uid || ''}
            online={online} readOnly={readOnly} toast={toast}
          />
        )}
        {activeTab === 'account' && (
          <Account
            uid={user?.uid || ''} pushUser={user}
            staffRole={staffRole} prep={prep} setPrep={setPrep} savePrep={() => void savePrep()}
            deliveryFee={deliveryFee} saveDeliveryFee={(fee: number) => void saveDeliveryFee(fee)}
            toast={toast} pharmacyId={pharmacyId}
          />
        )}
        {activeTab === 'admin' && role === 'owner' && <Admin joins={joins} />}
      </main>

      <nav className="bottom-nav" aria-label="تنقل سفلي">
        {tabs.slice(0, 7).map((t) => (
          <button key={t.id} className={activeTab === t.id ? 'active' : ''} aria-current={activeTab === t.id ? 'page' : undefined} onClick={() => setTab(t.id)}>
            <span className="nav-icon"><UnslopIcon name={{orders:'clipboard',messages:'chat',inventory:'package',discount:'tag',reports:'chart',team:'users',account:'user',admin:'shield'}[t.id]} size={20} /></span>
            <span>{{orders:'الطلبات',messages:'الرسائل',inventory:'المخزون',discount:'الخصم',reports:'تقارير',team:'الفريق',account:'الحساب',admin:'الإدارة'}[t.id]}</span>{!!t.badge && <em>{t.badge}</em>}
          </button>
        ))}
      </nav>
    </div>
  );
}

function Login({ authError, setAuthError }: { authError: string; setAuthError: (s: string) => void }) {
  const [busy, setBusy] = useState(false);
  const google = async () => {
    setBusy(true); setAuthError('');
    try {
      if (Capacitor.isNativePlatform()) {
        // Native account-chooser bottom sheet inside the app, no browser.
        // If a stale native session exists while web session is gone (old
        // builds lost web persistence), clear it first — signing in again
        // on top of it errored out.
        try {
          const cur = await FirebaseAuthentication.getCurrentUser();
          if (cur?.user) await FirebaseAuthentication.signOut();
        } catch { /* no native session */ }
        try {
          const result = await FirebaseAuthentication.signInWithGoogle();
          const idToken = result.credential?.idToken;
          if (!idToken) throw Object.assign(new Error('native-no-id-token'),{code:'native/no-id-token'});
          await signInWithCredential(auth, WebGoogleAuthProvider.credential(idToken));
        } catch (nativeErr: any) {
          setAuthError(authErrMsg(nativeErr));
        }
      } else {
        await signInWithPopup(auth, googleProvider);
      }
    }
    catch (e: any) {
      // Blocked popup -> full-page redirect fallback (flagged so only the
      // return load consumes the result). A popup the user closed or
      // cancelled themselves is respected, not overridden by a redirect.
      if (shouldFallbackToRedirect(e)) {
        markGoogleRedirectPending();
        try { await signInWithRedirect(auth, googleProvider); return; }
        catch (e2: any) { consumeGoogleRedirectPending(); setAuthError(authErrMsg(e2)); }
      } else setAuthError(authErrMsg(e));
    } finally { setBusy(false); }
  };
  return (
    <main className="login hero-bg">
      <div className="glow-orb a" /><div className="glow-orb b" />
      <section className="login-wrap">
        <div className="login-copy stagger">
          <div className="login-brand"><img src="./brand/dawaya-icon.svg" alt="لوجو دوايا الأصلي" /><div><strong>دوايا <span className="word-pill">صيدليات</span></strong><small>لوحة تحكم الصيدليات الشريكة في دوايا</small></div></div>
          <p className="glass-pill"><UnslopIcon name="shield" size={15} /> الدخول للصيدليات المعتمدة من إدارة دوايا بس</p>
          <h1>صيدليتك على دوايا،<br /><span>من أول طلب لحد باب العميل</span></h1>
          <p className="login-sub">سجل دخول بنفس حساب Google اللي مسجل بيه في تطبيق دوايا، وهتلاقي طلبات عملائك والروشتات والشات والمخزون والتقارير في مكان واحد.</p>
          {authError && <div className="auth-error" role="alert">{authError}</div>}
          <button className="google-btn" disabled={busy} onClick={google}>
            <span className="g">G</span> {busy ? 'بنفتح Google…' : 'تسجيل الدخول بـ Google'} <span aria-hidden="true">←</span>
          </button>
          <p className="login-note">نفس حسابك في دوايا — من غير كلمة سر جديدة، ومن غير تسجيل من أول وجديد.</p>
          {!Capacitor.isNativePlatform() && (
            <div className="login-download">
              <a href="/apk" download>حمّل تطبيق دوايا صيدليات للأندرويد <span aria-hidden="true">↓</span></a>
              <small>نسخة موقّعة رسميًا، بتتحدّث لوحدها مع كل إصدار جديد.</small>
            </div>
          )}
          <div className="login-features">
            <div><UnslopIcon name="bell" size={20} /><b>تنبيهات جوه التطبيق</b></div>
            <div><UnslopIcon name="chat" size={20} /><b>شات وروشتات وبدائل</b></div>
            <div><UnslopIcon name="shield" size={20} /><b>موافقة الإدارة بس</b></div>
          </div>
        </div>
        <div className="phone-preview float-a" aria-hidden="true">
          <div className="phone-head"><img src="./brand/dawaya-icon.svg" alt="" /><div><b>داشبورد صيدليتك</b><small><i className="pulse-dot" /> بيستقبل طلبات دلوقتي</small></div><span className="verified-pill">G موثق</span></div>
          <div className="phone-tiles"><div><strong>0</strong><span>طلبات النهاردة</span><small>لسه مفيش طلبات شغالة</small></div><div><strong>٠ ج.م</strong><span>إيراد اليوم</span></div><div><strong>—</strong><span>متوسط الطلب</span></div></div>
          <div className="phone-order"><div className="row between"><b>طلب جديد — مستني قرارك</b><span className="pill warn">دلوقتي</span></div>
          <p>معاه روشتة · الدفع بالوسيلة اللي صيدليتك مفعّلاها</p><div className="phone-progress"><i /></div>
          <div className="row"><span className="primary grow" style={{textAlign:'center',opacity:.65}}>اقبل وابدأ التجهيز</span><span className="danger-btn" style={{opacity:.65}}>ارفض</span></div></div>
          <p className="phone-chat">العميل بيكلمك في محادثة الروشتة، والبديل والتسعير بيوصلوه على طول.</p>
          <small className="phone-caption">معاينة توضيحية لشكل الداشبورد بعد تسجيل الدخول — للعرض فقط</small>
          <span className="float-chip chip-a"><UnslopIcon name="bell" size={15} /> تنبيه عند وصول طلب جديد</span>
          <span className="float-chip chip-b"><UnslopIcon name="check" size={15} /> تسعير الروشتة وإرساله للعميل</span>
        </div>
      </section>
      <footer className="login-footer" style={{display:'flex',gap:'16px',justifyContent:'center',flexWrap:'wrap',padding:'16px'}}>
        <a href="https://dawaya.online/privacy" target="_blank" rel="noreferrer">سياسة الخصوصية</a>
        <a href="https://dawaya.online/terms" target="_blank" rel="noreferrer">الشروط والأحكام</a>
        <a href="https://dawaya.online/contact" target="_blank" rel="noreferrer">الدعم والتواصل</a>
      </footer>
    </main>
  );
}
// Join application: a real pharmacyApplications document (the collection
// main Dawaya's admin reviews). Success is shown only after Firestore
// confirms the write; a failure keeps the form and says so.
async function licenceImageDataUrl(file: File): Promise<string> {
  // Rules accept a data:image jpeg/png/webp up to 450000 chars. Compress
  // client-side; if it still does not fit, fail honestly before submit.
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('bad-image'));
      i.src = url;
    });
    const scale = Math.min(1, 1200 / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const q of [0.82, 0.65, 0.5]) {
      const out = canvas.toDataURL('image/jpeg', q);
      if (out.length <= 440000) return out;
    }
    throw new Error('licence-image-too-large');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function JoinFlow({ onBack, toast, notice, user }: { onBack: () => void; toast: (m: string) => void; notice: string; user?: User | null }) {
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);
  const [form, setForm] = useState({ pharmacy: '', owner: '', phone: '', licence: '', area: '' });
  const [licenceFile, setLicenceFile] = useState<File | null>(null);

  // If this account already has a pending application, show that instead
  // of inviting a duplicate.
  useEffect(() => {
    let alive = true;
    if (!user) { setChecking(false); return; }
    getDocs(query(collection(db, 'pharmacyApplications'), where('applicantUid', '==', user.uid), limit(5)))
      .then((snap) => {
        if (!alive) return;
        const pending = snap.docs.some((d) =>
          ['pending_review', 'under_verification', 'draft'].includes(String(d.data()?.status || '')));
        if (pending) setSent(true);
      })
      .catch(() => { /* form stays available; submit re-checks */ })
      .finally(() => { if (alive) setChecking(false); });
    return () => { alive = false; };
  }, [user]);

  const submit = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    if (busy) return;
    if (!user) { toast('لازم تسجل دخول الأول عشان طلب الانضمام يتربط بحسابك.'); return; }
    const invalid = validateJoinForm(form);
    if (invalid) { toast(invalid); return; }
    setBusy(true);
    try {
      const existing = await getDocs(query(
        collection(db, 'pharmacyApplications'), where('applicantUid', '==', user.uid), limit(5)));
      if (existing.docs.some((d) =>
        ['pending_review', 'under_verification', 'draft'].includes(String(d.data()?.status || '')))) {
        setSent(true);
        toast('عندك طلب انضمام قيد المراجعة أصلًا، مش محتاج تقدم تاني.');
        return;
      }
      const licenseDocumentUrl = licenceFile ? await licenceImageDataUrl(licenceFile) : '';
      const nowIso = new Date().toISOString();
      const rand = [...crypto.getRandomValues(new Uint8Array(4))]
        .map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 6);
      const id = `pharm_app_${Date.now().toString(36)}_${rand}`;
      await setDoc(doc(db, 'pharmacyApplications', id), buildJoinApplication({
        id, uid: user.uid, email: (user.email || '').trim().toLowerCase(),
        form, licenseDocumentUrl, nowIso,
      }));
      setSent(true);
      toast('اتقدم طلب الانضمام ووصل لإدارة دوايا، وهو قيد المراجعة.');
    } catch (err: any) {
      toast(err?.message === 'licence-image-too-large'
        ? 'صورة الرخصة كبيرة حتى بعد الضغط — جرّب صورة أصغر، والطلب ما اتبعتش.'
        : 'تعذر إرسال طلب الانضمام، والطلب ما اتبعتش. ' + String(err?.code || err?.message || ''));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login">
      <section className="login-card wide">
        <img className="login-logo small" src="./brand/dawaya-icon.svg" alt="لوجو دوايا الأصلي" />
        <h1>طلب انضمام صيدلية</h1>
        {user && <p className="muted">مسجل بـ {user.email} — حسابك لسه من غير دور صيدلية، قدم الطلب وصاحب المنصة يوافق.</p>}
        {notice && <div className="toast">{notice}</div>}
        {checking ? (
          <p className="muted">بنراجع لو عندك طلب انضمام سابق…</p>
        ) : !sent ? (
          <form onSubmit={(e) => void submit(e)}>
            {([
              ['pharmacy', 'اسم الصيدلية', 'text', 'organization'],
              ['owner', 'اسم صاحب الصيدلية', 'text', 'name'],
              ['phone', 'رقم التواصل', 'tel', 'tel'],
              ['licence', 'رقم الرخصة', 'text', 'off'],
              ['area', 'المنطقة / العنوان', 'text', 'street-address'],
            ] as const).map(([k, label, type, autoComplete]) => (
              <label key={k} htmlFor={`join-${k}`}>{label}
                <input id={`join-${k}`} name={k} type={type} autoComplete={autoComplete}
                  inputMode={type === 'tel' ? 'tel' : undefined} dir={type === 'tel' ? 'ltr' : undefined}
                  required value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
              </label>
            ))}
            <label htmlFor="join-licence-image">صورة الرخصة (اختياري)
              <input id="join-licence-image" type="file" accept="image/*"
                onChange={(e) => setLicenceFile(e.target.files?.[0] || null)} /></label>
            <button className="primary" type="submit" disabled={busy}>
              {busy ? 'بيتبعت الطلب…' : 'تقديم طلب الانضمام'}</button>
          </form>
        ) : (
          <div className="pending">
            <h2>طلبك قيد المراجعة</h2>
            <p>صاحب المنصة هيتحقق من الرخصة ويوافق أو يرفض بسبب. لحد الموافقة مش هيظهر لك داشبورد ولا طلبات.</p>
          </div>
        )}
        <button className="ghost" onClick={onBack}>رجوع لتسجيل الدخول</button>
      </section>
    </main>
  );
}

/* Public catalogue for alternative search: fetched once, cached in
 * memory, results capped. Inventory candidates always come first. */
let catalogueCache: { at: number; promise: Promise<CatalogueEntry[]> } | null = null;
const CATALOGUE_TTL_MS = 15 * 60 * 1000;
function loadCatalogue(): Promise<CatalogueEntry[]> {
  // Short TTL: a session-long cache could offer a withdrawn/renamed
  // medicine as an alternative hours later.
  if (!catalogueCache || Date.now() - catalogueCache.at > CATALOGUE_TTL_MS) {
    const promise = fetch('https://dawaya.online/data/dawaya_medicines_search_index.json')
      .then((r) => (r.ok ? r.json() : []))
      .then((raw) => parseCatalogue(raw))
      .catch(() => { catalogueCache = null; return [] as CatalogueEntry[]; });
    catalogueCache = { at: Date.now(), promise };
  }
  return catalogueCache.promise;
}

function AlternativeSearch({ line, items, selected, onSelect }: {
  line: OrderLine; items: Item[];
  selected?: LineChoice;
  onSelect: (c: AlternativeCandidate) => void;
}) {
  const [query, setQuery] = useState('');
  const [catalogue, setCatalogue] = useState<CatalogueEntry[] | null>(null);
  const [catalogueError, setCatalogueError] = useState(false);
  // The original medicine's ingredient: from the line, else from inventory.
  const ingredient = line.ingredient || items.find((i) => i.id === line.itemId)?.ingredient || '';

  useEffect(() => {
    let alive = true;
    loadCatalogue().then((entries) => {
      if (!alive) return;
      if (entries.length) setCatalogue(entries); else setCatalogueError(true);
    });
    return () => { alive = false; };
  }, []);

  const fromInventory = rankInventoryAlternatives(items, query, ingredient, line.itemId, 6);
  const fromCatalogue = catalogue
    ? searchCatalogue(catalogue, query, ingredient, new Set([line.itemId, ...fromInventory.map((c) => c.id)]), 6)
    : [];
  const results = [...fromInventory, ...fromCatalogue];

  const renderCandidate = (c: AlternativeCandidate) => (
    <button key={`${c.source}-${c.id}`} type="button"
      className={`alt-result${selected?.alternativeId === c.id ? ' active' : ''}`}
      onClick={() => onSelect(c)}>
      <span className="alt-result-main">
        <b>{c.name}</b>
        <small>{c.ingredient || 'المادة الفعالة مش مكتوبة'}{c.source === 'inventory'
          ? ` · من مخزونك — المتاح ${c.stock}` : ' · من كتالوج دوايا'}</small>
      </span>
      {c.sameIngredient && <span className="pill">نفس المادة الفعالة</span>}
      <strong>{c.price ? egp(c.price) : 'السعر عند التأكيد'}</strong>
    </button>
  );

  return (
    <div className="alt-search">
      <input value={query} onChange={(e) => setQuery(e.target.value)}
        placeholder="دوّر على البديل بالاسم أو المادة الفعالة…" aria-label={`بحث بديل لـ${line.name}`} />
      {selected?.alternativeId && (
        <p className="pill">البديل المختار: {selected.alternativeName}
          {selected.alternativePrice ? ` — ${egp(selected.alternativePrice)}` : ''} · مش هيتخصم من المخزون غير بعد موافقة العميل</p>
      )}
      <div className="alt-results">
        {results.map(renderCandidate)}
        {!results.length && (
          <p className="muted">{catalogue === null && !catalogueError
            ? 'بندوّر في مخزونك وكتالوج دوايا…'
            : 'مفيش نتائج مطابقة — جرّب اسم تاني أو اختار «غير متوفر».'}</p>
        )}
        {catalogueError && <p className="muted">تعذر تحميل كتالوج دوايا، البحث شغال على مخزونك بس.</p>}
      </div>
    </div>
  );
}

const REASON_SHEET_COPY: Record<ReasonKind, { title: string; confirm: string; note: string }> = {
  reject: {
    title: 'رفض الطلب بسبب',
    confirm: 'تأكيد الرفض',
    note: 'السبب هيوصل للعميل. الرفض قبل القبول، فالمخزون مش هيتغير.',
  },
  cancel: {
    title: 'إلغاء الطلب بسبب',
    confirm: 'تأكيد الإلغاء',
    note: 'الطلب مستني موافقة العميل على البديل. الإلغاء هيقفل الطلب وأي كمية مخصومة هترجع للمخزون.',
  },
  return: {
    title: 'مرتجع / العميل لم يستلم',
    confirm: 'تأكيد المرتجع',
    note: 'الكمية المخصومة هترجع للمخزون مرة واحدة بس، وحالة الطلب هتبقى «مرتجع».',
  },
};

function ReasonSheet({ kind, order, busy, onClose, onConfirm }: {
  kind: ReasonKind; order: Order; busy: boolean;
  onClose: () => void; onConfirm: (reason: string) => void;
}) {
  const [preset, setPreset] = useState('');
  const [custom, setCustom] = useState('');
  const reason = resolveReason(preset, custom);
  const copy = REASON_SHEET_COPY[kind];
  const sheetRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    sheetRef.current?.querySelector<HTMLElement>('button:not([disabled])')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
      if (e.key === 'Tab' && sheetRef.current) {
        const focusable = Array.from(
          sheetRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), textarea:not([disabled]), input:not([disabled])'),
        );
        if (!focusable.length) return;
        const firstEl = focusable[0];
        const lastEl = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus(); }
        else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus(); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      previouslyFocused?.focus?.();
    };
  }, [busy, onClose]);
  return (
    <div className="sheet-backdrop" role="presentation" onClick={() => !busy && onClose()}>
      <section ref={sheetRef} className="sheet" role="dialog" aria-modal="true" aria-labelledby="reason-sheet-title"
        onClick={(e) => e.stopPropagation()}>
        <div className="row between"><h3 id="reason-sheet-title">{copy.title}</h3>
          <button className="ghost" disabled={busy} onClick={onClose}>إغلاق</button></div>
        <p className="muted">طلب {order.id} · {order.customer}. {copy.note}</p>
        <div className="reason-presets">
          {REASON_PRESETS[kind].map((r) => (
            <button key={r} type="button" disabled={busy}
              className={preset === r && !custom.trim() ? 'active' : ''}
              onClick={() => setPreset(r)}>{r}</button>
          ))}
        </div>
        <label>أو اكتب السبب بنفسك
          <textarea rows={2} value={custom} disabled={busy}
            onChange={(e) => setCustom(e.target.value)} placeholder="السبب اللي هيشوفه العميل…" />
        </label>
        {!reason && <p className="muted">السبب مطلوب — اختار سبب جاهز أو اكتبه.</p>}
        <div className="row wrap">
          <button className="danger-btn grow" disabled={busy || !reason}
            onClick={() => onConfirm(reason)}>{busy ? 'بيتنفذ…' : copy.confirm}</button>
          <button disabled={busy} onClick={onClose}>رجوع</button>
        </div>
      </section>
    </div>
  );
}

function Orders({ orders, items, openState, openStateKnown, setOpenState, prep, toast, goMessages, pharmacyId, staffRole, readOnly }: {
  orders: Order[]; items: Item[]; pharmacyId?: string; staffRole: string; readOnly?: boolean;
  openState: string; openStateKnown: boolean; setOpenState: (s: 'open'|'busy'|'closed') => void; prep: number; toast: (m: string) => void; goMessages: () => void;
}) {
  const total = (o: Order) => o.total ?? o.lines.reduce((a, l) => a + l.price * l.qty, 0);
  const [busyOrderId, setBusyOrderId] = useState('');
  // Per-order, per-line decisions: available / unavailable / alternative.
  const [choices, setChoices] = useState<Record<string, Record<number, LineChoice>>>({});
  const [customPrices, setCustomPrices] = useState<Record<string, Record<string, string>>>({});
  const [customAvail, setCustomAvail] = useState<Record<string, Record<string, 'available' | 'unavailable'>>>({});
  const [reasonSheet, setReasonSheet] = useState<{ kind: ReasonKind; order: Order } | null>(null);
  /*
   * Payment-proof screenshots under review, by order id. Component
   * state only: never localStorage, never the offline snapshot.
   * Fetched lazily by explicit owner/manager tap (the card has no
   * expand state, so the reveal button is the expand), only for a
   * transfer order in transfer_reported, and cleared on decision,
   * logout / pharmacy / role switch (effect below + unmount on tab
   * switch) and when the order leaves transfer_reported.
   */
  const [proofs, setProofs] = useState<Record<string, PaymentProof>>({});
  const [proofLoading, setProofLoading] = useState<Record<string, boolean>>({});
  const [proofError, setProofError] = useState<Record<string, string>>({});
  const [proofDecision, setProofDecision] = useState<
    Record<string, { kind: PaymentProofDecision; reason: string } | undefined>>({});
  const [proofZoom, setProofZoom] = useState<{ orderId: string; imageDataUrl: string } | null>(null);

  const clearProof = (orderId: string) => {
    setProofs((prev) => { const next = { ...prev }; delete next[orderId]; return next; });
    setProofError((prev) => { const next = { ...prev }; delete next[orderId]; return next; });
    setProofDecision((prev) => ({ ...prev, [orderId]: undefined }));
    setProofZoom((prev) => (prev?.orderId === orderId ? null : prev));
  };
  // Identity/tenant/role changed (incl. logout clearing both): no
  // screenshot from the previous pharmacy or a downgraded role survives.
  useEffect(() => {
    setProofs({}); setProofLoading({}); setProofError({});
    setProofDecision({}); setProofZoom(null);
  }, [pharmacyId, staffRole]);
  // An order that left transfer_reported (confirmed / rejected /
  // needs-clearer / closed / gone) drops its screenshot from memory.
  useEffect(() => {
    setProofs((prev) => {
      const ids = Object.keys(prev);
      if (!ids.length) return prev;
      const next: Record<string, PaymentProof> = {};
      for (const id of ids) {
        const o = orders.find((x) => x.id === id);
        if (o && isPaymentProofReviewable(orderPaymentOf(o))) next[id] = prev[id];
      }
      return Object.keys(next).length === ids.length ? prev : next;
    });
    setProofZoom((prev) => {
      if (!prev) return prev;
      const o = orders.find((x) => x.id === prev.orderId);
      return o && isPaymentProofReviewable(orderPaymentOf(o)) ? prev : null;
    });
  }, [orders]);

  const loadProof = async (o: Order) => {
    // Owner/manager of the assigned pharmacy only — pharmacist,
    // employee and platform admin never fetch or render the image;
    // they see the payment status text only. Rules enforce the same.
    if (!can(staffRole, 'confirmPaymentReceipt')) return;
    if (!isPaymentProofReviewable(orderPaymentOf(o))) return;
    if (isOffline() || readOnly) {
      setProofError((prev) => ({ ...prev, [o.id]: 'مفيش اتصال دلوقتي، فصورة الإثبات ما اتحمّلتش. جرّب لما النت يرجع.' }));
      return;
    }
    setProofLoading((prev) => ({ ...prev, [o.id]: true }));
    setProofError((prev) => { const next = { ...prev }; delete next[o.id]; return next; });
    try {
      const snap = await getDoc(doc(db, 'commerceOrderPaymentProofs', o.id));
      const proof = snap.exists()
        ? normalizePaymentProof({ orderId: snap.id, ...snap.data() }, o.id)
        : null;
      if (!proof || proof.status !== 'submitted'
        || (pharmacyId && proof.pharmacyId !== pharmacyId)) {
        setProofError((prev) => ({
          ...prev,
          [o.id]: 'صورة إثبات التحويل مش متاحة للمراجعة دلوقتي — ممكن تكون اتراجعت أو العميل لسه بيرفعها. حدّث الصفحة وجرّب تاني.',
        }));
        return;
      }
      setProofs((prev) => ({ ...prev, [o.id]: proof }));
    } catch {
      setProofError((prev) => ({
        ...prev,
        [o.id]: 'تعذر تحميل صورة إثبات التحويل، ومفيش حاجة اتغيرت. جرّب تاني.',
      }));
    } finally {
      setProofLoading((prev) => ({ ...prev, [o.id]: false }));
    }
  };

  const choiceFor = (o: Order, idx: number): LineChoice =>
    choices[o.id]?.[idx] || {
      availability: o.lines[idx].availability === 'unavailable' ? 'unavailable' : 'available',
    };
  const setChoice = (o: Order, idx: number, choice: LineChoice) =>
    setChoices((prev) => ({ ...prev, [o.id]: { ...prev[o.id], [idx]: choice } }));
  const orderChoices = (o: Order): Record<number, LineChoice> =>
    Object.fromEntries(o.lines.map((_, i) => [i, choiceFor(o, i)]));

  // Cloud-first: the UI flips only after the server/Firestore confirms,
  // and a failure is shown honestly. Busy state blocks double taps.
  const run = async (o: Order, fn: () => Promise<{ message: string }>): Promise<boolean> => {
    if (busyOrderId) return false;
    setBusyOrderId(o.id);
    try {
      const result = await fn();
      toast(result.message);
      return true;
    } catch (e: any) {
      toast(String(e?.message || 'العملية ما كملتش، مفيش حاجة اتغيرت.'));
      return false;
    } finally {
      setBusyOrderId('');
    }
  };

  const accept = async (o: Order) => {
    if (o.verified === 'pending') return toast('لازم تتحقق من الروشتة والبطاقة وتوافق قبل قبول الطلب.');
    const picked = orderChoices(o);
    const error = validateLineChoices(o.lines, picked);
    if (error) return toast(error);
    const { decisions } = buildDecisionPayload(o.lines, picked);
    const customDecisions = (o.customLines || []).map((line) => {
      const availability = customAvail[o.id]?.[line.customId] || 'available';
      return availability === 'unavailable'
        ? { customId: line.customId, availability: 'unavailable' as const }
        : { customId: line.customId, availability: 'available' as const, unitPrice: Number(customPrices[o.id]?.[line.customId]) };
    });
    const unpriced = customDecisions.findIndex(
      (d) => d.availability === 'available' && !(Number(d.unitPrice) > 0));
    if (unpriced >= 0)
      return toast(`حط سعر البند الخاص «${o.customLines?.[unpriced]?.name || ''}» أو اعتذر عنه الأول.`);
    await run(o, () => runOrderAction(o.id, 'accepted', pharmacyId || '', { decisions, customDecisions, staffRole }));
  };

  const progress = (o: Order, status: 'preparing' | 'delivery' | 'arrived' | 'delivered') => {
    // Transfer orders dispatch only after receipt confirmation from
    // the proof screenshot; cash is unaffected. The button is also
    // disabled with the reason shown, and orderActions + the server
    // re-check — this guard covers a stale tap.
    if (status === 'delivery' && isTransferDispatchBlocked(orderPaymentOf(o))) {
      return toast('الطلب ده دفع تحويل، ومش هيطلع للتوصيل قبل تأكيد استلام المبلغ من صورة الإثبات (المالك/المدير).');
    }
    return run(o, () => runOrderAction(o.id, status, pharmacyId || '', { staffRole }));
  };

  const confirmProof = async (o: Order) => {
    if (!window.confirm(
      `راجعت صورة الإثبات واتأكدت من وصول تحويل ${egp(o.total ?? total(o))} لحساب الصيدلية؟ التأكيد هيظهر للعميل والطلب يقدر يطلع للتوصيل.`)) return;
    const ok = await run(o, () => confirmPaymentReceipt(o.id, pharmacyId || '', staffRole));
    if (ok) clearProof(o.id);
  };

  const submitProofDecision = async (o: Order) => {
    const d = proofDecision[o.id];
    if (!d || !d.reason.trim()) return;
    const ok = await run(o, () => decidePaymentProof(o.id, pharmacyId || '', staffRole, d.kind, d.reason));
    if (ok) clearProof(o.id);
  };
  // The «المندوب وصل» button is a new visual element: staging flag only
  // until before/after screenshots are approved for production.
  const arrivedButtonEnabled =
    (import.meta as any).env?.VITE_DELIVERY_ARRIVED_BUTTON === '1';

  const confirmReason = async (reason: string) => {
    if (!reasonSheet) return;
    const { kind, order } = reasonSheet;
    const action = kind === 'reject' ? 'rejected' : kind;
    const ok = await run(order, () => runOrderAction(order.id, action, pharmacyId || '', { reason, staffRole }));
    if (ok) setReasonSheet(null);
  };

  return (
    <section>
      <div className="row between wrap">
        <h2>الطلبات {!openStateKnown && !!pharmacyId && <span className="pill warn">بنحمّل حالة التشغيل…</span>}
          {openStateKnown && openState === 'closed' && <span className="pill danger">الاستقبال مقفول — الصيدلية مخفية/مقفولة عند العميل</span>}
          {openStateKnown && openState === 'busy' && <span className="pill warn">مشغول — وقت تجهيز أطول باين للعميل</span>}</h2>

      </div>
      <div className="kpis">
        <div><i className="kpi-icon"><UnslopIcon name="bell" size={20} /></i><strong>{orders.filter((o) => o.status === 'new' || o.status === 'seen').length}</strong><span>طلبات جديدة مستنية</span><small>{orders.some((o) => o.status === 'new' || o.status === 'seen') ? 'مستنية قرار الصيدلية' : 'مفيش حاجة مستنية'}</small></div>
        <div><i className="kpi-icon"><UnslopIcon name="clipboard" size={20} /></i><strong>{orders.length}</strong><span>طلبات ظاهرة</span><small>{orders.length ? 'النشط وآخر فترة' : 'لسه مفيش طلبات'}</small></div>
        <div><i className="kpi-icon"><UnslopIcon name="chart" size={20} /></i><strong>{egp(orders.filter((o) => o.status === 'delivered').reduce((a, o) => a + total(o), 0))}</strong><span>إيراد المتسلم الظاهر</span><small>{orders.filter((o) => o.status === 'delivered').length} طلب اتسلم</small></div>
        <div><i className="kpi-icon"><UnslopIcon name="calc" size={20} /></i><strong>{orders.some((o) => o.status === 'delivered') ? egp(Math.round(orders.filter((o) => o.status === 'delivered').reduce((a, o) => a + total(o), 0) / Math.max(1, orders.filter((o) => o.status === 'delivered').length))) : '—'}</strong><span>متوسط قيمة الطلب</span><small>من التسليمات الظاهرة</small></div>
      </div>
      <section className="card operating-card">
        <h3>حالة التشغيل دلوقتي</h3><p className="muted">دي اللي العميل شايفها قبل ما يطلب، فتوقعاته تبقى صح من الأول.</p>
        <div className="op-options">
          {([['open','مفتوحة','بيستقبل طلبات عادي'],['busy','مشغولة','وقت تجهيز أطول باين للعميل'],['closed','مغلقة مؤقتًا','مخفية/مقفولة عند العميل']] as const).map(([v,l,d]) => (
            <button key={v} disabled={readOnly || (!openStateKnown && !!pharmacyId) || !can(staffRole, 'manageOperating')} className={openStateKnown && openState === v ? 'active' : ''} onClick={() => setOpenState(v)}><UnslopIcon name={v === 'open' ? 'check' : v === 'busy' ? 'activity' : 'lock'} size={18} /><b>{l}</b><small>{d}</small></button>
          ))}
        </div>
        <p className="muted">وقت التجهيز المعلن: {prep} دقيقة</p>
      </section>
      {orders.length===0 && <div className="card empty-state"><h3>لسه مفيش طلبات</h3><p className="muted">أول طلب يوصل صيدليتك هيظهر هنا، وهيوصلك تنبيه على الموبايل حتى لو التطبيق مقفول (بعد تفعيل الإشعارات: نسخة Android، أو على الآيفون بعد إضافة التطبيق للشاشة الرئيسية وتفعيلها من الحساب والإعدادات).</p></div>}
      <div className="grid">
        {orders.map((o) => {
          const busy = busyOrderId === o.id;
          const picked = orderChoices(o);
          const partial = isPartialDecision(picked);
          const pay = orderPaymentOf(o);
          const dispatchBlocked = isTransferDispatchBlocked(pay);
          return (
          <article className="card order" key={o.id}>
            <div className="row between"><strong>{o.id} · {o.customer}</strong>
              <span className={`pill${o.status === 'awaiting_customer' ? ' warn' : o.status === 'returned' || o.status === 'partial_return' ? ' danger' : ''}`}>{o.delivery?.label && (o.status === 'delivery' || o.status === 'delivered' || o.status === 'partial_return') ? o.delivery.label : statusLabel[o.status]}</span></div>
            <p className="muted">{o.createdAt}
              {(o.status === 'new' || o.status === 'seen') && <> · <b>مستني قرار الصيدلية</b></>}</p>
            <ul className="order-lines">
              {o.lines.map((l, idx) => {
                const choice = choiceFor(o, idx);
                return (
                <li key={`${l.itemId}-${idx}`}>
                  <div className="row between wrap">
                    <span>{l.name} × {l.qty} {unitLabelAr(l.unit)}</span>
                    <span>{egp(l.price * l.qty)}</span>
                  </div>
                  {l.availability === 'unavailable' && o.status !== 'new' && o.status !== 'seen' &&
                    <span className="pill danger">غير متوفر</span>}
                  {l.alternative && (
                    <p className="pill warn">بديل مقترح: {l.alternative.name || l.alternative.medId}
                      {l.alternative.price ? ` بسعر ${egp(l.alternative.price)}` : ''} بدل {l.name}
                      {o.status === 'awaiting_customer' ? ' — مستني موافقة العميل، ولسه ما اتخصمش من المخزون' : ''}</p>
                  )}
                  {canDecideLines(o.status) && can(staffRole, 'decideOrders') && (
                    <>
                      <div className="line-decisions" role="group" aria-label={`حالة ${l.name}`}>
                        {([['available', 'متوفر'], ['unavailable', 'غير متوفر'], ['alternative', 'اقتراح بديل']] as const).map(([v, label]) => (
                          <button key={v} type="button" disabled={busy || readOnly}
                            className={choice.availability === v ? 'active' : ''}
                            onClick={() => setChoice(o, idx, v === 'alternative'
                              ? { ...choice, availability: 'alternative' }
                              : { availability: v })}>{label}</button>
                        ))}
                      </div>
                      {choice.availability === 'alternative' && (
                        <AlternativeSearch line={l} items={items} selected={choice}
                          onSelect={(c) => setChoice(o, idx, {
                            availability: 'alternative', alternativeId: c.id,
                            alternativeName: c.name, alternativePrice: c.price || undefined,
                          })} />
                      )}
                    </>
                  )}
                </li>
                );
              })}
            </ul>
            {(o.customLines || []).length > 0 && (
              <ul className="order-lines">
                {(o.customLines || []).map((line) => {
                  const avail = customAvail[o.id]?.[line.customId]
                    || (line.availability === 'unavailable' ? 'unavailable' : 'available');
                  const editable = canDecideLines(o.status) && can(staffRole, 'decideOrders')
                    && line.pricingStatus === 'pending_pharmacy';
                  return (
                    <li key={line.customId}>
                      <div className="row between wrap">
                        <span>{line.name} × {line.qty} — طلب خاص{line.note ? ` (${line.note})` : ''}</span>
                        <span>{line.pricingStatus === 'priced' && line.unitPrice != null
                          ? egp(line.unitPrice * line.qty)
                          : line.pricingStatus === 'rejected' ? 'اعتذرت عنه' : 'لسه من غير سعر'}</span>
                      </div>
                      {editable && (
                        <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
                          <label>سعر الوحدة (ج.م)
                            <input type="number" min="0" step="0.5" inputMode="decimal"
                              disabled={busy || readOnly || avail === 'unavailable'}
                              value={customPrices[o.id]?.[line.customId] || ''}
                              onChange={(e) => setCustomPrices((prev) => ({
                                ...prev, [o.id]: { ...(prev[o.id] || {}), [line.customId]: e.target.value },
                              }))}
                              placeholder="حط السعر" style={{ marginInlineStart: 6, width: 110 }} />
                          </label>
                          <button type="button" disabled={busy || readOnly}
                            className={avail === 'unavailable' ? 'danger-btn' : ''}
                            onClick={() => setCustomAvail((prev) => ({
                              ...prev,
                              [o.id]: { ...(prev[o.id] || {}), [line.customId]: avail === 'unavailable' ? 'available' : 'unavailable' },
                            }))}>
                            {avail === 'unavailable' ? 'رجّع البند' : 'اعتذر عن البند ده'}
                          </button>
                          <span className="muted">العميل هيوافق على الإجمالي النهائي قبل الدفع، والبند ده ما بيخصمش مخزون كتالوج.</span>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            <p><strong>الإجمالي: {egp(o.total ?? total(o))}</strong>{o.discount && <> · كود {o.discount}</>}{o.rating && <> · تقييم العميل {o.rating} / 5</>}</p>
            {(() => {
              const accepted = ['ready', 'partial_ready', 'picked_up', 'delivered'].includes(o.remoteStatus || '');
              const canReviewProof = can(staffRole, 'confirmPaymentReceipt');
              const reviewable = isPaymentProofReviewable(pay);
              const proof = reviewable && canReviewProof ? proofs[o.id] : undefined;
              const decision = proofDecision[o.id];
              return (
                <div className="payment-box">
                  <p className={`pill${pay.status === 'transfer_reported' ? ' warn' : pay.status === 'proof_rejected' || pay.status === 'proof_needs_clearer' ? ' danger' : ''}`}>
                    الدفع: {PAYMENT_METHOD_LABELS[pay.method]} — {PAYMENT_STATUS_LABELS[pay.status]}
                    {pay.referenceLast ? ` (مرجع ينتهي بـ ${pay.referenceLast})` : ''}
                    {pay.amountConfirmed != null ? ` — ${egp(pay.amountConfirmed)}` : ''}
                  </p>
                  {isTransferMethod(pay.method) && pay.status === 'awaiting_transfer' && (
                    <p className="muted">مستنيين العميل يحوّل ويرفع صورة إثبات التحويل مع «حوّلت». الطلب مش هيطلع للتوصيل قبل مراجعة الصورة وتأكيد الاستلام.</p>
                  )}
                  {(pay.status === 'proof_rejected' || pay.status === 'proof_needs_clearer') && (
                    <p className="muted">
                      {pay.proofDecisionReason ? `السبب اللي وصل للعميل: ${pay.proofDecisionReason} — ` : ''}
                      مستنيين العميل يرفع صورة جديدة، والطلب مش هيطلع للتوصيل قبل تأكيد الاستلام.
                    </p>
                  )}
                  {pay.status === 'receipt_confirmed' && isTransferMethod(pay.method) && (
                    <p className="muted">اتأكد استلام التحويل{pay.confirmedAt ? ` ${stampAr(pay.confirmedAt)}` : ''}، والطلب يقدر يطلع للتوصيل.</p>
                  )}
                  {reviewable && !canReviewProof && (
                    <p className="muted">صورة إثبات التحويل وصلت، ومراجعتها وتأكيد الاستلام للمالك/المدير بس.</p>
                  )}
                  {reviewable && canReviewProof && !proof && (
                    <>
                      <button type="button" className="primary" disabled={busy || readOnly || proofLoading[o.id]}
                        onClick={() => void loadProof(o)}>
                        {proofLoading[o.id] ? 'بنحمّل الصورة…' : 'عرض صورة إثبات التحويل ومراجعتها'}
                      </button>
                      {proofError[o.id] && <p className="pill danger">{proofError[o.id]}</p>}
                    </>
                  )}
                  {proof && (
                    <div className="payment-proof">
                      <button type="button" className="payment-proof-thumb" disabled={busy}
                        aria-label="تكبير صورة إثبات التحويل"
                        onClick={() => setProofZoom({ orderId: o.id, imageDataUrl: proof.imageDataUrl })}>
                        <img src={proof.imageDataUrl} alt="صورة إثبات تحويل العميل" />
                      </button>
                      <p className="muted">
                        المبلغ المطلوب: <b>{egp(proof.amountDue)}</b> · {PAYMENT_METHOD_LABELS[proof.method]}
                        {proof.submittedAt ? ` · اترفعت ${stampAr(proof.submittedAt)}` : ''}
                        {proof.referenceLast ? ` · مرجع ينتهي بـ ${proof.referenceLast}` : ''}
                        <br />دوس على الصورة للتكبير. راجع المبلغ والحساب قبل التأكيد — الصورة خاصة وبتتمسح بعد التسوية بـ٢٤ ساعة.
                      </p>
                      <div className="payment-proof-actions">
                        <button type="button" className="primary" disabled={busy || readOnly}
                          onClick={() => void confirmProof(o)}>
                          {busy ? 'بيتسجل…' : 'تأكيد استلام التحويل'}
                        </button>
                        <button type="button" className="danger-btn" disabled={busy || readOnly}
                          aria-expanded={decision?.kind === 'reject'}
                          onClick={() => setProofDecision((prev) => ({
                            ...prev, [o.id]: { kind: 'reject', reason: prev[o.id]?.reason || '' },
                          }))}>
                          رفض الإثبات
                        </button>
                        <button type="button" disabled={busy || readOnly}
                          aria-expanded={decision?.kind === 'needs_clearer'}
                          onClick={() => setProofDecision((prev) => ({
                            ...prev, [o.id]: { kind: 'needs_clearer', reason: prev[o.id]?.reason || '' },
                          }))}>
                          طلب صورة أوضح
                        </button>
                      </div>
                      {decision && (
                        <div className="payment-proof-decision">
                          <label>
                            {decision.kind === 'reject'
                              ? 'سبب رفض الإثبات (هيوصل للعميل)'
                              : 'إيه اللي مش واضح في الصورة؟ (هيوصل للعميل)'}
                            <textarea rows={2} maxLength={PAYMENT_PROOF_REASON_MAX}
                              value={decision.reason} disabled={busy || readOnly}
                              onChange={(e) => setProofDecision((prev) => ({
                                ...prev, [o.id]: { kind: decision.kind, reason: e.target.value },
                              }))}
                              placeholder={decision.kind === 'reject'
                                ? 'مثال: المبلغ اللي في الصورة أقل من إجمالي الطلب…'
                                : 'مثال: رقم المرجع مش باين، صوّر الشاشة كلها…'} />
                          </label>
                          {!decision.reason.trim() && <p className="muted">السبب مطلوب قبل الإرسال، عشان العميل يعرف يرفع إيه.</p>}
                          <div className="row wrap">
                            <button type="button" className={decision.kind === 'reject' ? 'danger-btn grow' : 'primary grow'}
                              disabled={busy || readOnly || !decision.reason.trim()}
                              onClick={() => void submitProofDecision(o)}>
                              {busy ? 'بيتبعت…' : decision.kind === 'reject' ? 'تأكيد رفض الإثبات' : 'إرسال طلب صورة أوضح'}
                            </button>
                            <button type="button" disabled={busy}
                              onClick={() => setProofDecision((prev) => ({ ...prev, [o.id]: undefined }))}>
                              رجوع
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  {pay.method === 'cash' && accepted && pay.status !== 'receipt_confirmed' && canReviewProof && (
                    <button
                      type="button" disabled={busy || readOnly}
                      onClick={() => {
                        if (!window.confirm(`تأكيد استلام ${egp(o.total ?? total(o))} كاش من العميل؟`)) return;
                        void run(o, () => confirmPaymentReceipt(o.id, pharmacyId || '', staffRole));
                      }}
                    >
                      {busy ? 'بيتسجل…' : 'تأكيد استلام الكاش'}
                    </button>
                  )}
                </div>
              );
            })()}
            {o.rx && <p className="pill warn">روشتة + بطاقة: {o.verified === 'approved' ? 'اتحقق والاسم مطابق' : o.verified === 'rejected' ? 'اترفض التحقق' : 'مستني تحقق صاحب الصيدلية من تطابق الاسم'}</p>}
            {o.status === 'awaiting_customer' &&
              <p className="pill warn">مستني موافقة العميل على الإجمالي النهائي{(o.customLines || []).length ? ' شامل البنود الخاصة اللي سعّرتها' : ' على البديل'} — مفيش دفع ولا خصم بديل غير بعد موافقته على موقع دوايا.</p>}
            {(o.status === 'rejected' || o.status === 'cancelled') && o.rejectionReason &&
              <p className="pill danger">سبب الرفض/الإلغاء: {o.rejectionReason}</p>}
            {(o.status === 'returned' || o.status === 'partial_return') &&
              <p className="pill danger">{o.delivery?.label || statusLabel[o.status]}{o.returnReason ? ` — السبب: ${o.returnReason}` : ''}
                {!!o.delivery?.returnedItems.length && <> · المرتجع: {o.delivery.returnedItems.map((r) => `${r.name} × ${r.qty}`).join('، ')}</>}
                {o.delivery?.refund?.due ? <> · استرداد مستحق للعميل: {egp(o.delivery.refund.amount)}</> : null}
                {o.delivery?.cashDue != null ? <> · كاش مطلوب تحصيله: {egp(o.delivery.cashDue)}</> : null}</p>}
            <div className="row wrap">
              {canDecideLines(o.status) && can(staffRole, 'decideOrders') && <>
                <button className="primary" disabled={busy || readOnly} onClick={() => accept(o)}>
                  {busy ? 'بيتنفذ…' : partial ? 'إرسال القرار للعميل' : 'قبول وخصم من المخزون'}</button>
                <button className="danger-btn" disabled={busy || readOnly}
                  onClick={() => setReasonSheet({ kind: 'reject', order: o })}>رفض بسبب</button>
              </>}
              {o.status === 'awaiting_customer' && can(staffRole, 'decideOrders') &&
                <button className="danger-btn" disabled={busy || readOnly}
                  onClick={() => setReasonSheet({ kind: 'cancel', order: o })}>إلغاء الطلب بسبب</button>}
              {o.status === 'accepted' && can(staffRole, 'progressOrders') && <button className="primary" disabled={busy || readOnly} onClick={() => progress(o, 'preparing')}>ابدأ التجهيز</button>}
              {o.status === 'preparing' && can(staffRole, 'progressOrders') && <button className="primary" disabled={busy || readOnly || dispatchBlocked}
                title={dispatchBlocked ? 'مش هيطلع للتوصيل قبل تأكيد استلام التحويل من صورة الإثبات' : undefined}
                onClick={() => progress(o, 'delivery')}>طلع للتوصيل</button>}
              {o.status === 'preparing' && dispatchBlocked &&
                <span className="pill warn">مش هيطلع للتوصيل قبل تأكيد استلام التحويل من صورة الإثبات (المالك/المدير)</span>}
              {arrivedButtonEnabled && o.status === 'delivery' && o.delivery?.stage === 'picked_up' && can(staffRole, 'progressOrders') && <button className="primary" disabled={busy || readOnly} onClick={() => progress(o, 'arrived')}>المندوب وصل</button>}
              {o.status === 'delivery' && can(staffRole, 'progressOrders') && <button className="primary" disabled={busy || readOnly} onClick={() => progress(o, 'delivered')}>اتسلم</button>}
              {canReturn(o.status) && can(staffRole, 'decideOrders') &&
                <button className="danger-btn" disabled={busy || readOnly}
                  onClick={() => setReasonSheet({ kind: 'return', order: o })}>مرتجع / العميل لم يستلم</button>}
              <button onClick={goMessages}>الشات والروشتة</button>
              {o.status === 'delivered' && <button disabled title="إعادة الطلب من حساب العميل">إعادة طلب — من حساب العميل</button>}
            </div>
            <ol className="timeline"><li>وصل الطلب</li><li>قبول/رفض/بديل</li><li>تجهيز</li><li>{o.delivery?.stage === 'arrived' || o.delivery?.stage === 'delivered' ? 'المندوب وصل' : 'خرج مع المندوب'}</li><li>{o.delivery?.partial ? 'تسليم جزئي' : 'تم التسليم'}</li></ol>
          </article>
          );
        })}
      </div>
      {reasonSheet && (
        <ReasonSheet kind={reasonSheet.kind} order={reasonSheet.order}
          busy={busyOrderId === reasonSheet.order.id}
          onClose={() => setReasonSheet(null)}
          onConfirm={(reason) => void confirmReason(reason)} />
      )}
      {proofZoom && (
        <div className="sheet-backdrop" role="presentation" onClick={() => setProofZoom(null)}>
          <section className="sheet payment-proof-zoom" role="dialog" aria-modal="true"
            aria-label="صورة إثبات التحويل مكبرة" onClick={(e) => e.stopPropagation()}>
            <div className="row between"><h3>صورة إثبات التحويل</h3>
              <button className="ghost" onClick={() => setProofZoom(null)}>إغلاق</button></div>
            <img src={proofZoom.imageDataUrl} alt="صورة إثبات تحويل العميل مكبرة" />
            <p className="muted">الصورة دي خاصة بالطلب ده، وبتتمسح بعد التسوية بـ٢٤ ساعة.</p>
          </section>
        </div>
      )}
    </section>
  );
}

const RX_STATUS_LABEL: Record<string, string> = {
  waiting_pharmacist: 'بانتظار التسعيرة',
  quoted: 'اتسعّرت — بانتظار موافقة العميل',
  approved: 'العميل وافق على التسعيرة',
};

function Messages({ threads, pharmacyId, staffRole, toast }: {
  threads: Thread[]; pharmacyId?: string; staffRole: string; toast: (m: string) => void;
}) {
  const [active, setActive] = useState('');
  const [text, setText] = useState('');
  const [filter, setFilter] = useState('all');
  const [sending, setSending] = useState(false);
  const [quoting, setQuoting] = useState(false);
  // Quote draft is bound to one thread id: switching conversations can
  // never carry a total typed for one patient into another's thread.
  const [quoteDraft, setQuoteDraft] = useState({ threadId: '', total: '', note: '' });
  const [quoteError, setQuoteError] = useState('');
  const canSend = can(staffRole, 'sendChat');
  const canQuote = can(staffRole, 'quoteRx');
  const thread = threads.find((t) => t.id === active) || threads[0];
  const shown = threads.filter((t) => filter === 'all' || (filter === 'unread' && t.unread) || (filter === 'rx' && t.rx));

  // Real Firestore reply: transaction appends one message to the
  // thread's own document — commerceRxThreads/{id} for Rx, or
  // commerceOrderChats/{orderId} for order chat (never the order
  // document; append-only, pharmacy binding and anti-spam interval
  // checked against the cloud copy in the planners). Employee is
  // view-only: canSend gates the UI and planOrderChatReply re-checks
  // the role before any write. Success is claimed only after the
  // transaction commits; the listener brings the confirmed message back.
  const send = async (value = text) => {
    if (sending || quoting || !thread) return;
    if (!canSend) { toast('إرسال الرسائل للمالك/المدير/الصيدلي بس.'); return; }
    if (isOffline()) { toast('مفيش اتصال، فالرسالة ما اتبعتتش.'); return; }
    const invalid = validateChatText(value);
    if (invalid) { toast(invalid); return; }
    setSending(true);
    try {
      const now = Date.now();
      const messageId = `m-${now}-${[...crypto.getRandomValues(new Uint8Array(3))]
        .map((b) => b.toString(36).padStart(2, '0')).join('')}`;
      await runTransaction(db, async (tx) => {
        if (thread.kind === 'order') {
          const ref = doc(db, ORDER_CHAT_COLLECTION, thread.orderId);
          const snap = await tx.get(ref);
          const plan = planOrderChatReply({
            chatDoc: snap.exists() ? { id: snap.id, ...snap.data() } : null,
            orderId: thread.orderId,
            patientUid: thread.patientUid || '',
            expectedPharmacyId: pharmacyId || '',
            staffRole,
            text: value,
            now,
            messageId,
          });
          if (plan.kind === 'create') {
            const { kind: _kind, ...createDoc } = plan;
            tx.set(ref, createDoc);
          } else {
            const { kind: _kind, ...updateDoc } = plan;
            tx.update(ref, updateDoc);
          }
          return;
        }
        const ref = doc(db, 'commerceRxThreads', thread.id);
        const snap = await tx.get(ref);
        const plan = planRxReply({
          thread: snap.exists() ? { id: snap.id, ...snap.data() } : null,
          expectedPharmacyId: pharmacyId || '',
          text: value,
          now,
          messageId,
        });
        tx.update(ref, plan);
      });
      setText('');
      toast('اتبعتت الرسالة للعميل.');
    } catch (e: any) {
      const code = String(e?.message || e?.code || '');
      toast(code === 'rx-too-fast' || code === 'order-chat-too-fast'
        ? 'استنى ثواني بين كل رسالة، ده حد ضد السبام — والرسالة ما اتبعتتش.'
        : code === 'rx-other-pharmacy' || code === 'order-chat-other-pharmacy'
          ? 'المحادثة دي مش بتاعة صيدليتك، والرسالة ما اتبعتتش.'
          : code === 'order-chat-view-only'
            ? 'إرسال الرسائل للمالك/المدير/الصيدلي بس، ودورك مشاهدة فقط.'
            : code === 'rx-thread-full' || code === 'order-chat-full'
            ? 'المحادثة وصلت حد الرسائل، والرسالة ما اتبعتتش.'
            : 'تعذر إرسال الرسالة، وما اتبعتتش. ' + String(e?.code || e?.message || ''));
    } finally {
      setSending(false);
    }
  };

  // Rx quote without an order: one transaction appends the quote
  // message AND sets the official quotedTotalEgp + status 'quoted'
  // (main Dawaya firestore.rules schema), so the patient sees the
  // total in the thread and can approve it there. It creates no
  // order and takes no payment. Success is claimed only after the
  // transaction commits; a permission denial keeps the draft and
  // says plainly that nothing was sent (fail closed).
  const sendQuote = async () => {
    if (quoting || sending || !thread) return;
    if (!canQuote) { toast('تسعير الروشتة للمالك/المدير/الصيدلي بس، ودورك مشاهدة فقط.'); return; }
    if (isOffline()) { setQuoteError('مفيش اتصال، فالتسعيرة ما اتبعتتش.'); return; }
    const draft = quoteDraft.threadId === thread.id ? quoteDraft : { threadId: thread.id, total: '', note: '' };
    const invalid = validateRxQuote(draft.total, draft.note);
    if (invalid) { setQuoteError(invalid); return; }
    const total = parseRxQuoteTotal(draft.total);
    if (total === null) { setQuoteError('اكتب إجمالي التسعيرة بالجنيه أرقام بس.'); return; }
    if (!window.confirm(`إرسال تسعيرة الروشتة للعميل بإجمالي ${egp(total)}؟ دي تسعيرة بس، مش طلب ولا دفع، والعميل يقدر يوافق عليها من المحادثة.`)) return;
    setQuoteError('');
    setQuoting(true);
    try {
      const now = Date.now();
      const messageId = `m-${now}-${[...crypto.getRandomValues(new Uint8Array(3))]
        .map((b) => b.toString(36).padStart(2, '0')).join('')}`;
      await runTransaction(db, async (tx) => {
        const ref = doc(db, 'commerceRxThreads', thread.id);
        const snap = await tx.get(ref);
        const plan = planRxQuote({
          thread: snap.exists() ? { id: snap.id, ...snap.data() } : null,
          expectedPharmacyId: pharmacyId || '',
          totalEgp: total,
          note: draft.note,
          now,
          messageId,
        });
        tx.update(ref, plan);
      });
      setQuoteDraft({ threadId: '', total: '', note: '' });
      toast(`اتبعتت التسعيرة (${egp(total)}) للعميل، ومستنية موافقته في المحادثة.`);
    } catch (e: any) {
      const code = String(e?.message || e?.code || '');
      const msg = code === 'rx-already-approved'
        ? 'العميل وافق على التسعيرة خلاص، فمش هينفع تتغير من هنا — والتسعيرة الجديدة ما اتبعتتش.'
        : code === 'rx-not-quotable'
          ? 'حالة المحادثة دي ما تسمحش بالتسعير دلوقتي، ومفيش تسعيرة اتبعتت.'
          : code === 'rx-other-pharmacy'
            ? 'المحادثة دي مش بتاعة صيدليتك، والتسعيرة ما اتبعتتش.'
            : code === 'rx-too-fast'
              ? 'استنى ثواني بين كل رسالة، ده حد ضد السبام — والتسعيرة ما اتبعتتش.'
              : code === 'rx-invalid-quote'
                ? 'إجمالي التسعيرة أو الملاحظة مش صالحين، ومفيش تسعيرة اتبعتت.'
                : code.includes('permission-denied')
                  ? 'قواعد الأمان رفضت التسعيرة (صلاحيتك أو حالة المحادثة لا تسمح)، ومفيش تسعيرة اتبعتت.'
                  : 'تعذر إرسال التسعيرة، وما اتبعتتش. ' + String(e?.code || e?.message || '');
      setQuoteError(msg);
      toast(msg);
    } finally {
      setQuoting(false);
    }
  };

  // Read stamp is real too: pharmacistReadAt on the thread document,
  // so unread survives reload and is shared across the pharmacy's
  // devices instead of being a local visual trick.
  const openThread = async (t: Thread) => {
    setActive(t.id);
    setQuoteError('');
    // Counter employees may view, but only owner/manager/pharmacist
    // viewing marks the thread read for the whole pharmacy.
    if (!can(staffRole, 'markChatRead')) return;
    if (t.kind !== 'rx' || !t.unread || isOffline()) return;
    try {
      await updateDoc(doc(db, 'commerceRxThreads', t.id), { pharmacistReadAt: Date.now() });
    } catch {
      toast('تعذر تسجيل قراءة المحادثة في السحابة.');
    }
  };

  return (
    <section>
      <h2>الرسائل والروشتات</h2>
      <p className="muted">كل محادثة خاصة بين العميل وصيدليته بس، ومحدش تاني يشوفها — ولا صيدلية تانية ولا الإدارة ولا المندوب. شات الطلب محفوظ في مستند لوحده بعيد عن مستند الطلب اللي المندوب بيقراه للتوصيل. محتوى المحادثة وصورة الروشتة بيتحذفوا من السيرفر بعد 24 ساعة من آخر رسالة، وبيفضل سجل التسعيرة والأصناف بس.</p>
      {!canSend && <p className="pill warn">دورك الحالي يقدر يشوف المحادثات بس، والإرسال للمالك/المدير/الصيدلي.</p>}
      <div className="row wrap">
        {[['all', 'الكل'], ['unread', 'غير مقروء'], ['rx', 'روشتات']].map(([v, l]) =>
          <button key={v} className={filter === v ? 'primary' : ''} onClick={() => setFilter(v)}>{l}</button>)}
      </div>
      <div className="messages-layout">
        <aside className="card">{shown.length===0 && <p className="muted">لسه مفيش رسائل ولا روشتات.</p>}
          {shown.map((t) => (
            <button key={t.id} className={`thread ${thread?.id === t.id ? 'active' : ''}`}
              onClick={() => void openThread(t)}>
              <strong>{t.customer}</strong><small>{t.orderId} · {t.kind === 'order' ? 'شات طلب' : <>روشتة · {RX_STATUS_LABEL[t.status] || 'محادثة روشتة'}{t.quotedTotalEgp ? ` · ${egp(t.quotedTotalEgp)}` : ''}</>}</small>
              <span>{t.messages[t.messages.length - 1]?.text}</span>{!!t.unread && <em>{t.unread}</em>}
            </button>
          ))}
        </aside>
        {thread && (
          <article className="card chat">
            <h3>{thread.customer} — {thread.orderId}</h3>
            {thread.kind === 'order'
              ? <p className="pill">شات الطلب — خاص بين العميل وصيدليتك، والمندوب ما يشوفوش</p>
              : <p className="pill">{RX_STATUS_LABEL[thread.status] || 'محادثة روشتة'}
                {thread.quotedTotalEgp ? ` · التسعيرة المرسلة: ${egp(thread.quotedTotalEgp)}` : ''}</p>}
            {thread.kind === 'rx' && <div className="rx-box">
              {thread.rxImage
                ? <img className="rx-img" src={thread.rxImage} alt="صورة الروشتة اللي رفعها العميل" />
                : <div className="rx-img">صورة الروشتة مش مرفقة في المحادثة دي</div>}
              <div className="rx-img">صورة البطاقة مش مربوطة هنا بعد<br /><small>التحقق من تطابق الاسم مقفول لحد ما تتربط</small></div>
              <div className="row wrap">
                <button className="primary" disabled title="التحقق من الروشتة والبطاقة لسه مش مربوط">الاسم مطابق — اعتماد (غير متاح بعد)</button>
                <button className="danger-btn" disabled title="التحقق من الروشتة والبطاقة لسه مش مربوط">رفض بسبب (غير متاح بعد)</button>
              </div>
            </div>}
            <div className="bubbles">
              {thread.messages.map((m, i) => <p key={i} className={`bubble ${m.from}`}><b>{m.from === 'pharmacy' ? 'الصيدلية' : 'العميل'}:</b> {m.text} <small>{m.time}</small></p>)}
            </div>
            {thread.kind === 'order' ? null : canQuote && (thread.status === 'waiting_pharmacist' || thread.status === 'quoted') ? (
              <div className="card" aria-label="تسعيرة الروشتة">
                <strong>{thread.status === 'quoted' ? 'تحديث تسعيرة الروشتة' : 'تسعيرة الروشتة من غير طلب'}</strong>
                <p className="muted">اكتب الإجمالي والعميل هيشوفه في المحادثة ويوافق عليه من عنده. دي تسعيرة بس، مش طلب ولا دفع.</p>
                <div className="row wrap">
                  <input inputMode="decimal" aria-label="إجمالي التسعيرة بالجنيه"
                    disabled={quoting || sending} style={{ flex: '1 1 140px' }}
                    value={quoteDraft.threadId === thread.id ? quoteDraft.total : ''}
                    onChange={(e) => { setQuoteError(''); setQuoteDraft({ threadId: thread.id, total: e.target.value, note: quoteDraft.threadId === thread.id ? quoteDraft.note : '' }); }}
                    placeholder="إجمالي التسعيرة (ج.م) — زي 250" />
                  <input aria-label="ملاحظة التسعيرة (اختياري)" maxLength={500}
                    disabled={quoting || sending} style={{ flex: '2 1 200px' }}
                    value={quoteDraft.threadId === thread.id ? quoteDraft.note : ''}
                    onChange={(e) => { setQuoteError(''); setQuoteDraft({ threadId: thread.id, total: quoteDraft.threadId === thread.id ? quoteDraft.total : '', note: e.target.value }); }}
                    onKeyDown={(e) => { if (e.key === 'Enter') void sendQuote(); }}
                    placeholder="ملاحظة للعميل (اختياري) — زي: صنف بديل بنفس المادة" />
                  <button className="primary" disabled={quoting || sending} onClick={() => void sendQuote()}>
                    {quoting ? 'بيتبعت…' : thread.status === 'quoted' ? 'إرسال التسعيرة الجديدة' : 'إرسال التسعيرة للعميل'}</button>
                </div>
                {quoteError && <p className="pill danger" role="alert">{quoteError}</p>}
              </div>
            ) : thread.status === 'approved' ? (
              <p className="pill">العميل وافق على التسعيرة{thread.quotedTotalEgp ? ` (${egp(thread.quotedTotalEgp)})` : ''}، فمش هتتغير من هنا.</p>
            ) : !canQuote ? (
              <p className="pill warn">تسعير الروشتة للمالك/المدير/الصيدلي بس، ودورك مشاهدة فقط.</p>
            ) : (
              <p className="pill warn">حالة المحادثة دي ما تسمحش بالتسعير دلوقتي.</p>
            )}
            <div className="row wrap">
              {['طلبك بيتجهز دلوقتي.', 'البديل نفس المادة الفعالة، توافق؟', 'الدليفري طلع وفي الطريق.'].map((q) =>
                <button key={q} disabled={!canSend || sending || quoting} onClick={() => void send(q)}>{q}</button>)}
            </div>
            <div className="row">
              <input value={text} disabled={!canSend || sending || quoting} aria-label="ردك على العميل" maxLength={1000}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void send(); }}
                placeholder={canSend ? 'اكتب ردك… (حد ضد السبام: رسالة كل 3 ثواني)' : 'الإرسال مش متاح لدورك الحالي'} />
              <button className="primary" disabled={!canSend || sending || quoting} onClick={() => void send()}>
                {sending ? 'بيتبعت…' : 'إرسال'}</button>
            </div>
          </article>
        )}
      </div>
    </section>
  );
}

function Inventory({ items, pharmacyId, staffRole, toast, pricesUploaded, readOnly }: {
  items: Item[]; pharmacyId?: string; staffRole: string; toast: (m: string) => void;
  pricesUploaded: boolean; readOnly?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [sheet, setSheet] = useState('');
  const [preview, setPreview] = useState<Array<{ name: string; ingredient: string; price: number; qty: number; medId?: string }> | null>(null);
  const [applying, setApplying] = useState(false);
  const [busyItem, setBusyItem] = useState('');
  const canEditPrices = can(staffRole, 'editInventoryPrices') && !readOnly;
  const canEditClinical = can(staffRole, 'editInventoryClinical') && !readOnly;
  const shown = items.filter((i) => `${i.name} ${i.ingredient} ${i.barcode}`.includes(query.trim()));
  const alternativeFor = (item: Item) => items.find((i) => i.id !== item.id && i.ingredient === item.ingredient && i.qty > 0);

  const parseSheet = (raw: string) => {
    const { rows, error } = parseInventorySheet(raw);
    if (error) { setPreview(null); return toast(error); }
    const { matched, unmatched, duplicateMedIds } = matchSheetRows(rows, items);
    setPreview([
      ...matched.map((r) => ({ ...r })),
      ...unmatched.map((r) => ({ ...r })),
    ]);
    toast(`اتقرأ الشيت: ${matched.length} صنف مربوط بمخزونك هيتحدث، و${unmatched.length} صنف مش مربوط بمخزونك ومش هيتطبق`
      + (duplicateMedIds.length ? `، و${duplicateMedIds.length} صف مكرر اتجاهل` : '') + '.');
  };

  // Real Firestore apply: one transaction over the private inventory
  // document + the public unitRules price, merging each matched row
  // into its stored entry without wiping fields the sheet does not own
  // (shelfUnits, cost, expiry...). Unmatched rows are never invented
  // as orphan stock. Success only after the transaction commits.
  const applySheet = async () => {
    if (!preview || applying) return;
    if (!canEditPrices) { toast('تطبيق أسعار وكميات الشيت للمالك/المدير بس، ومفيش حاجة اتطبقت.'); return; }
    if (isOffline()) { toast('مفيش اتصال، فالشيت ما اتطبقش.'); return; }
    if (!pharmacyId) { toast('حسابك مش مربوط بصيدلية، فالشيت مش هيتطبق هنا.'); return; }
    const matched = preview.filter((r) => r.medId);
    if (!matched.length) { toast('مفيش صفوف مربوطة بمخزونك، فمفيش حاجة هتتطبق.'); return; }
    setApplying(true);
    try {
      const now = Date.now();
      await runTransaction(db, async (tx) => {
        const privateRef = doc(db, 'commercePharmacyPrivate', pharmacyId);
        const publicRef = doc(db, 'commercePharmacies', pharmacyId);
        // Sheet apply is owner/manager-only, so this transaction may
        // also read/write the cost document: legacy cost keys are
        // split out of the shared inventories in the same commit.
        const costRef = doc(db, COL_PHARMACY_COST_PRIVATE, pharmacyId);
        const [privateSnap, publicSnap, costSnap] = await Promise.all(
          [tx.get(privateRef), tx.get(publicRef), tx.get(costRef)]);
        const inventories: Record<string, any> = { ...(privateSnap.data()?.inventories || {}) };
        const unitRules: Record<string, any> = { ...(publicSnap.data()?.unitRules || {}) };
        for (const row of matched) {
          inventories[row.medId!] = mergeInventoryEntry(inventories[row.medId!], row as any, now);
          unitRules[row.medId!] = { ...(unitRules[row.medId!] || {}), boxPrice: row.price };
        }
        const split = splitInventoriesCost(inventories);
        const existingCosts = sanitizeCosts(costSnap.exists() ? costSnap.data()?.costs : null);
        const finalCosts: Record<string, any> = {};
        for (const medId of Object.keys(split.inventories)) {
          if (split.costs[medId]) finalCosts[medId] = split.costs[medId];
          else if (existingCosts[medId]) finalCosts[medId] = existingCosts[medId];
        }
        tx.set(privateRef, { pharmacyId, inventories: split.inventories, updatedAt: now }, { mergeFields: ['pharmacyId', 'inventories', 'updatedAt'] });
        tx.set(costRef, { pharmacyId, costs: finalCosts, updatedAt: now }, { mergeFields: ['pharmacyId', 'costs', 'updatedAt'] });
        if (publicSnap.exists()) {
          tx.set(publicRef, { unitRules, updatedAt: now }, { mergeFields: ['unitRules', 'updatedAt'] });
        }
      });
      setPreview(null);
      toast(`اتطبق الشيت على ${matched.length} صنف في السحابة بأسعار وكميات صيدليتك.`);
    } catch (e: any) {
      toast('تعذر تطبيق الشيت في السحابة، ومفيش حاجة اتغيرت. ' + String(e?.code || e?.message || ''));
    } finally {
      setApplying(false);
    }
  };

  // Clinical flags (Rx-only / low-stock threshold): real transaction
  // merging into the stored entry, pharmacist/manager/owner only.
  const updateClinical = async (item: Item, patch: { rxOnly?: boolean; minShelfBoxes?: number }) => {
    if (busyItem) return;
    if (!canEditClinical) { toast('تعديل شرط الروشتة وحد التنبيه للصيدلي/المدير/المالك بس.'); return; }
    if (isOffline()) { toast('مفيش اتصال، فالتعديل ما اتحفظش.'); return; }
    if (!pharmacyId) { toast('حسابك مش مربوط بصيدلية.'); return; }
    setBusyItem(item.id);
    try {
      const now = Date.now();
      await runTransaction(db, async (tx) => {
        const ref = doc(db, 'commercePharmacyPrivate', pharmacyId);
        const snap = await tx.get(ref);
        const inventories: Record<string, any> = { ...(snap.data()?.inventories || {}) };
        if (!inventories[item.id]) throw new Error('inventory-item-gone');
        inventories[item.id] = { ...inventories[item.id], ...patch, updatedAt: now };
        tx.set(ref, { pharmacyId, inventories, updatedAt: now }, { mergeFields: ['pharmacyId', 'inventories', 'updatedAt'] });
      });
      toast('اتحفظ التعديل في السحابة.');
    } catch (e: any) {
      toast(e?.message === 'inventory-item-gone'
        ? 'الصنف ده مش موجود في مخزون السحابة، فالتعديل ما اتحفظش.'
        : 'تعذر حفظ التعديل في السحابة. ' + String(e?.code || e?.message || ''));
    } finally {
      setBusyItem('');
    }
  };

  return (
    <section>
      <div className="row between wrap">
        <h2>المخزون {items.length} صنف</h2>
        <span className="pill">{pricesUploaded ? 'الصيدلية رفعت أسعارها' : 'لسه ما رفعتش أسعار'}</span>
      </div>
      <p className="muted">{pricesUploaded
        ? 'العميل يشوف الدواء بسعر صيدليتك، وغير الموجود يظهر «غير متوفر» ويتقترح بديله.'
        : 'لسه ما رفعتش أسعار: الدواء يظهر عادي والعميل يقدر يطلب، والسعر يتأكد من الصيدلية عند القبول.'}</p>

      <article className="card">
        <h3>جرد — شيت Excel / CSV</h3>
        <p className="muted">ارفع ملف أو الصق جدول بالأعمدة: الاسم، المادة الفعالة، السعر، الكمية. الصفوف اللي اسمها مطابق لصنف موجود في مخزونك بس هي اللي تتطبق؛ الصنف الجديد لازم يتربط بالكتالوج الأول ومش هيتخترع من الشيت.</p>
        {!canEditPrices && <p className="pill warn">تطبيق الشيت للمالك/المدير بس — دورك الحالي يقدر يشوف المخزون بس في الجزء ده.</p>}
        <input type="file" accept=".csv,.tsv,.txt" disabled={!canEditPrices} aria-label="رفع شيت الجرد Excel أو CSV" onChange={async (e) => {
          const file = e.target.files?.[0]; if (!file) return;
          const raw = await file.text(); setSheet(raw); parseSheet(raw);
        }} />
        <textarea rows={5} disabled={!canEditPrices} aria-label="لصق جدول الجرد: الاسم، المادة الفعالة، السعر، الكمية" placeholder="الاسم,المادة الفعالة,السعر,الكمية" value={sheet} onChange={(e) => setSheet(e.target.value)} />
        <div className="row wrap"><button className="primary" disabled={!canEditPrices} onClick={() => parseSheet(sheet)}>قراءة الشيت ومعاينة</button>
          {preview && <button className="primary" disabled={!canEditPrices || applying} onClick={() => void applySheet()}>
            {applying ? 'بيتطبق…' : 'تطبيق الأسعار والكميات'}</button>}</div>
        {preview && <table><thead><tr><th>الدواء</th><th>المادة</th><th>السعر</th><th>الكمية</th><th>الحالة</th></tr></thead>
          <tbody>{preview.map((r, i) => <tr key={`${r.medId || r.name}-${i}`}><td>{r.name}</td><td>{r.ingredient}</td><td>{egp(r.price)}</td><td>{r.qty}</td>
            <td>{r.medId ? 'تحديث' : 'مش مربوط — مش هيتطبق'}</td></tr>)}</tbody></table>}
      </article>

      <div className="row wrap">
        <input className="grow" type="search" aria-label="بحث في المخزون بالاسم أو المادة الفعالة أو الباركود" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="بحث بالاسم أو المادة الفعالة أو الباركود…" />
        <button disabled title="مسح الباركود بالكاميرا لسه مش مربوط">مسح باركود (غير متاح بعد)</button>
      </div>

      {shown.length===0 && <div className="card empty-state"><h3>المخزون فاضي</h3><p className="muted">أصناف صيدليتك المربوطة بالكتالوج هتظهر هنا بأسعارك وكمياتك لما تتربط من إدارة دوايا.</p></div>}
      <div className="grid">
        {shown.map((item) => {
          const alt = alternativeFor(item);
          const unavailable = pricesUploaded && item.qty <= 0;
          return (
            <article className="card" key={item.id}>
              <div className="row between"><strong>{item.name}</strong>
                <span className={`pill ${unavailable ? 'danger' : item.qty <= item.lowAt ? 'warn' : ''}`}>
                  {unavailable ? 'غير متوفر في الصيدلية دي' : pricesUploaded ? `متوفر ${item.qty}` : 'السعر يتأكد عند القبول'}
                </span></div>
              <p className="muted">{item.ingredient} · باركود {item.barcode || '—'}{item.rxOnly ? ' · لا يُصرف إلا بروشتة + بطاقة' : ''}</p>
              <p><strong>{pricesUploaded ? egp(item.price) : 'سعر الصيدلية عند القبول'}</strong></p>
              {unavailable && alt && <p className="pill">البديل بنفس المادة: {alt.name} — {egp(alt.price)} ومتوفر {alt.qty}</p>}
              <div className="row wrap">
                <button disabled title="إضافة لعربة العميل بتتم من تطبيق العميل">إضافة لعربة العميل — من تطبيق العميل</button>
                {unavailable && <button disabled title="إشعار العميل عند التوفر لسه مش مربوط">أعلمني عند التوفر (غير متاح بعد)</button>}
                <button disabled={!canEditClinical || busyItem === item.id}
                  onClick={() => void updateClinical(item, { rxOnly: !item.rxOnly })}>
                  {item.rxOnly ? 'إلغاء شرط الروشتة' : 'تعليم: بروشتة + بطاقة'}</button>
                <label>حد تنبيه النفاد <input type="number" min={0} max={100000} defaultValue={item.lowAt}
                  key={`${item.id}-${item.lowAt}`} disabled={!canEditClinical || busyItem === item.id} style={{ width: 64 }}
                  onBlur={(e) => {
                    const value = Math.max(0, Math.min(100000, Math.round(Number(e.target.value) || 0)));
                    if (value !== item.lowAt) void updateClinical(item, { minShelfBoxes: value });
                  }} /></label>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

// Discount codes are commercePromos documents scoped to this pharmacy —
// the same documents main Dawaya checkout reads. Only fields checkout
// actually enforces are offered (pct, per-customer use cap, active):
// min-order / expiry / per-customer targeting are not enforced there, so
// they are not presented here as if they worked.
function Discounts({ discounts, pharmacyId, pharmacyName, staffRole, toast }: {
  discounts: Discount[]; pharmacyId?: string; pharmacyName?: string; staffRole: string; toast: (m: string) => void;
}) {
  const canManage = can(staffRole, 'manageDiscounts');
  const [form, setForm] = useState({ code: '', pct: 10, maxUses: 1 });
  const [busy, setBusy] = useState('');
  const create = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    if (busy) return;
    if (!canManage) { toast('أكواد الخصم للمالك/المدير بس، ومفيش حاجة اتحفظت.'); return; }
    if (isOffline()) { toast('مفيش اتصال، فالكود ما اتعملش.'); return; }
    if (!pharmacyId) { toast('حسابك مش مربوط بصيدلية، فأكواد الخصم مش هتتحفظ هنا.'); return; }
    const invalid = validatePromo(form);
    if (invalid) { toast(invalid); return; }
    const code = normalizePromoCode(form.code);
    setBusy(code);
    try {
      // Create-if-absent in a transaction: an existing code (this
      // pharmacy's or anyone else's) is never silently overwritten and
      // its use counter is never reset.
      await runTransaction(db, async (tx) => {
        const ref = doc(db, 'commercePromos', code);
        const snap = await tx.get(ref);
        if (snap.exists()) throw new Error('promo-code-exists');
        tx.set(ref, buildPromoDoc({
          code, pharmacyId, ownerLabel: pharmacyName || '',
          pct: form.pct, maxUses: form.maxUses, now: Date.now(),
        }));
      });
      toast(`اتعمل كود ${code} خصم ${Math.round(form.pct)}% لعملاء صيدليتك.`);
      setForm({ ...form, code: '' });
    } catch (err: any) {
      toast(err?.message === 'promo-code-exists'
        ? `الكود ${code} موجود أصلًا — اختار كود تاني.`
        : 'تعذر إنشاء الكود، ومفيش حاجة اتحفظت. ' + String(err?.code || err?.message || ''));
    } finally {
      setBusy('');
    }
  };
  const toggle = async (d: Discount) => {
    if (busy) return;
    if (!canManage) { toast('أكواد الخصم للمالك/المدير بس، والحالة ما اتغيرتش.'); return; }
    if (isOffline()) { toast('مفيش اتصال، فحالة الكود ما اتغيرتش.'); return; }
    setBusy(d.code);
    try {
      await updateDoc(doc(db, 'commercePromos', d.code), { active: !d.active, updatedAt: Date.now() });
      toast(d.active ? `اتوقف كود ${d.code}.` : `اشتغل كود ${d.code}.`);
    } catch (err: any) {
      toast('تعذر تغيير حالة الكود، الحالة ما اتغيرتش. ' + String(err?.code || err?.message || ''));
    } finally {
      setBusy('');
    }
  };
  return (
    <section>
      <h2>أكواد الخصم</h2>
      <p className="muted">كل صيدلية تعمل أكوادها، والكود يشتغل على طلبات صيدليتك بس. نسبة الخصم لحد {PROMO_MAX_PCT}%.</p>
      {!pharmacyId && <div className="card empty-state"><h3>حسابك مش مربوط بصيدلية</h3><p className="muted">أكواد الخصم بتتحفظ على صيدليتك، فمحتاجة حساب مربوط بصيدلية الأول.</p></div>}
      <form className="card form-grid" onSubmit={(e) => void create(e)}>
        <label>الكود<input required value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="اكتب الكود" /></label>
        <label>نسبة الخصم %<input type="number" min={1} max={PROMO_MAX_PCT} value={form.pct} onChange={(e) => setForm({ ...form, pct: Number(e.target.value) })} /></label>
        <label>أقصى استخدام لكل عميل<input type="number" min={1} max={1000} value={form.maxUses} onChange={(e) => setForm({ ...form, maxUses: Number(e.target.value) })} /></label>
        <button className="primary" type="submit" disabled={!pharmacyId || !!busy || !canManage}>
          {busy ? 'بيتحفظ…' : 'إنشاء الكود'}</button>
      </form>
      {discounts.length===0 && <div className="card empty-state"><h3>لسه مفيش أكواد خصم</h3><p className="muted">اعمل أول كود من النموذج اللي فوق.</p></div>}
      <div className="grid">
        {discounts.map((d) => (
          <article className="card" key={d.code}>
            <div className="row between"><strong>{d.code}</strong><span className="pill">{d.active ? 'شغال' : 'موقوف'}</span></div>
            <p>خصم {d.pct}% · اتستخدم {d.used} مرة · حد {d.maxUses} مرة لكل عميل</p>
            <button disabled={busy === d.code || !canManage} onClick={() => void toggle(d)}>
              {busy === d.code ? 'بيتحفظ…' : d.active ? 'إيقاف' : 'تشغيل'}</button>
          </article>
        ))}
      </div>
      <article className="card">
        <h3>العملاء الدائمون</h3>{loyal.length===0 && <p className="muted">لسه مفيش عملاء دائمون. هيظهروا هنا بعد أول طلبات متسلمة من صيدليتك.</p>}
        <table><thead><tr><th>العميل</th><th>طلبات</th><th>إجمالي الشراء</th><th>آخر طلب</th><th></th></tr></thead>
          <tbody>{loyal.map((c) => <tr key={c.name}><td>{c.name}</td><td>{c.orders}</td><td>{egp(c.spend)}</td><td>{c.last}</td>
            <td><button disabled title="إرسال كود مخصص لسه مش مربوط">ابعت كود مخصص (غير متاح بعد)</button></td></tr>)}</tbody></table>
      </article>
    </section>
  );
}

function Reports({ orders, items }: { orders: Order[]; items: Item[] }) {
  const delivered = orders.filter((o) => o.status === 'delivered');
  const sales = delivered.reduce((a, o) => a + o.lines.reduce((x, l) => x + l.price * l.qty, 0), 0);
  const ratings = orders.filter((o) => o.rating).map((o) => o.rating!);
  const dayMs = 24 * 60 * 60 * 1000;
  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
  const last7 = Array.from({ length: 7 }, (_, i) => {
    const start = todayStart.getTime() - (6 - i) * dayMs;
    const label = new Date(start).toLocaleDateString('ar-EG', { weekday: 'long' });
    const value = delivered
      .filter((o) => o.createdAtMs >= start && o.createdAtMs < start + dayMs)
      .reduce((a, o) => a + o.lines.reduce((x, l) => x + l.price * l.qty, 0), 0);
    return { label, value };
  });
  const maxDay = Math.max(1, ...last7.map((d) => d.value));
  return (
    <section>
      <h2>تقارير الصيدلية</h2>
      <div className="kpis">
        <div><strong>{orders.length}</strong><span>طلبات</span></div>
        <div><strong>{egp(sales)}</strong><span>مبيعات متسلمة</span></div>
        <div><strong>{orders.filter((o) => o.status === 'rejected' || o.status === 'rerouted').length}</strong><span>مرفوض/متحول</span></div>
        <div><strong>{ratings.length ? (ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(1) : '—'}</strong><span>تقييم العملاء</span></div>
      </div>
      <article className="card">
        <h3>مبيعات آخر 7 أيام</h3>
        <div className="bars">{last7.map((d) => <div key={d.label}><i style={{ height: `${Math.round((d.value / maxDay) * 100)}%` }} /><span>{d.label}</span><small>{egp(d.value)}</small></div>)}</div>
        <p className="muted">من الطلبات المتسلمة الظاهرة في التطبيق (النشط وآخر فترة)، بتاريخ إنشاء الطلب.</p>
      </article>
      <article className="card">
        <h3>تقرير نهاية اليوم</h3>
        <ul>
          <li>طلبات جديدة: {orders.filter((o) => o.status === 'new' || o.status === 'seen').length}</li>
          <li>قيد التنفيذ: {orders.filter((o) => ['accepted', 'preparing', 'delivery'].includes(o.status)).length}</li>
          <li>أصناف قربت تخلص: {items.filter((i) => i.qty > 0 && i.qty <= i.lowAt).map((i) => i.name).join('، ') || 'مفيش'}</li>
          <li>أصناف خلصانة: {items.filter((i) => i.qty <= 0).map((i) => i.name).join('، ') || 'مفيش'}</li>
        </ul>
      </article>
    </section>
  );
}

// ---- «فريق العمل» (pharmacy owner only, approved shape 2026-12-27) ----
// The owner adds a person by their Dawaya code, confirms the name and
// current role the server returns, then picks the role from the unified
// SmartChoiceSelect dropdown. Every write goes to the trusted server
// (pharmacyTeam.ts) — no direct Firestore role writes, no local cache
// of team names/codes: state lives in this component's memory only and
// is wiped on unmount / identity switch (key on the parent). Offline,
// the section fails closed with an Arabic message instead of showing
// a stale saved copy or claiming a change that never reached the server.
function Team({ staffRole, pharmacyId, currentUid, online, readOnly, toast }: {
  staffRole: string; pharmacyId: string; currentUid: string;
  online: boolean; readOnly: boolean; toast: (m: string) => void;
}) {
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [person, setPerson] = useState<TeamPerson | null>(null);
  // Least-privilege default: the owner picks the real role explicitly
  // from the dropdown before confirming.
  const [selectedRole, setSelectedRole] = useState<TeamRole>('employee');
  const [busy, setBusy] = useState('');
  const addCardRef = useRef<HTMLElement | null>(null);
  const loadingRef = useRef(false);
  const writesBlocked = readOnly || !online;

  const idToken = async (): Promise<string> => {
    const u = auth.currentUser;
    if (!u) return '';
    return u.getIdToken().catch(() => '');
  };

  const refresh = async (): Promise<boolean> => {
    if (!canManageTeam(staffRole) || loadingRef.current) return false;
    if (isOffline()) {
      setListError('مفيش اتصال دلوقتي، ففريق العمل ما اتحمّلش. بيانات الفريق مش محفوظة على الجهاز، جرّب تاني لما النت يرجع.');
      return false;
    }
    loadingRef.current = true;
    setLoading(true);
    const r = await listTeamMembers({ idToken: await idToken() });
    loadingRef.current = false;
    setLoading(false);
    if (!r.ok) { setListError(r.message); return false; }
    if (r.pharmacyId && pharmacyId && r.pharmacyId !== pharmacyId) {
      // Never render another pharmacy's team under this account.
      setMembers([]); setLoaded(false);
      setListError('الخادم رجّع فريق صيدلية مختلفة عن صيدليتك، فما عرضناش حاجة. حدّث الصفحة، ولو فضلت كده كلم إدارة دوايا.');
      return false;
    }
    setMembers(r.members || []);
    setLoaded(true);
    setListError('');
    return true;
  };

  useEffect(() => {
    void refresh();
    return () => { setMembers([]); setPerson(null); setCode(''); };
    // Mount-only: identity/tenant/role switches remount via parent key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (online && !loaded && !loading) void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  if (!canManageTeam(staffRole)) return null;

  const guardWrite = (): boolean => {
    if (!canManageTeam(staffRole)) {
      setError('قسم فريق العمل لصاحب الصيدلية بس، ومفيش حاجة اتغيرت.');
      return false;
    }
    if (writesBlocked || isOffline()) {
      setError('مفيش اتصال دلوقتي، فمفيش حاجة اتغيرت. جرّب تاني لما النت يرجع.');
      return false;
    }
    return true;
  };

  const doLookup = async (rawCode: string) => {
    if (!guardWrite()) return;
    setBusy('lookup'); setError(''); setPerson(null);
    const r = await lookupTeamPerson({ idToken: await idToken(), code: rawCode });
    setBusy('');
    if (!r.ok || !r.person) { setError(r.message); return; }
    setPerson(r.person);
    setCode(r.person.code || normalizeDawayaCode(rawCode));
  };

  const doAssign = async () => {
    if (!person || !guardWrite()) return;
    const roleLabel = TEAM_ROLE_LABELS[selectedRole];
    const otherPharmacy = !!person.currentPharmacyId && !!pharmacyId
      && person.currentPharmacyId !== pharmacyId;
    const confirmText = `تعيين ${person.name || 'صاحب الكود'} (${person.code}) ${roleLabel} في صيدليتك؟`
      + (otherPharmacy ? '\nالشخص ده مربوط حاليًا بصيدلية تانية، راجع قبل التأكيد.' : '');
    if (!window.confirm(confirmText)) return;
    setBusy('assign'); setError('');
    const r = await assignTeamRole({
      idToken: await idToken(), code: person.code, role: selectedRole,
    });
    setBusy('');
    if (!r.ok) { setError(r.message); return; }
    toast(`اتعيّن ${person.name || 'صاحب الكود'} ${roleLabel} في صيدليتك.`);
    setPerson(null); setCode('');
    await refresh();
  };

  const doSuspend = async (member: TeamMember) => {
    if (!guardWrite()) return;
    if (!window.confirm(`إيقاف دور ${member.name || member.code} مؤقتًا عندك؟`)) return;
    setBusy(`suspend:${member.uid}`); setError('');
    const r = await suspendTeamMember({ idToken: await idToken(), uid: member.uid });
    setBusy('');
    if (!r.ok) { setError(r.message); return; }
    toast(`اتوقف دور ${member.name || member.code} مؤقتًا.`);
    await refresh();
  };

  const doRemove = async (member: TeamMember) => {
    if (!guardWrite()) return;
    if (!window.confirm(`إزالة دور ${member.name || member.code} من صيدليتك؟ هيفقد صلاحياته على صيدليتك، وحسابه في دوايا نفسه هيفضل موجود.`)) return;
    setBusy(`remove:${member.uid}`); setError('');
    const r = await removeTeamMember({ idToken: await idToken(), uid: member.uid });
    setBusy('');
    if (!r.ok) { setError(r.message); return; }
    toast(`اتشال دور ${member.name || member.code} من صيدليتك.`);
    await refresh();
  };

  // Role change reuses the same lookup + confirm flow as adding, so the
  // owner always re-confirms the person before the new role lands.
  const startRoleChange = (member: TeamMember) => {
    if (!guardWrite()) return;
    setSelectedRole(assignableTeamRole(member.role) || 'employee');
    setCode(member.code);
    addCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    void doLookup(member.code);
  };

  const personInMyPharmacy = !!person && !!pharmacyId
    && person.currentPharmacyId === pharmacyId;
  const personInOtherPharmacy = !!person && !!person.currentPharmacyId
    && !!pharmacyId && person.currentPharmacyId !== pharmacyId;

  return (
    <section>
      <h2>فريق العمل</h2>
      <p className="muted">
        قسم لصاحب الصيدلية بس: عيّن المدير والصيدلي والموظف والمندوب بكود دوايا
        بتاع كل واحد، ووقّف أي دور مؤقتًا أو شيله وقت ما تحب.
      </p>
      {writesBlocked && (
        <div className="sim-banner" role="alert">
          مفيش اتصال دلوقتي — بيانات فريق العمل مش محفوظة على الجهاز، والإجراءات
          مقفولة لحد ما النت يرجع عشان مفيش حاجة تتحفظ وهميًا.
        </div>
      )}
      {error && <div className="auth-error team-error" role="alert">{error}</div>}

      <article className="card" ref={addCardRef}>
        <h3 className="team-card-title"><UnslopIcon name="users" size={20} /> إضافة شخص بكوده دوايا</h3>
        <p className="muted">
          الشخص يسجل في دوايا ويبعتلك كوده من حسابه. ابحث بالكود، اتأكد من اسمه
          ودوره الحالي، وبعدين اختار دوره عندك وأكّد.
        </p>
        <div className="row wrap team-code-row">
          <label className="grow team-code-label">
            كود دوايا
            <input
              className="team-code-input" dir="ltr" autoComplete="off" autoCapitalize="characters"
              aria-label="كود دوايا" placeholder="DW-XXXXX-XXXXX" value={code}
              onChange={(e) => { setCode(e.target.value); setPerson(null); setError(''); }}
            />
          </label>
          <button
            className="primary team-lookup-btn" disabled={!!busy || writesBlocked || !code.trim()}
            onClick={() => void doLookup(code)}
          >
            {busy === 'lookup' ? 'بنبحث…' : 'بحث بالكود'}
          </button>
        </div>

        {person && (
          <div className="team-person">
            <div className="row between wrap">
              <strong>{person.name || 'من غير اسم مسجل'}</strong>
              <span className="team-code" dir="ltr">{person.code}</span>
            </div>
            <p className="muted">
              دوره الحالي: {teamRoleLabel(person.currentRole)}
              {personInMyPharmacy && <> — موجود في فريق صيدليتك، والتأكيد هيغيّر دوره.</>}
              {personInOtherPharmacy && <> — مربوط حاليًا بصيدلية تانية، راجع قبل التأكيد.</>}
              {!person.currentPharmacyId && <> — مش مربوط بصيدلية حاليًا.</>}
            </p>
            <label>
              دوره في صيدليتك
              <SmartChoiceSelect
                value={selectedRole}
                onChange={(v) => setSelectedRole(v as TeamRole)}
                options={TEAM_ROLE_OPTIONS}
                modalTitle="اختار دوره في صيدليتك"
                disabled={!!busy || writesBlocked}
              />
            </label>
            <button
              className="primary team-assign-btn" disabled={!!busy || writesBlocked}
              onClick={() => void doAssign()}
            >
              {busy === 'assign'
                ? 'بيتنفذ…'
                : personInMyPharmacy ? 'تأكيد تغيير الدور' : 'تأكيد الإضافة للفريق'}
            </button>
          </div>
        )}

        <ul className="team-role-guide">
          {TEAM_ROLES.map((role) => (
            <li key={role}>
              <strong>{TEAM_ROLE_LABELS[role]}</strong>
              <span>{TEAM_ROLE_DESCRIPTIONS[role]}</span>
            </li>
          ))}
        </ul>
      </article>

      <article className="card">
        <div className="row between wrap">
          <h3 className="team-card-title">أعضاء الفريق{loaded ? ` (${members.length})` : ''}</h3>
          <button disabled={loading || !!busy} onClick={() => void refresh()}>
            {loading ? 'بنحمّل…' : 'تحديث'}
          </button>
        </div>
        {listError && (
          <div className="auth-error team-error" role="alert">
            {listError}
            {loaded && ' اللي ظاهر تحت ممكن يكون قديم لحد ما التحديث ينجح.'}
          </div>
        )}
        {loading && !loaded && <p className="muted">بنحمّل فريق العمل…</p>}
        {loaded && members.length === 0 && (
          <div className="empty-state">
            <h3>لسه مفيش أعضاء في فريق العمل</h3>
            <p className="muted">
              أول ما تعيّن مدير أو صيدلي أو موظف أو مندوب بكوده من فوق، هيظهر هنا
              باسمه وكوده ودوره وحالته.
            </p>
          </div>
        )}
        {loaded && members.length > 0 && (
          <ul className="team-members">
            {members.map((member) => {
              const isSelf = !!currentUid && member.uid === currentUid;
              const isOwnerMember = ['owner', 'pharmacy_owner']
                .includes(member.role.trim().toLowerCase());
              const suspended = isTeamMemberSuspended(member.status);
              return (
                <li key={member.uid} className="team-member">
                  <div className="row between wrap">
                    <strong>{member.name || 'من غير اسم مسجل'}{isSelf ? ' (إنت)' : ''}</strong>
                    <span className="team-code" dir="ltr">{member.code}</span>
                  </div>
                  <div className="row wrap team-member-meta">
                    <span className="pill">{teamRoleLabel(member.role)}</span>
                    <span className={suspended ? 'pill warn' : 'pill'}>
                      {teamStatusLabel(member.status)}
                    </span>
                  </div>
                  {!isSelf && !isOwnerMember && (
                    <div className="row wrap team-member-actions">
                      <button
                        disabled={!!busy || writesBlocked || !member.code}
                        onClick={() => startRoleChange(member)}
                      >
                        تغيير الدور
                      </button>
                      {!suspended && (
                        <button
                          disabled={!!busy || writesBlocked}
                          onClick={() => void doSuspend(member)}
                        >
                          {busy === `suspend:${member.uid}` ? 'بيتنفذ…' : 'إيقاف مؤقت'}
                        </button>
                      )}
                      <button
                        className="danger-btn" disabled={!!busy || writesBlocked}
                        onClick={() => void doRemove(member)}
                      >
                        {busy === `remove:${member.uid}` ? 'بيتنفذ…' : 'إزالة الدور'}
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </article>
    </section>
  );
}

function Account({ uid, pushUser, staffRole, prep, setPrep, savePrep, deliveryFee, saveDeliveryFee, toast, pharmacyId }: {
  uid: string; pushUser: PushAccount | null;
  staffRole: string; prep: number; setPrep: (n: number) => void; savePrep: () => void;
  deliveryFee: number | null; saveDeliveryFee: (fee: number) => void;
  toast: (m: string) => void; pharmacyId?: string;
}) {
  const [linkMethod, setLinkMethod] = useState('excel');
  // المظهر: فاتح افتراضيًا، والمستخدم بس هو اللي يغيّره من هنا.
  const [appearance, setAppearanceState] = useState<AppearancePreference>(() => readAppearance());
  const chooseAppearance = (value: AppearancePreference) => {
    setAppearanceState(value);
    setAppearance(value);
  };
  const [feeDraft, setFeeDraft] = useState('');
  const canOperating = can(staffRole, 'manageOperating');
  const canDelivery = can(staffRole, 'manageDeliveryFee');
  const canLinking = can(staffRole, 'manageLinking');
  // Biometric app lock: only inside the Android app, only when the phone
  // has an enrolled fingerprint/face. Otherwise the card is hidden.
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [biometricEnabled, setBiometricEnabled] = useState(false);
  const [biometricBusy, setBiometricBusy] = useState(false);
  useEffect(() => {
    if (!uid || !hasBiometricBridge()) { setBiometricAvailable(false); return; }
    const status = biometricStatus();
    setBiometricAvailable(Boolean(status?.available));
    setBiometricEnabled(Boolean(status?.enabled && status?.uid === uid));
  }, [uid]);
  const toggleBiometricLock = async () => {
    if (!uid || biometricBusy) return;
    setBiometricBusy(true);
    try {
      const result = biometricEnabled
        ? await disableBiometricLock()
        : await enableBiometricLock(uid);
      if (result.ok) {
        setBiometricEnabled(!biometricEnabled);
        toast(biometricEnabled
          ? 'اتوقف قفل البصمة. التطبيق هيفتح على طول من غير بصمة.'
          : 'اتفعّل قفل البصمة. كل مرة تفتح التطبيق أو ترجعله بعد شوية هيطلب بصمتك أو قفل الموبايل، وتقدر دايمًا تدخل بحساب جوجل.');
      } else if (result.code !== 'user-cancelled' && result.code !== 'negative-button') {
        toast(biometricErrorMessageAr(result.code));
      }
    } finally {
      setBiometricBusy(false);
    }
  };
  // Web Push (iPhone Home Screen app / browser): card always visible;
  // subscribing needs the button tap (user gesture), iOS 16.4+ only
  // from the installed app. Android APK keeps its FCM path.
  const [webPush, setWebPush] = useState<WebPushStatus | null>(null);
  const [webPushBusy, setWebPushBusy] = useState(false);
  const refreshWebPushStatus = () => {
    void getPharmacyWebPushStatus({ user: pushUser, pharmacyId: pharmacyId || '' })
      .then(setWebPush).catch(() => setWebPush({ support: 'unsupported', enabled: false }));
  };
  useEffect(refreshWebPushStatus, [uid, pharmacyId]);
  const toggleWebPush = async () => {
    if (webPushBusy || !pushUser || !pharmacyId) return;
    setWebPushBusy(true);
    try {
      if (webPush?.enabled) {
        await disablePharmacyWebPush({ user: pushUser, pharmacyId });
        toast('اتوقفت إشعارات الجهاز ده. التنبيهات جوه التطبيق لسه شغالة.');
      } else {
        const result = await enablePharmacyWebPush({ user: pushUser, pharmacyId });
        if (result.ok) toast('اتفعّلت الإشعارات على الجهاز ده. هيوصلك تنبيه عام عند طلب أو رسالة جديدة حتى لو التطبيق مقفول.');
        else if (result.reason === 'denied') toast('الإشعارات مقفولة للجهاز ده. افتح إعدادات الجهاز واسمح بالإشعارات لدوايا صيدليات، وبعدين جرّب تاني.');
        else if (result.reason === 'ios-install') toast('على الآيفون لازم تضيف دوايا صيدليات للشاشة الرئيسية الأول وتفتحها من الأيقونة، وبعدين تفعّل الإشعارات من هنا.');
        else if (result.reason === 'register-failed') toast('المتصفح وافق على الإشعارات، بس تسجيل الجهاز عند السيرفر ما تمش. جرّب تاني وانت متصل بالنت.');
        else toast('تعذر تفعيل الإشعارات على الجهاز ده. جرّب تاني.');
      }
    } finally {
      setWebPushBusy(false);
      refreshWebPushStatus();
    }
  };
  return (
    <section>
      <h2>الحساب والإعدادات</h2>
      <p className="muted">دورك الحالي: {STAFF_ROLE_LABELS[staffRole] || 'غير معروف'}. الإعدادات اللي دورك ما يقدرش يغيّرها مقفولة هنا، ولازم قواعد السحابة تفرض نفس الحدود.</p>
      <div className="grid">
        <article className="card">
          <h3>لوجو الصيدلية</h3>
          <div className="row"><img className="big-logo" src="./brand/dawaya-icon.svg" alt="لوجو دوايا الأصلي" />
            <div className="row wrap">
              <button className="primary" disabled title="رفع لوجو الصيدلية لسه مش مربوط بسجل الصيدلية">رفع اللوجو (غير متاح بعد)</button>
            </div></div>
          <p className="muted">رفع لوجو خاص بالصيدلية لسه مش مربوط بسجلها في السحابة، فمقفول بدل ما يتحفظ على الجهاز ده بس ويختفي. لوجو دوايا الأصلي هو الظاهر دلوقتي.</p>
        </article>


        <article className="card">
          <h3>المظهر</h3>
          <p className="muted">التطبيق بيفتح فاتح ويفضل فاتح لحد ما تغيّره بنفسك. «حسب الجهاز» بيخلي المظهر يتبع وضع موبايلك، ومش بيشتغل غير لو اخترته.</p>
          <div className="appearance-options" role="radiogroup" aria-label="المظهر">
            {APPEARANCE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={appearance === option.value}
                className={appearance === option.value ? 'primary' : 'ghost'}
                onClick={() => chooseAppearance(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </article>

        <article className="card">
          <h3>إشعارات الطلبات والرسائل</h3>
          <p className="muted">تنبيه عام على الجهاز ده عند وصول طلب أو رسالة جديدة لصيدليتك، حتى لو التطبيق مقفول — من غير اسم عميل أو محتوى محادثة أو روشتة على شاشة القفل. التفعيل والإيقاف لجهازك ده بس، والخروج من الحساب بيوقف إشعارات الجهاز تلقائيًا.</p>
          {webPush?.support === 'ios-install' && (
            <p className="muted">على الآيفون (iOS 16.4 أو أحدث) الإشعارات بتشتغل من التطبيق المثبّت بس: افتح دوايا صيدليات في Safari، اضغط زر المشاركة، اختار «إضافة إلى الشاشة الرئيسية»، وبعدين افتح التطبيق من الأيقونة الجديدة وسجّل دخولك وفعّل الإشعارات من هنا.</p>
          )}
          {webPush?.support === 'native' && (
            <p className="muted">انت فاتح نسخة Android، وإشعاراتها بتتسجّل لصيدليتك تلقائيًا بعد الموافقة على إشعارات الجهاز.</p>
          )}
          {webPush?.support === 'unsupported' && (
            <p className="muted">المتصفح أو الجهاز ده ما بيدعمش إشعارات الويب. جرّب من متصفح حديث، أو من نسخة Android، أو على الآيفون بعد إضافة التطبيق للشاشة الرئيسية (iOS 16.4 أو أحدث).</p>
          )}
          {webPush?.support === 'denied' && (
            <p className="muted">الإشعارات مقفولة لدوايا صيدليات من إعدادات الجهاز. اسمح بيها من إعدادات الجهاز الأول، وبعدين ارجع فعّلها من هنا.</p>
          )}
          <div className="row wrap">
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(webPush?.enabled)}
              aria-label="إشعارات الطلبات والرسائل على الجهاز ده"
              className={webPush?.enabled ? 'primary' : 'ghost'}
              disabled={webPushBusy || !pharmacyId || webPush?.support === 'native' || webPush?.support === 'unsupported'}
              onClick={() => void toggleWebPush()}
            >
              {webPushBusy ? 'استنى لحظة…' : webPush?.enabled ? 'مفعّلة على الجهاز ده — اضغط للإيقاف' : 'تفعيل الإشعارات على الجهاز ده'}
            </button>
            {webPush?.enabled && <span className="pill">شغالة</span>}
          </div>
          {!pharmacyId && <p className="muted">حسابك مش مربوط بصيدلية، فمفيش إشعارات طلبات تتفعّل له.</p>}
        </article>

        <article className="card">
          <h3>تشغيل الصيدلية</h3>
          <label>وقت التجهيز المعلن (دقيقة)<input type="number" min={5} max={240} value={prep} disabled={!canOperating}
            onChange={(e) => setPrep(Number(e.target.value) || 20)} onBlur={savePrep} /></label>
          <label>ساعات العمل<input placeholder="غير مربوطة بعد" disabled /></label>
          <label>حد أدنى للطلب (ج.م)<input placeholder="غير مربوط بعد" disabled /></label>
          <label>رسوم التوصيل (ج.م)
            <input type="number" min={0} max={500} disabled={!canDelivery}
              placeholder={deliveryFee === null ? 'لسه ما اتحملتش' : String(deliveryFee)}
              value={feeDraft} onChange={(e) => setFeeDraft(e.target.value)} /></label>
          <div className="row wrap">
            <button className="primary" disabled={!canDelivery || feeDraft.trim() === ''}
              onClick={() => { saveDeliveryFee(Number(feeDraft)); setFeeDraft(''); }}>حفظ رسوم التوصيل</button>
            <span className="pill">الحالية: {deliveryFee === null ? 'غير معروفة بعد' : egp(deliveryFee)}</span>
          </div>
          <p className="muted">وقت التجهيز ورسوم التوصيل بيتحفظوا في السحابة وباينين للعميل (إلا لو الإدارة مفعّلة رسوم موحّدة). ساعات العمل والحد الأدنى لسه مش مربوطين، فمقفولين من غير قيم وهمية — وحالة الفتح والقفل بتتظبط يدويًا من فوق.</p>
        </article>

        {biometricAvailable && (
          <article className="card">
            <h3>قفل التطبيق بالبصمة</h3>
            <p className="muted">لما تفعّله، التطبيق هيطلب بصمتك أو قفل الموبايل كل مرة تفتحه أو ترجعله بعد ما تبعد عنه شوية، عشان طلبات ومحادثات الصيدلية ما تبقاش مفتوحة لأي حد ماسك الموبايل. جلستك بتفضل محفوظة، ولو البصمة ما اشتغلتش تقدر دايمًا تدخل بحساب جوجل.</p>
            <div className="row wrap">
              <button
                type="button"
                role="switch"
                aria-checked={biometricEnabled}
                aria-label="قفل التطبيق بالبصمة"
                className={biometricEnabled ? 'primary' : 'ghost'}
                disabled={biometricBusy}
                onClick={() => void toggleBiometricLock()}
              >
                {biometricBusy ? 'استنى لحظة…' : biometricEnabled ? 'مفعّل — اضغط للإيقاف' : 'تفعيل قفل البصمة'}
              </button>
            </div>
          </article>
        )}

        <article className="card">
          <h3>خصوصية الروشتات والمحادثات</h3>
          <label>حذف تلقائي بعد
            <SmartChoiceSelect disabled value="" onChange={() => undefined}
              modalTitle="حذف تلقائي بعد"
              options={[{ value: '', label: 'غير مفعّل من السيرفر بعد' }]} /></label>
          <p className="muted">كل محادثة خاصة بين العميل وصيدليته بس، والإدارة ما تقدرش تقراها. الحذف التلقائي بعد مدة لسه محتاج شغل سيرفر، فمش معروض كإعداد شغال دلوقتي.</p>
        </article>
      </div>

      {can(staffRole, 'managePaymentSettings')
        ? <PaymentSettings pharmacyId={pharmacyId} toast={toast} />
        : (
          <article className="card">
            <h3>وسائل الدفع اللي العميل يختار منها</h3>
            <p className="muted">إعدادات حسابات الدفع للمالك/المدير بس. دورك الحالي ما يقدرش يشوفها ولا يغيّرها، والتطبيق ما بيطلبها أصلًا لحسابك.</p>
          </article>
        )}

      <article className="card">
        <h3>ربط سيستم الصيدلية — كل طرق الربط</h3>
        <p className="muted">المزامنة التلقائية مع سيستم الصيدلية لسه مش مفعّلة: مفيش سيرفر بيستقبل دفع المخزون أو يبعت أحداث الطلبات أو يختبر الاتصال بأمان بعد. اللي شغال دلوقتي هو الشيت اليدوي من تبويب المخزون والإدخال اليدوي. إعدادات الربط تحت تجهيز للمالك بس، ومش معناها إن المزامنة شغالة.</p>
        <div className="grid">
          {linkMethods.map((m) => (
            <button key={m.id} disabled={!canLinking}
              className={`link-method ${linkMethod === m.id ? 'active' : ''}`}
              onClick={() => setLinkMethod(m.id)}>
              <strong>{m.name}</strong><span>سرعة المزامنة: {m.speed}</span><span>المطلوب: {m.need}</span><small>{m.desc}</small>
            </button>
          ))}
        </div>
        {canLinking
          ? <LinkSettings pharmacyId={pharmacyId} staffRole={staffRole} linkMethod={linkMethod} setLinkMethod={setLinkMethod} toast={toast} />
          : <p className="muted">إعدادات الربط ومفتاح API للمالك بس. دورك الحالي ما يقدرش يشوفها ولا يغيّرها.</p>}
      </article>

      <article className="card">
        <h3>التطبيق والربط — Capacitor</h3>
        <ul>
          <li>دوايا صيدليات تطبيق موبايل Capacitor من نفس كود الويب، زي دوايا الأساسي، وبيحمّل أحدث نسخة منشورة عند الفتح.</li>
          <li>التطبيقان متوصلين على نفس Firebase والحساب والأدوار والطلبات ومحادثات الروشتات.</li>
          <li>إشعارات Push: نسخة Android بتسجّل الجهاز لصيدليتك بعد الموافقة على الإشعارات، وعلى الآيفون (iOS 16.4 أو أحدث) بعد إضافة دوايا صيدليات للشاشة الرئيسية وتفعيل الإشعارات من «الحساب والإعدادات» — وبيوصلك تنبيه عام عند طلب أو رسالة جديدة حتى لو الجهاز مقفول، من غير اسم عميل أو محتوى محادثة أو روشتة على شاشة القفل.</li>
          <li>من غير نت، التطبيق يعرض آخر بيانات وصلت ويقفل الإجراءات بدل ما يحفظ وهميًا. بيانات الطلبات والروشتات مش بتتخزن على الجهاز بعد الخروج.</li>
          <li>نسخة Android الرسمية لازم تتوقع بمفتاح Release خاص بصاحب المنصة محفوظ بره الريبو؛ من غيره البناء بيقف ومش بينشر نسخة Debug.</li>
        </ul>
      </article>
    </section>
  );
}

// ---- Manual payment methods: cash / Vodafone Cash / InstaPay ----
// Flags -> commercePharmacies/{id}.paymentMethods (signed-in readable,
// on/off only). Identifiers -> commercePharmacyPaymentPrivate/{id}
// (strict pharmacy members only in firestore.rules; never public,
// never admin-alone, never courier/patient, never localStorage).
// Save is one atomic write batch: identifiers and flags land together
// or not at all, so a method never appears enabled to patients before
// its account exists and a half-save never publishes partial settings.
function PaymentSettings({ pharmacyId, toast }: { pharmacyId?: string; toast: (m: string) => void }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [registered, setRegistered] = useState(false);
  const [methods, setMethods] = useState(() => normalizePaymentMethods(null));
  const [vodafone, setVodafone] = useState('');
  const [instapay, setInstapay] = useState('');
  const [accountName, setAccountName] = useState('');

  useEffect(() => {
    let alive = true;
    if (!pharmacyId) { setLoading(false); return; }
    setLoading(true);
    Promise.all([
      getDoc(doc(db, 'commercePharmacies', pharmacyId)).catch(() => null),
      getDoc(doc(db, 'commercePharmacyPaymentPrivate', pharmacyId)).catch(() => null),
    ]).then(([pub, priv]) => {
      if (!alive) return;
      setRegistered(Boolean(pub?.exists()));
      if (pub?.exists()) setMethods(normalizePaymentMethods(pub.data()?.paymentMethods));
      if (priv?.exists()) {
        const d: any = priv.data() || {};
        setVodafone(String(d.vodafoneCashNumber || ''));
        setInstapay(String(d.instapayId || ''));
        setAccountName(String(d.accountName || ''));
      }
      setLoading(false);
    });
    return () => { alive = false; };
  }, [pharmacyId]);

  const save = async () => {
    if (saving || !pharmacyId) return;
    if (isOffline()) { toast('مفيش اتصال، فوسائل الدفع ما اتحفظتش.'); return; }
    const vodafoneNorm = vodafone.trim() ? normalizeEgyptianMobile(vodafone) : '';
    const instapayNorm = instapay.trim() ? normalizeInstapayId(instapay) : '';
    if (!methods.cash && !methods.vodafone_cash && !methods.instapay)
      return toast('لازم تفعّل وسيلة دفع واحدة على الأقل، وإلا العميل مش هيقدر يطلب.');
    if (methods.vodafone_cash && !vodafoneNorm)
      return toast('اكتب رقم فودافون كاش صحيح (11 رقم يبدأ بـ 01) قبل تفعيله.');
    if (vodafone.trim() && !vodafoneNorm)
      return toast('رقم فودافون كاش مش صحيح — راجعه قبل الحفظ.');
    if (methods.instapay && !instapayNorm)
      return toast('اكتب معرّف إنستاباي صحيح (اسم المستخدم@instapay أو رقم الموبايل المسجل) قبل تفعيله.');
    if (instapay.trim() && !instapayNorm)
      return toast('معرّف إنستاباي مش صحيح — راجعه قبل الحفظ.');
    setSaving(true);
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'commercePharmacyPaymentPrivate', pharmacyId), {
        pharmacyId,
        vodafoneCashNumber: vodafoneNorm,
        instapayId: instapayNorm,
        accountName: accountName.trim().slice(0, 80),
        updatedAt: Date.now(),
      }, { merge: true });
      batch.set(doc(db, 'commercePharmacies', pharmacyId),
        { paymentMethods: methods, updatedAt: Date.now() },
        { mergeFields: ['paymentMethods', 'updatedAt'] });
      await batch.commit();
      setVodafone(vodafoneNorm);
      setInstapay(instapayNorm);
      toast('اتحفظت وسائل الدفع. العميل هيشوف المفعّل منها بس، وبيانات الحساب مش هتظهر غير لعميل عنده طلب مقبول عندك.');
    } catch (e: any) {
      toast('تعذر حفظ وسائل الدفع، والحفظ كله اتلغى ومفيش حاجة اتنشرت للعميل. ' + String(e?.code || e?.message || ''));
    } finally {
      setSaving(false);
    }
  };

  return (
    <article className="card">
      <h3>وسائل الدفع اللي العميل يختار منها</h3>
      <p className="muted">
        التحويل بيتم مباشرة لحساب صيدليتك، ودوايا ما بتستلمش الفلوس ولا بتخصم من العميل.
        إعدادات الحساب دي للمالك/المدير بس. ورقم الحساب مش بيظهر للعامة ولا للإدارة ولا للمندوب — بيظهر بس للعميل اللي عنده طلب مقبول عندك، بعد تأكيد الإجمالي النهائي.
      </p>
      {loading ? <p className="muted">بنحمّل إعدادات الدفع…</p>
      : !pharmacyId ? <p className="muted">حسابك مش مربوط بصيدلية، فإعدادات الدفع مش هتتحفظ هنا.</p>
      : !registered ? <p className="muted">الصيدلية دي لسه مش مربوطة بسجل التجارة، فإعدادات الدفع مش هتتحفظ هنا. كمّل ربط الصيدلية الأول.</p>
      : (
        <>
          <div className="grid">
            {(['cash', 'vodafone_cash', 'instapay'] as PaymentMethod[]).map((m) => (
              <label key={m} className="switch">
                <input
                  type="checkbox" checked={methods[m]}
                  onChange={() => setMethods((prev) => ({ ...prev, [m]: !prev[m] }))}
                />
                {PAYMENT_METHOD_LABELS[m]} — {methods[m] ? 'مفعّلة للعميل' : 'موقوفة'}
              </label>
            ))}
          </div>
          <div className="grid">
            <label>رقم فودافون كاش بتاع الصيدلية
              <input type="tel" dir="ltr" inputMode="tel" autoComplete="off" placeholder="01xxxxxxxxx"
                value={vodafone} onChange={(e) => setVodafone(e.target.value)} />
            </label>
            <label>معرّف إنستاباي (InstaPay)
              <input type="text" dir="ltr" autoComplete="off" placeholder="name@instapay أو رقم الموبايل المسجل"
                value={instapay} onChange={(e) => setInstapay(e.target.value)} />
            </label>
            <label>اسم صاحب الحساب (بيظهر للعميل قبل التحويل عشان يتأكد)
              <input type="text" autoComplete="off" maxLength={80} placeholder="مثال: صيدلية النور"
                value={accountName} onChange={(e) => setAccountName(e.target.value)} />
            </label>
          </div>
          <div className="row wrap">
            <button className="primary" disabled={saving} onClick={() => void save()}>
              {saving ? 'بيتحفظ…' : 'حفظ وسائل الدفع'}
            </button>
          </div>
        </>
      )}
    </article>
  );
}

// ---- Pharmacy-system linking: per-pharmacy API/Webhook settings ----
// Settings + key HASH are stored in the owner-only
// commercePharmacyLinkingPrivate/{pharmacyId} document (shape
// { pharmacyId, linking, updatedAt }, main Dawaya PR40 rules) — never in
// the member-readable commercePharmacyPrivate inventory document. The
// plaintext API key is shown once at generation and never stored. No
// browser connection test / webhook ping exists (SSRF, see below).
async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function newApiKey(): string {
  const bytes = new Uint8Array(24); crypto.getRandomValues(bytes);
  return 'dwk_' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function LinkSettings({ pharmacyId, staffRole, linkMethod, setLinkMethod, toast }: {
  pharmacyId?: string; staffRole: string; linkMethod: string; setLinkMethod: (s: string) => void; toast: (m: string) => void;
}) {
  // Settings live in commercePharmacyLinkingPrivate/{id}.linking only —
  // no localStorage copy. Owner-only twice over: Account renders this
  // only for manageLinking (pharmacy_owner), and the fetch/write below
  // re-check the permission, so no other role ever requests the
  // document. Main-repo rules (PR40) enforce owner-only server-side.
  const [apiBaseUrl, setApiBaseUrl] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [keyLast4, setKeyLast4] = useState('');
  const [freshKey, setFreshKey] = useState('');
  const [lastSync, setLastSync] = useState('');

  useEffect(() => {
    let alive = true;
    // Owner-only fetch: other roles never request linking settings.
    if (!pharmacyId || !can(staffRole, 'manageLinking')) return;
    getDoc(doc(db, 'commercePharmacyLinkingPrivate', pharmacyId)).then((snap) => {
      if (!alive) return;
      const l: any = snap.data()?.linking || {};
      if (typeof l.apiBaseUrl === 'string') setApiBaseUrl(l.apiBaseUrl);
      if (typeof l.webhookUrl === 'string') setWebhookUrl(l.webhookUrl);
      if (typeof l.keyLast4 === 'string') setKeyLast4(l.keyLast4);
      if (typeof l.lastSync === 'string') setLastSync(l.lastSync);
      if (typeof l.method === 'string' && linkMethods.some((m) => m.id === l.method)) setLinkMethod(l.method);
    }).catch(() => { /* fields stay empty; save reports errors honestly */ });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pharmacyId, staffRole]);

  const persist = async (extra: Record<string, unknown>): Promise<boolean> => {
    if (!can(staffRole, 'manageLinking')) { toast('إعدادات الربط للمالك بس، ومفيش حاجة اتحفظت.'); return false; }
    if (!pharmacyId) { toast('حسابك مش مربوط بصيدلية، فإعدادات الربط مش هتتحفظ هنا.'); return false; }
    if (isOffline()) { toast('مفيش اتصال، فإعدادات الربط ما اتحفظتش.'); return false; }
    const urlError = validateLinkingUrl(apiBaseUrl) || validateLinkingUrl(webhookUrl);
    if (urlError) { toast(urlError + ' ومفيش حاجة اتحفظت.'); return false; }
    try {
      await setDoc(doc(db, 'commercePharmacyLinkingPrivate', pharmacyId),
        { pharmacyId, linking: { method: linkMethod, apiBaseUrl: apiBaseUrl.trim(), webhookUrl: webhookUrl.trim(), keyLast4, lastSync, ...extra }, updatedAt: Date.now() },
        { merge: true });
      return true;
    } catch (e: any) {
      toast('تعذر حفظ إعدادات الربط في السحابة، ومفيش حاجة اتحفظت. ' + String(e?.code || e?.message || ''));
      return false;
    }
  };
  const generateKey = async () => {
    const key = newApiKey(); const hash = await sha256Hex(key);
    // Show the key only after its hash is safely stored; a key whose
    // hash never saved would be useless and misleading.
    if (await persist({ keyHash: hash, keyLast4: key.slice(-4), keyCreatedAt: Date.now() })) {
      setFreshKey(key); setKeyLast4(key.slice(-4));
      toast('اتولّد مفتاح API خاص بصيدليتك واتحفظت بصمته. المزامنة نفسها لسه مش مفعّلة، فالمفتاح تجهيز بس دلوقتي.');
    }
  };
  return (
    <div>
      <div className="grid">
        <label>عنوان API سيستم الصيدلية (Base URL)
          <input dir="ltr" type="url" autoComplete="off" placeholder="https://pharmacy.example.com/api" value={apiBaseUrl} onChange={(e) => setApiBaseUrl(e.target.value)} /></label>
        <label>رابط Webhook استقبال الطلبات عند الصيدلية
          <input dir="ltr" type="url" autoComplete="off" placeholder="https://pharmacy.example.com/dawaya/webhook" value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)} /></label>
      </div>
      <div className="row wrap">
        <button onClick={() => void generateKey()}>{keyLast4 ? 'توليد مفتاح API جديد (يلغي القديم)' : 'توليد مفتاح API خاص بالصيدلية'}</button>
        {keyLast4 && <span className="pill">المفتاح الحالي بينتهي بـ ••••{keyLast4}</span>}
        <button className="primary" disabled title="اختبار الاتصال محتاج سيرفر آمن ضد SSRF ولسه مش مبني">
          اختبار الاتصال (غير متاح بعد)</button>
        <button onClick={() => void persist({}).then((ok) => { if (ok) toast('اتحفظت إعدادات الربط لصيدليتك في السحابة — ده تجهيز بس، والمزامنة لسه مش شغالة.'); })}>حفظ إعدادات الربط</button>
        <span className="pill">آخر مزامنة ناجحة: {lastSync || 'لسه مفيش — المزامنة غير مفعّلة'}</span>
      </div>
      {freshKey && <p className="pill" dir="ltr" style={{ wordBreak: 'break-all' }}>{freshKey}</p>}
      {freshKey && <p className="muted">انسخ المفتاح واحتفظ بيه لسيستم الصيدلية. بيظهر مرة واحدة بس، وعندنا محفوظ بصمته المشفرة مش المفتاح نفسه. مش هيشتغل في مزامنة غير لما سيرفر الربط يتبني ويتفعّل.</p>}
      <p className="muted">المتصفح مش بيتصل برابط الصيدلية أبدًا — لا اختبار ولا Ping — عشان ده كان هيبقى باب SSRF وبيانات بتطلع لعنوان يختاره المستخدم. الاختبار والمزامنة هيتموا من سيرفر دوايا بعد بنائه بفحص DNS ومنع العناوين الداخلية ورفض التحويلات وحدود مهلة وحجم (LINKING_API.md).</p>
      <details>
        <summary>مواصفة نقاط المزامنة (للمبرمج بتاع سيستم الصيدلية)</summary>
        <ul dir="ltr" style={{ textAlign: 'left' }}>
          <li>GET {'{apiBaseUrl}'}/health — server-side connection test, 200 OK (not live yet).</li>
          <li>POST {'{webhookUrl}'} — Dawaya server sends order events: order.created / order.accepted / order.rejected / stock.deduct / stock.restore, header Authorization: Bearer {'{apiKey}'} (not live yet).</li>
          <li>POST /api/pharmacy/inventory — pharmacy system pushes inventory {'{items:[{barcode,name,ingredient,price,qty}]}'} with its API key (backend endpoint, not live yet).</li>
          <li>GET /api/pharmacy/orders — pharmacy system pulls pending orders with its API key (backend endpoint, not live yet).</li>
        </ul>
      </details>
    </div>
  );
}

function Admin({ joins }: { joins: JoinReq[] }) {
  return (
    <section>
      <h2>الإدارة العليا — لحسابات إدارة المنصة بس</h2>
      <p className="muted">القسم ده ما بيظهرش للصيدليات ولا الزوار. هنا عرض سريع لطلبات الانضمام للمراجعة بس، والمتابعة والتحكم والقرار والتفعيل بيتموا من إدارة دوايا الرئيسي. شات وروشتات ومخزون وبيانات دفع الصيدليات مش ظاهرة للإدارة، وده مقصود للخصوصية.</p>
      <p><a className="admin-control-link" href="https://dawaya.online/admin?tab=pharmacy_followup" target="_blank" rel="noreferrer">فتح متابعة وتحكم الصيدليات في إدارة دوايا الرئيسي</a></p>
      <div className="kpis">
        <div><strong>{joins.filter((j) => j.state === 'pending').length}</strong><span>طلب انضمام مستني</span></div>
        <div><strong>{joins.filter((j) => j.state === 'approved').length}</strong><span>طلب انضمام اتقبل</span></div>
        <div><strong>{joins.filter((j) => j.state === 'rejected').length}</strong><span>طلب انضمام اترفض</span></div>
        <div><strong>{joins.length}</strong><span>كل طلبات الانضمام الظاهرة</span></div>
      </div>
      {joins.length===0 && <div className="card empty-state"><h3>لسه مفيش طلبات انضمام</h3><p className="muted">طلبات الصيدليات الجديدة هتظهر هنا للمراجعة.</p></div>}
      <div className="grid">
        {joins.map((j) => (
          <article className="card" key={j.id}>
            <div className="row between"><strong>{j.pharmacy}</strong><span className="pill">{j.state === 'pending' ? 'قيد المراجعة' : j.state === 'approved' ? 'اتقبلت' : 'اترفضت'}</span></div>
            <p>{j.owner} · {j.phone} · {j.licence} · {j.area}</p>
            {j.state === 'pending' && <p className="muted">القرار والتفعيل والمتابعة بيتموا من إدارة دوايا الرئيسي — افتح رابط المتابعة والتحكم اللي فوق.</p>}
          </article>
        ))}
      </div>
      <article className="card">
        <h3>مين يشوف إيه</h3>
        <table><thead><tr><th></th><th>مستني موافقة</th><th>صيدلية معتمدة</th><th>صاحب المنصة</th><th>عميل دوايا</th></tr></thead>
          <tbody>
            <tr><td>داشبورد الصيدلية</td><td>لا</td><td>بتاعته بس، حسب دور الموظف</td><td>لا</td><td>لا</td></tr>
            <tr><td>شات العميل والصيدلية</td><td>لا</td><td>شاتها بس</td><td>لا</td><td>شاته بس</td></tr>
            <tr><td>الإدارة العليا</td><td>لا</td><td>لا</td><td>أيوه</td><td>لا</td></tr>
            <tr><td>الصيدليات القريبة والطلب</td><td>لا</td><td>تظهر بعد الاعتماد</td><td>الكل</td><td>أيوه</td></tr>
          </tbody></table>
      </article>
    </section>
  );
}
