import { useEffect, useMemo, useRef, useState } from 'react';
import { UnslopIcon } from './UnslopIcons';
import { Capacitor } from '@capacitor/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import { auth, db, googleProvider, signInWithPopup, signInWithRedirect, signInWithCredential, getRedirectResult, onAuthStateChanged, signOut, doc, getDoc, collection, query, where, onSnapshot, setDoc, limit, orderBy, type User } from './firebase';
import {
  ACTIVE_REMOTE_ORDER_STATUSES, ACTIVE_RX_STATUSES,
  ORDER_ACTIVE_LISTENER_LIMIT, ORDER_RECENT_LISTENER_LIMIT,
  RX_ACTIVE_LISTENER_LIMIT, RX_RECENT_LISTENER_LIMIT,
  isMissingIndexError, listenerWindowCutoff, unionListenerDocs,
} from './listenerBounds';
import { runOrderAction } from './orderActions';
import {
  ORDER_STATUS_LABEL, REASON_PRESETS, buildDecisionPayload, canDecideLines, canReject, canReturn,
  isPartialDecision, mapRemoteOrderStatus, parseCatalogue, rankInventoryAlternatives, resolveReason,
  searchCatalogue, unitLabelAr, validateLineChoices,
  type AlternativeCandidate, type CatalogueEntry, type LineChoice, type ReasonKind, type UiOrderStatus,
} from './orderDecisions';
import { unitRulesMirrorPatch } from './unitRules.ts';
import { resolveStaffRole, ADMIN_ROLES, PHARMACY_ROLES } from './roleResolution';
import { buildOperatingStatusPatch, shouldApplyRemoteOperatingStatus, type OperatingStatus } from './pharmacyRegistry';
import { GoogleAuthProvider as WebGoogleAuthProvider } from 'firebase/auth';
import { authErrMsg, consumeGoogleRedirectPending, markGoogleRedirectPending, shouldFallbackToRedirect } from './authErrors';

/*
 * دوايا صيدليات — واجهة كاملة من البروتوتايب المعتمد (Space dwy-llsydlyt).
 * تسجيل Google حقيقي على نفس Firebase بتاع دوايا الأساسي (dawaya-343f8).
 * الدور بييجي من claims أو roles/{uid} أو commerceStaffRoles/{email} بس (P0-2).
 * commerceConfig/global مش مصدر صلاحيات لأنه مقروء لأي مستخدم مسجل.
 * الطلبات/الروشتات/المخزون مربوطة Firestore بنفس مجموعات دوايا الأساسي:
 * commerceOrders, commerceRxThreads, commercePharmacyPrivate/{pharmacyId}.inventories
 * العزل: الصيدلية تقرأ pharmacyId بتاعها بس. صاحب المنصة مالوش listener على
 * كل الطلبات/الروشتات: مستند الطلب فيه الشات الخاص والروشتة فيها الرسائل
 * وصورة الروشتة، والقواعد بتمنع الأدمن من قراءتهم، فالتطبيق ما بيطلبهمش أصلًا.
 * الليسنرز محدودة: النشط كله + نافذة آخر ١٨٠ يوم، بسقوف عددية (listenerBounds).
 */

type Role = 'guest' | 'applicant' | 'pharmacy' | 'owner';
type Tab = 'orders' | 'messages' | 'inventory' | 'discount' | 'reports' | 'account' | 'admin';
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
interface Order {
  id: string; customer: string; phone: string; area: string; distanceKm: number;
  lines: OrderLine[]; status: OrderStatus; createdAt: string; minutesLeft: number;
  rx?: boolean; idCard?: boolean; verified?: 'pending' | 'approved' | 'rejected';
  rejectionReason?: string; returnReason?: string; deducted?: boolean;
  rating?: number; discount?: string;
}
interface Msg { from: 'customer' | 'pharmacy' | 'admin'; text: string; time: string; rx?: boolean }
interface Thread { id: string; customer: string; orderId: string; unread: number; rx?: boolean; messages: Msg[] }
interface Discount { code: string; pct: number; min: number; maxUses: number; used: number; expires: string; active: boolean; target?: string }
interface JoinReq { id: string; pharmacy: string; owner: string; phone: string; licence: string; area: string; state: 'pending' | 'approved' | 'rejected' }

const seedItems: any[] = [];

const seedOrders: any[] = [];

const seedThreads: any[] = [];

const seedDiscounts: any[] = [];

const seedJoins: any[] = [];

const loyal: {name:string;orders:number;spend:number;last:string}[] = [];

const linkMethods = [
  { id: 'api', name: 'API + Webhook مباشر', speed: 'لحظي', need: 'سيستم صيدلية حديث بيدعم API', desc: 'الطلب يوصل لحظيًا، والخصم عند القبول يتبعت لسيستم الصيدلية، وأي بيع عندهم يحدّث الكمية عندنا.' },
  { id: 'agent', name: 'برنامج وسيط على كمبيوتر الصيدلية', speed: 'كل دقائق', need: 'تثبيت برنامج صغير وقراءة قاعدة بياناتهم المحلية', desc: 'للأنظمة القديمة اللي مفيهاش API: الوسيط يزامن الجرد والطلبات رايح جاي.' },
  { id: 'files', name: 'ملفات جرد دورية تلقائية', speed: 'كل ساعة/يوم', need: 'تصدير ملف من سيستمهم في مجلد/رابط ثابت', desc: 'نقرأ الملف دوريًا ونحدّث الأسعار والكميات.' },
  { id: 'excel', name: 'شيت Excel يدوي ذكي', speed: 'عند الرفع', need: 'الصيدلي يرفع الشيت', desc: 'الموقع يقرأ الشيت لوحده ويعرض معاينة قبل تطبيق الأسعار والكميات.' },
  { id: 'manual', name: 'إدخال يدوي', speed: 'يدوي', need: 'تعديل من التطبيق', desc: 'آخر حل لو مفيش أي ربط: الكميات والأسعار تتعدل من هنا.' },
];

const statusLabel: Record<OrderStatus, string> = ORDER_STATUS_LABEL;

function load<T>(key: string, fallback: T): T {
  try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; }
}
function save(key: string, value: unknown) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ } }
const egp = (n: number) => `${n.toLocaleString('ar-EG')} ج.م`;
const eta = (km: number) => `${Math.round(15 + km * 6)}–${Math.round(25 + km * 7)} دقيقة`;

// Sign out of BOTH layers: web Firebase session and native Google/Firebase
// session. Signing out of web only left a stale native session, so the next
// sign-in failed with a generic error.
async function signOutEverywhere() {
  try { if (Capacitor.isNativePlatform()) await FirebaseAuthentication.signOut(); } catch { /* ignore */ }
  await signOut(auth).catch(() => {});
}

export default function App() {
  const [splash, setSplash] = useState(true);
  const [role, setRole] = useState<Role>('guest');
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState('');
  const [tab, setTab] = useState<Tab>('orders');
  const [items, setItems] = useState<Item[]>(() => load('dp-items-v3', seedItems));
  // Orders/Rx threads are private conversations: never resurrect them from
  // (or write them to) localStorage. The bounded listeners repopulate them.
  const [orders, setOrders] = useState<Order[]>(seedOrders);
  const [threads, setThreads] = useState<Thread[]>(seedThreads);
  const [discounts, setDiscounts] = useState<Discount[]>(() => load('dp-discounts-v3', seedDiscounts));
  const [joins, setJoins] = useState<JoinReq[]>(() => load('dp-joins-v3', seedJoins));
  const [openState, setOpenState] = useState<OperatingStatus>(() => load('dp-open', 'open'));
  const openStateChangedAt = useRef(0);
  const [prep, setPrep] = useState(20);
  const [notice, setNotice] = useState('');
  const [showNotifs, setShowNotifs] = useState(false);
  const [pharmacyLogo, setPharmacyLogo] = useState<string>(() => load('dp-logo', ''));
  const [retention, setRetention] = useState<12 | 24>(() => load('dp-retention', 24));
  const [linkMethod, setLinkMethod] = useState(() => load('dp-link', 'excel'));
  const [pricesUploaded, setPricesUploaded] = useState(() => load('dp-prices', false));
  const [pharmacyId, setPharmacyId] = useState('');
  const [syncError, setSyncError] = useState('');

  useEffect(() => { const t = setTimeout(() => setSplash(false), 1250); return () => clearTimeout(t); }, []);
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
      if (!u) { setAuthLoading(false); setRole('guest'); return; }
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
          claims: token?.claims || {},
          roleDoc: roleSnap?.exists() ? (roleSnap.data() as any) : null,
          staffDoc: staffSnap?.exists() ? (staffSnap.data() as any) : null,
        });
        setPharmacyId(pharmacyId);
        if (ADMIN_ROLES.includes(r)) { setRole('owner'); setTab('admin'); }
        else if (PHARMACY_ROLES.includes(r) || pharmacyId) { setRole('pharmacy'); setTab('orders'); }
        else { setRole('applicant'); }
      } catch (e: any) { setAuthError(authErrMsg(e)); setRole('applicant'); }
      setAuthLoading(false);
    });
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live Firestore wiring — same collections as main Dawaya.
  useEffect(() => {
    if (!user || (role !== 'pharmacy' && role !== 'owner')) return;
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
    const mapOrder = (d: any): Order => ({ id: d.id, customer: d.patientName || 'عميل دوايا', phone: d.savedPhone || '', area: d.pharmacyName || '', distanceKm: 0,
      lines: (d.items || []).map(mapLine),
      status: mapRemoteOrderStatus(String(d.status || 'pending')), createdAt: d.time || '', minutesLeft: 4, rating: d.rating?.stars,
      rejectionReason: d.rejectionReason || d.cancelReason || '', returnReason: d.returnReason || '', deducted: d.deducted === true });
    const onErr = (e: any) => setSyncError('تعذر مزامنة الطلبات من Firestore: ' + String(e?.code || e?.message || e));
    // Bounded, pharmacy-scoped listeners only (see listenerBounds.ts):
    // everything still active + the last 180 days, each capped. Owner/admin
    // get no whole-collection order/Rx listener (private chat/Rx privacy;
    // rules deny it too) — without a pharmacyId there is nothing to listen to.
    const listenerUnsubs: Array<() => void> = [];
    let listenersDisposed = false;
    if (!pharmacyId) { setOrders([]); setThreads([]); }
    if (pharmacyId) {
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
          .map((d: any) => ({ id: d.id, customer: d.patientName || 'عميل دوايا', orderId: d.id, unread: d.status === 'waiting_pharmacist' ? 1 : 0, rx: true,
            messages: (d.messages || []).map((m: any) => ({ from: m.sender === 'pharmacist' ? 'pharmacy' : 'customer', text: m.text || '', time: m.time || '' })) }))
      );
      const attach = (
        key: string, qRef: any, sets: Map<string, Map<string, any>>,
        publish: () => void, fallbackQuery?: () => any
      ) => {
        if (listenersDisposed) return;
        listenerUnsubs.push(onSnapshot(qRef, (snap: any) => {
          if (listenersDisposed) return;
          const set = new Map<string, any>();
          snap.docs.forEach((x: any) => set.set(x.id, { id: x.id, ...x.data() }));
          sets.set(key, set);
          publish();
        }, (e: any) => {
          // Only a not-yet-deployed composite index falls back, to a capped
          // query in the same pharmacy scope. Permission errors stay denied.
          if (!listenersDisposed && fallbackQuery && isMissingIndexError(e)) attach(key, fallbackQuery(), sets, publish);
          else onErr(e);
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
      const patch = unitRulesMirrorPatch(publicUnitRules, privateUnitRules);
      if (patch) {
        void setDoc(doc(db, 'commercePharmacyPrivate', pharmacyId),
          { pharmacyId, unitRules: patch }, { mergeFields: ['pharmacyId', 'unitRules'] }).catch(onErr);
      }
    };
    let unsubInv = () => {};
    if (pharmacyId) unsubInv = onSnapshot(doc(db, 'commercePharmacyPrivate', pharmacyId), (snap) => {
      privateUnitRules = snap.exists() ? (snap.data()?.unitRules ?? null) : null;
      maybeRepairUnitRulesMirror();
      const inv: any = snap.data()?.inventories || {};
      const list: Item[] = Object.entries(inv).map(([medId, v]: any) => ({ id: medId, name: v.medName || medId, ingredient: v.ingredient || '', price: Number(v.boxPrice || v.price || 0),
        qty: Number(v.warehouseBoxes ?? v.qty ?? 0), barcode: v.barcode || '', rxOnly: !!v.rxOnly, lowAt: Number(v.minShelfBoxes ?? 3) }));
      if (list.length) { setItems(list); setPricesUploaded(true); }
    }, onErr);
    // P1: operating status is registry data, not device data. It lives on
    // commercePharmacies/{canonicalId} so the patient app and every device
    // of the pharmacy see the same open/busy/closed state. localStorage is
    // only a cache for first paint.
    let unsubProfile = () => {};
    if (pharmacyId) unsubProfile = onSnapshot(doc(db, 'commercePharmacies', pharmacyId), (snap) => {
      publicUnitRules = snap.exists() ? (snap.data()?.unitRules ?? null) : null;
      maybeRepairUnitRulesMirror();
      const remote = shouldApplyRemoteOperatingStatus(snap.data() as any, openStateChangedAt.current);
      if (remote) setOpenState(remote);
      const prepRemote = Number((snap.data() as any)?.prepMinutes);
      if (Number.isFinite(prepRemote) && prepRemote > 0) setPrep(prepRemote);
    }, onErr);
    return () => { unsubOrders(); unsubRx(); unsubInv(); unsubProfile(); };
  }, [user, role, pharmacyId]);
  useEffect(() => { save('dp-items', items); }, [items]);
  useEffect(() => {
    // One-time cleanup of private order/Rx copies older builds persisted.
    try {
      for (const k of ['dp-orders', 'dp-threads', 'dp-orders-v3', 'dp-threads-v3']) localStorage.removeItem(k);
    } catch { /* ignore */ }
  }, []);
  useEffect(() => { save('dp-discounts', discounts); }, [discounts]);
  useEffect(() => { save('dp-joins', joins); }, [joins]);
  useEffect(() => { save('dp-open', openState); }, [openState]);
  useEffect(() => { save('dp-logo', pharmacyLogo); }, [pharmacyLogo]);
  useEffect(() => { save('dp-retention', retention); }, [retention]);
  useEffect(() => { save('dp-link', linkMethod); }, [linkMethod]);
  useEffect(() => { save('dp-prices', pricesUploaded); }, [pricesUploaded]);

  const unread = threads.reduce((a, t) => a + t.unread, 0);
  const lowItems = items.filter((i) => i.qty <= i.lowAt);
  const toast = (m: string) => { setNotice(m); setTimeout(() => setNotice(''), 4200); };
  // Cloud-first: the UI flips only after Firestore confirms, and a failure
  // is shown honestly instead of claiming the pharmacy state changed.
  const updateOpenState = async (next: OperatingStatus) => {
    if (!pharmacyId) { toast('حسابك مش مربوط بصيدلية، فحالة التشغيل مش هتتزامن.'); return; }
    try {
      const patch = buildOperatingStatusPatch(next, prep, Date.now());
      await setDoc(doc(db, 'commercePharmacies', pharmacyId), patch, { merge: true });
      openStateChangedAt.current = patch.updatedAt;
      setOpenState(next);
      toast(next === 'open' ? 'الصيدلية مفتوحة وبتستقبل طلبات.' : next === 'busy' ? 'الصيدلية مشغولة — وقت تجهيز أطول باين للعميل.' : 'الاستقبال اتقفل مؤقتًا.');
    } catch (e: any) {
      toast('تعذر حفظ حالة التشغيل في السحابة، الحالة ما اتغيرتش. ' + String(e?.code || e?.message || ''));
    }
  };

  if (splash) return (
    <main className="splash">
      <img src="./brand/dawaya-icon.svg" alt="لوجو دوايا الأصلي" />
      <h1>دوايا <span>صيدليات</span></h1>
      <p>تطبيق الصيدليات الشريكة في دوايا</p><div className="splash-progress"><i /></div>
    </main>
  );

  if (authLoading) return <main className="splash"><img src="./brand/dawaya-icon.svg" alt="لوجو دوايا الأصلي" /><h1>دوايا <span>صيدليات</span></h1><p>بنجهز دوايا صيدليات</p><div className="splash-progress"><i /></div></main>;
  if (role === 'guest') return <Login authError={authError} setAuthError={setAuthError} />;
  if (role === 'applicant') return <JoinFlow user={user} onBack={async () => { await signOutEverywhere(); setAuthError(''); setRole('guest'); }} toast={toast} notice={notice} />;

  const tabs: { id: Tab; label: string; badge?: number }[] = [
    { id: 'orders', label: 'الطلبات', badge: orders.filter((o) => o.status === 'new' || o.status === 'seen').length },
    { id: 'messages', label: 'الرسائل والروشتات', badge: unread },
    { id: 'inventory', label: 'المخزون' },
    { id: 'discount', label: 'الخصم' },
    { id: 'reports', label: 'تقارير' },
    { id: 'account', label: 'الحساب' },
    ...(role === 'owner' ? [{ id: 'admin' as Tab, label: 'الإدارة العليا', badge: joins.filter((j) => j.state === 'pending').length }] : []),
  ];

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <img src="./brand/dawaya-icon.svg" alt="لوجو دوايا الأصلي" />
          {pharmacyLogo && <img className="ph-logo" src={pharmacyLogo} alt="لوجو الصيدلية" />}
          <div>
            <strong>دوايا <span className="word-pill">صيدليات</span></strong>
            <small>{user?.displayName || 'مصطفى محمد'}</small>
          </div>
        </div>
        <div className="top-actions">
          <button className="icon-btn" aria-label="التنبيهات" aria-expanded={showNotifs} onClick={() => setShowNotifs(!showNotifs)}>
            <UnslopIcon name="bell" size={19} />{(orders.filter((o) => o.status === 'new' || o.status === 'seen').length + unread + lowItems.length) > 0 &&
              <em>{orders.filter((o) => o.status === 'new' || o.status === 'seen').length + unread + lowItems.length}</em>}
          </button>
          {role === 'owner' && <button className="admin-pill" onClick={() => setTab(tab === 'admin' ? 'orders' : 'admin')}>{tab === 'admin' ? 'رجوع' : <><UnslopIcon name="lock" size={15} /> إدارة دوايا</>}</button>}
          <span className="avatar-m" aria-hidden="true">{(user?.displayName || 'M').trim().charAt(0).toUpperCase()}</span><button className="ghost" onClick={async () => { await signOutEverywhere(); setAuthError(''); setRole('guest'); }}>خروج</button>
        </div>
      </header>

      
      <button className="open-bar" onClick={() => void updateOpenState(openState === 'open' ? 'closed' : 'open')}><span className={openState !== 'closed' ? 'pulse-dot' : 'pulse-dot off'} />{openState === 'open' ? 'مفتوحة — بيستقبل طلبات' : openState === 'busy' ? 'مشغولة — وقت تجهيز أطول' : 'مغلقة مؤقتًا'}</button>
      {notice && <div className="toast" role="status">{notice}</div>}

      {showNotifs && (
        <section className="notif-panel card">
          <div className="row between"><h2>التنبيهات</h2><button className="ghost" onClick={() => setShowNotifs(false)}>إغلاق</button></div>
          <ul>
            {orders.filter((o) => o.status === 'new' || o.status === 'seen').map((o) => <li key={o.id}>طلب جديد {o.id} من {o.customer} — فاضل {o.minutesLeft} دقائق للقبول قبل التحويل التلقائي.</li>)}
            {threads.filter((t) => t.unread).map((t) => <li key={t.id}>{t.unread} رسالة جديدة من {t.customer} ({t.orderId}).</li>)}
            {lowItems.map((i) => <li key={i.id}>صنف قرب يخلص: {i.name} — فاضل {i.qty}.</li>)}
            {!orders.some((o) => o.status === 'new' || o.status === 'seen') && !unread && !lowItems.length && <li>مفيش تنبيهات جديدة.</li>}
          </ul>
        </section>
      )}

      <nav className="tabs" aria-label="أقسام التطبيق">
        {tabs.map((t) => (
          <button key={t.id} className={tab === t.id ? 'active' : ''} aria-current={tab === t.id ? 'page' : undefined} onClick={() => setTab(t.id)}>
            {t.label}{!!t.badge && <em>{t.badge}</em>}
          </button>
        ))}
      </nav>

      <main className="content">
        {tab === 'orders' && <Orders orders={orders} items={items} pharmacyId={pharmacyId} openState={openState} setOpenState={(v: OperatingStatus) => void updateOpenState(v)} prep={prep} toast={toast} goMessages={() => setTab('messages')} />}
        {tab === 'messages' && <Messages threads={threads} setThreads={setThreads} retention={retention} toast={toast} orders={orders} setOrders={setOrders} />}
        {tab === 'inventory' && <Inventory items={items} setItems={setItems} toast={toast} pricesUploaded={pricesUploaded} setPricesUploaded={setPricesUploaded} />}
        {tab === 'discount' && <Discounts discounts={discounts} setDiscounts={setDiscounts} toast={toast} />}
        {tab === 'reports' && <Reports orders={orders} items={items} />}
        {tab === 'account' && (
          <Account
            logo={pharmacyLogo} setLogo={setPharmacyLogo} retention={retention} setRetention={setRetention}
            linkMethod={linkMethod} setLinkMethod={setLinkMethod} prep={prep} setPrep={setPrep} toast={toast} pharmacyId={pharmacyId}
          />
        )}
        {tab === 'admin' && role === 'owner' && <Admin joins={joins} setJoins={setJoins} orders={orders} toast={toast} />}
      </main>

      <nav className="bottom-nav" aria-label="تنقل سفلي">
        {tabs.slice(0, 6).map((t) => (
          <button key={t.id} className={tab === t.id ? 'active' : ''} aria-current={tab === t.id ? 'page' : undefined} onClick={() => setTab(t.id)}>
            <span className="nav-icon"><UnslopIcon name={{orders:'clipboard',messages:'chat',inventory:'package',discount:'tag',reports:'chart',account:'user',admin:'shield'}[t.id]} size={20} /></span>
            <span>{{orders:'الطلبات',messages:'الرسائل',inventory:'المخزون',discount:'الخصم',reports:'تقارير',account:'الحساب',admin:'الإدارة'}[t.id]}</span>{!!t.badge && <em>{t.badge}</em>}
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
          <p className="login-note">نسخة 2026-12-16-1835 • </p><p className="login-note">نفس حسابك في دوايا — من غير كلمة سر جديدة، ومن غير تسجيل من أول وجديد.</p>
          <div className="login-features">
            <div><UnslopIcon name="bell" size={20} /><b>تنبيه فوري بكل طلب</b></div>
            <div><UnslopIcon name="chat" size={20} /><b>شات وروشتات وبدائل</b></div>
            <div><UnslopIcon name="shield" size={20} /><b>موافقة الإدارة بس</b></div>
          </div>
        </div>
        <div className="phone-preview float-a" aria-hidden="true">
          <div className="phone-head"><img src="./brand/dawaya-icon.svg" alt="" /><div><b>داشبورد صيدليتك</b><small><i className="pulse-dot" /> بيستقبل طلبات دلوقتي</small></div><span className="verified-pill">G موثق</span></div>
          <div className="phone-tiles"><div><strong>0</strong><span>طلبات النهاردة</span><small>لسه مفيش طلبات شغالة</small></div><div><strong>٠ ج.م</strong><span>إيراد اليوم</span></div><div><strong>—</strong><span>متوسط الطلب</span></div></div>
          <div className="phone-order"><div className="row between"><b>طلب جديد — مستني قرارك</b><span className="pill warn">دلوقتي</span></div>
          <p>معاه روشتة · الدفع كاش عند الاستلام</p><div className="phone-progress"><i /></div>
          <div className="row"><button className="primary grow">اقبل وابدأ التجهيز</button><button className="danger-btn">ارفض</button></div></div>
          <p className="phone-chat">العميل بيكلمك جوه الطلب نفسه، والبديل والتسعير بيوصلوه على طول.</p>
          <small className="phone-caption">معاينة حية لشكل الداشبورد بعد تسجيل الدخول</small>
          <span className="float-chip chip-a"><UnslopIcon name="bell" size={15} /> طلب جديد وصل صيدليتك</span>
          <span className="float-chip chip-b"><UnslopIcon name="check" size={15} /> الروشتة اتسعّرت واتبعتت للعميل</span>
        </div>
      </section>
    </main>
  );
}
function JoinFlow({ onBack, toast, notice, user }: { onBack: () => void; toast: (m: string) => void; notice: string; user?: User | null }) {
  const [sent, setSent] = useState(false);
  const [form, setForm] = useState({ pharmacy: '', owner: '', phone: '', licence: '', area: '' });
  return (
    <main className="login">
      <section className="login-card wide">
        <img className="login-logo small" src="./brand/dawaya-icon.svg" alt="لوجو دوايا الأصلي" />
        <h1>طلب انضمام صيدلية</h1>
        {user && <p className="muted">مسجل بـ {user.email} — حسابك لسه من غير دور صيدلية، قدم الطلب وصاحب المنصة يوافق.</p>}
        {notice && <div className="toast">{notice}</div>}
        {!sent ? (
          <form onSubmit={(e) => { e.preventDefault(); setSent(true); toast('اتقدم طلب الانضمام، وهو قيد مراجعة صاحب المنصة.'); }}>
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
            <label htmlFor="join-licence-image">صورة الرخصة<input id="join-licence-image" type="file" accept="image/*" /></label>
            <button className="primary" type="submit">تقديم طلب الانضمام</button>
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
let catalogueCache: Promise<CatalogueEntry[]> | null = null;
function loadCatalogue(): Promise<CatalogueEntry[]> {
  if (!catalogueCache) {
    catalogueCache = fetch('https://dawaya.online/data/dawaya_medicines_search_index.json')
      .then((r) => (r.ok ? r.json() : []))
      .then((raw) => parseCatalogue(raw))
      .catch(() => { catalogueCache = null; return [] as CatalogueEntry[]; });
  }
  return catalogueCache;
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

function Orders({ orders, items, openState, setOpenState, prep, toast, goMessages, pharmacyId }: {
  orders: Order[]; items: Item[]; pharmacyId?: string;
  openState: string; setOpenState: (s: 'open'|'busy'|'closed') => void; prep: number; toast: (m: string) => void; goMessages: () => void;
}) {
  const total = (o: Order) => o.lines.reduce((a, l) => a + l.price * l.qty, 0);
  const [busyOrderId, setBusyOrderId] = useState('');
  // Per-order, per-line decisions: available / unavailable / alternative.
  const [choices, setChoices] = useState<Record<string, Record<number, LineChoice>>>({});
  const [reasonSheet, setReasonSheet] = useState<{ kind: ReasonKind; order: Order } | null>(null);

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
    await run(o, () => runOrderAction(o.id, 'accepted', pharmacyId || '', { decisions }));
  };

  const progress = (o: Order, status: 'preparing' | 'delivery' | 'delivered') =>
    run(o, () => runOrderAction(o.id, status, pharmacyId || ''));

  const confirmReason = async (reason: string) => {
    if (!reasonSheet) return;
    const { kind, order } = reasonSheet;
    const action = kind === 'reject' ? 'rejected' : kind;
    const ok = await run(order, () => runOrderAction(order.id, action, pharmacyId || '', { reason }));
    if (ok) setReasonSheet(null);
  };

  return (
    <section>
      <div className="row between wrap">
        <h2>الطلبات {openState === 'closed' && <span className="pill danger">الاستقبال مقفول — الصيدلية مخفية/مقفولة عند العميل</span>}
          {openState === 'busy' && <span className="pill warn">مشغول — وقت تجهيز أطول باين للعميل</span>}</h2>

      </div>
      <div className="kpis">
        <div><i className="kpi-icon"><UnslopIcon name="bell" size={20} /></i><strong>{orders.filter((o) => o.status === 'new' || o.status === 'seen').length}</strong><span>طلبات جديدة مستنية</span><small>مفيش حاجة مستنية</small></div>
        <div><i className="kpi-icon"><UnslopIcon name="clipboard" size={20} /></i><strong>{orders.length}</strong><span>طلبات النهاردة</span><small>لسه مفيش طلبات شغالة</small></div>
        <div><i className="kpi-icon"><UnslopIcon name="chart" size={20} /></i><strong>{egp(orders.filter((o) => o.status === 'delivered').reduce((a, o) => a + total(o), 0))}</strong><span>إيراد النهاردة</span><small>0 طلب اتسلم</small></div>
        <div><i className="kpi-icon"><UnslopIcon name="calc" size={20} /></i><strong>{orders.some((o) => o.status === 'delivered') ? egp(Math.round(orders.filter((o) => o.status === 'delivered').reduce((a, o) => a + total(o), 0) / Math.max(1, orders.filter((o) => o.status === 'delivered').length))) : '—'}</strong><span>متوسط قيمة الطلب</span><small>من تسليمات النهاردة</small></div>
      </div>
      <section className="card operating-card">
        <h3>حالة التشغيل دلوقتي</h3><p className="muted">دي اللي العميل شايفها قبل ما يطلب، فتوقعاته تبقى صح من الأول.</p>
        <div className="op-options">
          {([['open','مفتوحة','بيستقبل طلبات عادي'],['busy','مشغولة','وقت تجهيز أطول باين للعميل'],['closed','مغلقة مؤقتًا','مخفية/مقفولة عند العميل']] as const).map(([v,l,d]) => (
            <button key={v} className={openState === v ? 'active' : ''} onClick={() => setOpenState(v)}><UnslopIcon name={v === 'open' ? 'check' : v === 'busy' ? 'activity' : 'lock'} size={18} /><b>{l}</b><small>{d}</small></button>
          ))}
        </div>
        <p className="muted">وقت التجهيز المعلن: {prep} دقيقة</p>
      </section>
      {orders.length===0 && <div className="card empty-state"><h3>لسه مفيش طلبات</h3><p className="muted">أول طلب يوصل صيدليتك هيظهر هنا، وهيوصلك تنبيه فوري.</p></div>}
      <div className="grid">
        {orders.map((o) => {
          const busy = busyOrderId === o.id;
          const picked = orderChoices(o);
          const partial = isPartialDecision(picked);
          return (
          <article className="card order" key={o.id}>
            <div className="row between"><strong>{o.id} · {o.customer}</strong>
              <span className={`pill${o.status === 'awaiting_customer' ? ' warn' : o.status === 'returned' || o.status === 'partial_return' ? ' danger' : ''}`}>{statusLabel[o.status]}</span></div>
            <p className="muted">{o.area} · {o.distanceKm} كم · وصول تقديري {eta(o.distanceKm)} · {o.createdAt}
              {(o.status === 'new' || o.status === 'seen') && <> · <b>فاضل {o.minutesLeft} دقائق للقبول</b> وبعدها يتحول تلقائيًا وتوصل إنذار للإدارة</>}</p>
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
                  {canDecideLines(o.status) && (
                    <>
                      <div className="line-decisions" role="group" aria-label={`حالة ${l.name}`}>
                        {([['available', 'متوفر'], ['unavailable', 'غير متوفر'], ['alternative', 'اقتراح بديل']] as const).map(([v, label]) => (
                          <button key={v} type="button" disabled={busy}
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
            <p><strong>الإجمالي: {egp(total(o))}</strong>{o.discount && <> · كود {o.discount}</>}{o.rating && <> · تقييم العميل {o.rating} / 5</>}</p>
            {o.rx && <p className="pill warn">روشتة + بطاقة: {o.verified === 'approved' ? 'اتحقق والاسم مطابق' : o.verified === 'rejected' ? 'اترفض التحقق' : 'مستني تحقق صاحب الصيدلية من تطابق الاسم'}</p>}
            {o.status === 'awaiting_customer' &&
              <p className="pill warn">مستني موافقة العميل على البديل — البديل مش هيتخصم من المخزون غير بعد موافقته على موقع دوايا.</p>}
            {(o.status === 'rejected' || o.status === 'cancelled') && o.rejectionReason &&
              <p className="pill danger">سبب الرفض/الإلغاء: {o.rejectionReason}</p>}
            {(o.status === 'returned' || o.status === 'partial_return') &&
              <p className="pill danger">{statusLabel[o.status]}{o.returnReason ? ` — السبب: ${o.returnReason}` : ''}</p>}
            <div className="row wrap">
              {canDecideLines(o.status) && <>
                <button className="primary" disabled={busy} onClick={() => accept(o)}>
                  {busy ? 'بيتنفذ…' : partial ? 'إرسال القرار للعميل' : 'قبول وخصم من المخزون'}</button>
                <button className="danger-btn" disabled={busy}
                  onClick={() => setReasonSheet({ kind: 'reject', order: o })}>رفض بسبب</button>
              </>}
              {o.status === 'awaiting_customer' &&
                <button className="danger-btn" disabled={busy}
                  onClick={() => setReasonSheet({ kind: 'cancel', order: o })}>إلغاء الطلب بسبب</button>}
              {o.status === 'accepted' && <button className="primary" disabled={busy} onClick={() => progress(o, 'preparing')}>ابدأ التجهيز</button>}
              {o.status === 'preparing' && <button className="primary" disabled={busy} onClick={() => progress(o, 'delivery')}>طلع للتوصيل</button>}
              {o.status === 'delivery' && <button className="primary" disabled={busy} onClick={() => progress(o, 'delivered')}>اتسلم</button>}
              {canReturn(o.status) &&
                <button className="danger-btn" disabled={busy}
                  onClick={() => setReasonSheet({ kind: 'return', order: o })}>مرتجع / العميل لم يستلم</button>}
              <button onClick={goMessages}>الشات والروشتة</button>
              {o.status === 'delivered' && <button onClick={() => toast('إعادة طلب بضغطة: اتعمل طلب جديد بأسعار وتوفر النهاردة.')}>إعادة طلب بضغطة</button>}
            </div>
            <ol className="timeline"><li>وصل الطلب</li><li>قبول/رفض/بديل</li><li>تجهيز</li><li>توصيل</li><li>تسليم وتقييم</li></ol>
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
    </section>
  );
}

function Messages({ threads, setThreads, retention, toast, orders, setOrders }: {
  threads: Thread[]; setThreads: (t: Thread[]) => void; retention: number; toast: (m: string) => void;
  orders: Order[]; setOrders: (o: Order[]) => void;
}) {
  const [active, setActive] = useState(threads[0]?.id || '');
  const [text, setText] = useState('');
  const [filter, setFilter] = useState('all');
  const [lastSent, setLastSent] = useState(0);
  const thread = threads.find((t) => t.id === active);
  const shown = threads.filter((t) => filter === 'all' || (filter === 'unread' && t.unread) || (filter === 'rx' && t.rx) || (filter === 'admin' && t.customer === 'إدارة دوايا'));
  const send = (value = text) => {
    if (!value.trim() || !thread) return;
    if (Date.now() - lastSent < 3000) return toast('استنى ثواني بين كل رسالة، ده حد ضد السبام.');
    setLastSent(Date.now());
    setThreads(threads.map((t) => t.id === thread.id ? { ...t, unread: 0, messages: [...t.messages, { from: 'pharmacy', text: value, time: 'دلوقتي' }] } : t));
    setText('');
  };
  const verify = (state: 'approved' | 'rejected') => {
    setOrders(orders.map((o) => o.id === thread?.orderId ? { ...o, verified: state } : o));
    toast(state === 'approved' ? 'اتحقق: الاسم على الروشتة نفس اسم صاحب البطاقة، تقدر تقبل الطلب.' : 'اترفض التحقق، والعميل يقدر يرفع صور صحيحة من جديد.');
  };
  return (
    <section>
      <h2>الرسائل والروشتات</h2>
      <p className="muted">كل شات خاص بين العميل وصيدليته بس، ومحدش تاني يشوفه — ولا صيدلية تانية ولا الإدارة. الصور والرسائل بتتحذف تلقائيًا بعد {retention} ساعة.</p>
      <div className="row wrap">
        {[['all', 'الكل'], ['unread', 'غير مقروء'], ['rx', 'روشتات'], ['admin', 'رسائل الإدارة']].map(([v, l]) =>
          <button key={v} className={filter === v ? 'primary' : ''} onClick={() => setFilter(v)}>{l}</button>)}
      </div>
      <div className="messages-layout">
        <aside className="card">{shown.length===0 && <p className="muted">لسه مفيش رسائل ولا روشتات.</p>}
          {shown.map((t) => (
            <button key={t.id} className={`thread ${active === t.id ? 'active' : ''}`}
              onClick={() => { setActive(t.id); setThreads(threads.map((x) => x.id === t.id ? { ...x, unread: 0 } : x)); }}>
              <strong>{t.customer}</strong><small>{t.orderId}{t.rx ? ' · روشتة' : ''}</small>
              <span>{t.messages[t.messages.length - 1]?.text}</span>{!!t.unread && <em>{t.unread}</em>}
            </button>
          ))}
        </aside>
        {thread && (
          <article className="card chat">
            <h3>{thread.customer} — {thread.orderId}</h3>
            {thread.rx && (
              <div className="rx-box">
                <div className="rx-img">صورة الروشتة<br /><small>تتحذف بعد {retention} ساعة</small></div>
                <div className="rx-img">صورة البطاقة<br /><small>للتحقق من تطابق الاسم</small></div>
                <div className="row wrap">
                  <button className="primary" onClick={() => verify('approved')}>الاسم مطابق — اعتماد</button>
                  <button className="danger-btn" onClick={() => verify('rejected')}>رفض بسبب</button>
                </div>
              </div>
            )}
            <div className="bubbles">
              {thread.messages.map((m, i) => <p key={i} className={`bubble ${m.from}`}><b>{m.from === 'pharmacy' ? 'الصيدلية' : m.from === 'admin' ? 'الإدارة' : 'العميل'}:</b> {m.text} <small>{m.time}</small></p>)}
            </div>
            <div className="row wrap">
              {['طلبك بيتجهز دلوقتي.', 'البديل نفس المادة الفعالة، توافق؟', 'الدليفري طلع وفي الطريق.'].map((q) =>
                <button key={q} onClick={() => send(q)}>{q}</button>)}
            </div>
            <div className="row">
              <input value={text} aria-label="ردك على العميل" onChange={(e) => setText(e.target.value)} placeholder="اكتب ردك… (حد ضد السبام: رسالة كل 3 ثواني)" />
              <button className="primary" onClick={() => send()}>إرسال</button>
            </div>
          </article>
        )}
      </div>
    </section>
  );
}

function Inventory({ items, setItems, toast, pricesUploaded, setPricesUploaded }: {
  items: Item[]; setItems: (i: Item[]) => void; toast: (m: string) => void;
  pricesUploaded: boolean; setPricesUploaded: (b: boolean) => void;
}) {
  const [query, setQuery] = useState('');
  const [sheet, setSheet] = useState('');
  const [preview, setPreview] = useState<Item[] | null>(null);
  const [cart, setCart] = useState<{ id: string; qty: number }[]>([]);
  const [waitlist, setWaitlist] = useState<string[]>(() => load('dp-waitlist', []));
  const shown = items.filter((i) => `${i.name} ${i.ingredient} ${i.barcode}`.includes(query.trim()));
  const alternativeFor = (item: Item) => items.find((i) => i.id !== item.id && i.ingredient === item.ingredient && i.qty > 0);

  const parseSheet = (raw: string) => {
    const lines = raw.trim().split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) return toast('الشيت فاضي أو ناقص صفوف.');
    const sep = lines[0].includes('\t') ? '\t' : ',';
    const rows = lines.slice(1).map((line, idx) => {
      const [name = '', ingredient = '', price = '0', qty = '0'] = line.split(sep).map((s) => s.trim());
      const existing = items.find((i) => i.name === name);
      return {
        id: existing?.id || `sheet-${Date.now()}-${idx}`, name, ingredient,
        price: Number(price) || 0, qty: Number(qty) || 0,
        barcode: existing?.barcode || '', rxOnly: existing?.rxOnly || false, lowAt: existing?.lowAt || 5,
      } satisfies Item;
    }).filter((r) => r.name);
    setPreview(rows);
    toast(`اتقرأ الشيت لوحده: ${rows.length} صنف في المعاينة قبل التطبيق.`);
  };
  const applySheet = () => {
    if (!preview) return;
    const merged = [...items];
    preview.forEach((row) => {
      const idx = merged.findIndex((i) => i.id === row.id || i.name === row.name);
      if (idx >= 0) merged[idx] = { ...merged[idx], ...row }; else merged.push(row);
    });
    setItems(merged); setPreview(null); setPricesUploaded(true);
    toast('اتطبقت أسعار وكميات الشيت، وبقت ظاهرة للعميل بسعر صيدليتك.');
  };
  const addToCart = (item: Item) => {
    if (pricesUploaded && item.qty <= 0) return toast('غير متوفر في الصيدلية دي، جرّب البديل بنفس المادة الفعالة.');
    if (item.rxOnly) toast('دواء بروشتة: العميل لازم يرفع الروشتة والبطاقة ويتحقق صاحب الصيدلية قبل القبول.');
    setCart((c) => {
      const found = c.find((x) => x.id === item.id);
      const nextQty = (found?.qty || 0) + 1;
      if (pricesUploaded && nextQty > item.qty) { toast(`المتاح ${item.qty} بس.`); return c; }
      return found ? c.map((x) => x.id === item.id ? { ...x, qty: nextQty } : x) : [...c, { id: item.id, qty: 1 }];
    });
  };

  return (
    <section>
      <div className="row between wrap">
        <h2>المخزون {items.length} صنف</h2>
        <label className="switch"><input type="checkbox" checked={pricesUploaded} onChange={(e) => setPricesUploaded(e.target.checked)} /> الصيدلية رفعت أسعارها</label>
      </div>
      <p className="muted">{pricesUploaded
        ? 'العميل يشوف الدواء بسعر صيدليتك، وغير الموجود يظهر «غير متوفر» ويتقترح بديله.'
        : 'لسه ما رفعتش أسعار: الدواء يظهر عادي والعميل يقدر يطلب، والسعر يتأكد من الصيدلية عند القبول.'}</p>

      <article className="card">
        <h3>جرد ذكي AI — شيت Excel / CSV</h3>
        <p className="muted">ارفع ملف أو الصق جدول بالأعمدة: الاسم، المادة الفعالة، السعر، الكمية. الموقع يقرأه لوحده ويعرض معاينة قبل التطبيق.</p>
        <input type="file" accept=".csv,.tsv,.txt" aria-label="رفع شيت الجرد Excel أو CSV" onChange={async (e) => {
          const file = e.target.files?.[0]; if (!file) return;
          const raw = await file.text(); setSheet(raw); parseSheet(raw);
        }} />
        <textarea rows={5} aria-label="لصق جدول الجرد: الاسم، المادة الفعالة، السعر، الكمية" placeholder="الاسم,المادة الفعالة,السعر,الكمية" value={sheet} onChange={(e) => setSheet(e.target.value)} />
        <div className="row wrap"><button className="primary" onClick={() => parseSheet(sheet)}>قراءة الشيت ومعاينة</button>
          {preview && <button className="primary" onClick={applySheet}>تطبيق الأسعار والكميات</button>}</div>
        {preview && <table><thead><tr><th>الدواء</th><th>المادة</th><th>السعر</th><th>الكمية</th><th>الحالة</th></tr></thead>
          <tbody>{preview.map((r) => <tr key={r.id}><td>{r.name}</td><td>{r.ingredient}</td><td>{egp(r.price)}</td><td>{r.qty}</td>
            <td>{items.some((i) => i.name === r.name) ? 'تحديث' : 'جديد'}</td></tr>)}</tbody></table>}
      </article>

      <div className="row wrap">
        <input className="grow" type="search" aria-label="بحث في المخزون بالاسم أو المادة الفعالة أو الباركود" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="بحث بالاسم أو المادة الفعالة أو الباركود…" />
        <button onClick={() => toast('مسح الباركود بالكاميرا ييجي مع تطبيق Capacitor، والإدخال اليدوي شغال هنا.')}>مسح باركود</button>
      </div>

      {shown.length===0 && <div className="card empty-state"><h3>المخزون فاضي</h3><p className="muted">ارفع شيت الجرد أو ضيف أصنافك، وهتظهر هنا بأسعارك وكمياتك.</p></div>}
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
                <button className="primary" disabled={unavailable} onClick={() => addToCart(item)}>إضافة لعربة العميل</button>
                {unavailable && alt && <button className="primary" onClick={() => { addToCart(alt); toast('اتضاف البديل بموافقة صريحة، من غير تبديل صامت.'); }}>اطلب البديل</button>}
                {unavailable && <button onClick={() => { const w = [...new Set([...waitlist, item.id])]; setWaitlist(w); save('dp-waitlist', w); toast('هنعلّم العميل أول ما الدواء يرجع متوفر.'); }}>أعلمني عند التوفر</button>}
                <button onClick={() => setItems(items.map((i) => i.id === item.id ? { ...i, rxOnly: !i.rxOnly } : i))}>
                  {item.rxOnly ? 'إلغاء شرط الروشتة' : 'تعليم: بروشتة + بطاقة'}</button>
                <label>حد تنبيه النفاد <input type="number" min={0} value={item.lowAt} style={{ width: 64 }}
                  onChange={(e) => setItems(items.map((i) => i.id === item.id ? { ...i, lowAt: Number(e.target.value) || 0 } : i))} /></label>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function Discounts({ discounts, setDiscounts, toast }: { discounts: Discount[]; setDiscounts: (d: Discount[]) => void; toast: (m: string) => void }) {
  const [form, setForm] = useState({ code: '', pct: 10, min: 500, maxUses: 50, expires: '2027-12-31', target: '' });
  return (
    <section>
      <h2>أكواد الخصم</h2>
      <p className="muted">كل صيدلية تعمل أكوادها، وتقدر تبعت كود لعميل دائم بعينه يشتغل على حسابه هو بس.</p>
      <form className="card form-grid" onSubmit={(e) => {
        e.preventDefault();
        if (!form.code.trim()) return;
        setDiscounts([{ ...form, code: form.code.trim().toUpperCase(), used: 0, active: true, target: form.target || undefined }, ...discounts]);
        toast(`اتعمل كود ${form.code.toUpperCase()} خصم ${form.pct}% على طلبات فوق ${egp(form.min)}.`);
        setForm({ ...form, code: '' });
      }}>
        <label>الكود<input required value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="اكتب الكود" /></label>
        <label>نسبة الخصم %<input type="number" min={1} max={90} value={form.pct} onChange={(e) => setForm({ ...form, pct: Number(e.target.value) })} /></label>
        <label>حد أدنى للطلب<input type="number" min={0} value={form.min} onChange={(e) => setForm({ ...form, min: Number(e.target.value) })} /></label>
        <label>أقصى استخدام<input type="number" min={1} value={form.maxUses} onChange={(e) => setForm({ ...form, maxUses: Number(e.target.value) })} /></label>
        <label>ينتهي في<input type="date" value={form.expires} onChange={(e) => setForm({ ...form, expires: e.target.value })} /></label>
        <label>لعميل معين (اختياري)<select value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value })}>
          <option value="">كل العملاء</option>{loyal.map((c) => <option key={c.name}>{c.name}</option>)}</select></label>
        <button className="primary" type="submit">إنشاء الكود</button>
      </form>
      {discounts.length===0 && <div className="card empty-state"><h3>لسه مفيش أكواد خصم</h3><p className="muted">اعمل أول كود من النموذج اللي فوق.</p></div>}
      <div className="grid">
        {discounts.map((d) => (
          <article className="card" key={d.code}>
            <div className="row between"><strong>{d.code}</strong><span className="pill">{d.active ? 'شغال' : 'موقوف'}</span></div>
            <p>خصم {d.pct}% فوق {egp(d.min)} · اتستخدم {d.used}/{d.maxUses} · ينتهي {d.expires}{d.target ? ` · لعميل: ${d.target} بس` : ''}</p>
            <button onClick={() => setDiscounts(discounts.map((x) => x.code === d.code ? { ...x, active: !x.active } : x))}>{d.active ? 'إيقاف' : 'تشغيل'}</button>
          </article>
        ))}
      </div>
      <article className="card">
        <h3>العملاء الدائمون</h3>{loyal.length===0 && <p className="muted">لسه مفيش عملاء دائمون. هيظهروا هنا بعد أول طلبات متسلمة من صيدليتك.</p>}
        <table><thead><tr><th>العميل</th><th>طلبات</th><th>إجمالي الشراء</th><th>آخر طلب</th><th></th></tr></thead>
          <tbody>{loyal.map((c) => <tr key={c.name}><td>{c.name}</td><td>{c.orders}</td><td>{egp(c.spend)}</td><td>{c.last}</td>
            <td><button onClick={() => toast(`اتبعت كود خصم مخصص لـ ${c.name} في الشات، ويشتغل على حسابه بس.`)}>ابعت كود مخصص</button></td></tr>)}</tbody></table>
      </article>
    </section>
  );
}

function Reports({ orders, items }: { orders: Order[]; items: Item[] }) {
  const delivered = orders.filter((o) => o.status === 'delivered');
  const sales = delivered.reduce((a, o) => a + o.lines.reduce((x, l) => x + l.price * l.qty, 0), 0);
  const ratings = orders.filter((o) => o.rating).map((o) => o.rating!);
  const days = [0,0,0,0,0,0,0];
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
        <div className="bars">{days.map((d, i) => <div key={i}><i style={{ height: `${d}%` }} /><span>{['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'][i]}</span></div>)}</div>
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

function Account({ logo, setLogo, retention, setRetention, linkMethod, setLinkMethod, prep, setPrep, toast, pharmacyId }: {
  logo: string; setLogo: (s: string) => void; retention: 12 | 24; setRetention: (n: 12 | 24) => void;
  linkMethod: string; setLinkMethod: (s: string) => void; prep: number; setPrep: (n: number) => void; toast: (m: string) => void; pharmacyId?: string;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const uploadLogo = (file: File) => {
    const img = new Image();
    img.onload = () => {
      const size = Math.min(256, img.width, img.height);
      const canvas = document.createElement('canvas'); canvas.width = size; canvas.height = size;
      canvas.getContext('2d')?.drawImage(img, 0, 0, size, size);
      setLogo(canvas.toDataURL('image/webp', 0.82));
      toast('اترفع لوجو الصيدلية واتضغط تلقائيًا قبل الحفظ، فحجمه صغير ومش هيزود التكلفة.');
    };
    img.src = URL.createObjectURL(file);
  };
  return (
    <section>
      <h2>الحساب والإعدادات</h2>
      <div className="grid">
        <article className="card">
          <h3>لوجو الصيدلية</h3>
          <div className="row">{logo ? <img className="big-logo" src={logo} alt="لوجو الصيدلية" /> : <span className="muted">لسه مفيش لوجو مرفوع.</span>}
            <div className="row wrap">
              <button className="primary" onClick={() => fileRef.current?.click()}>رفع اللوجو</button>
              {logo && <button onClick={() => setLogo('')}>حذف</button>}
            </div></div>
          <input ref={fileRef} hidden type="file" accept="image/*" aria-label="رفع لوجو الصيدلية" onChange={(e) => e.target.files?.[0] && uploadLogo(e.target.files[0])} />
          <p className="muted">الصورة تتضغط وتتصغر تلقائيًا (أقصى 256×256) وتظهر في الهيدر وبطاقة الصيدلية.</p>
        </article>

        <article className="card">
          <h3>تشغيل الصيدلية</h3>
          <label>وقت التجهيز المعلن (دقيقة)<input type="number" min={5} value={prep} onChange={(e) => setPrep(Number(e.target.value) || 20)} /></label>
          <label>ساعات العمل<input defaultValue="09:00 – 23:00" /></label>
          <label>حد أدنى للطلب (ج.م)<input type="number" defaultValue={100} /></label>
          <label>رسوم التوصيل (ج.م)<input type="number" defaultValue={25} /></label>
          <p className="muted">ساعات العمل تفتح وتقفل الاستقبال لوحدها، مع تجاوز يدوي مؤقت من الهيدر.</p>
        </article>

        <article className="card">
          <h3>خصوصية الروشتات والمحادثات</h3>
          <label>حذف تلقائي بعد
            <select value={retention} onChange={(e) => setRetention(Number(e.target.value) as 12 | 24)}>
              <option value={12}>12 ساعة</option><option value={24}>24 ساعة</option>
            </select></label>
          <p className="muted">صور الروشتة والبطاقة والرسائل ما تتخزنش عندنا على طول، وكل شات خاص بين العميل وصيدليته بس.</p>
        </article>
      </div>

      <article className="card">
        <h3>ربط سيستم الصيدلية — كل طرق الربط</h3>
        <p className="muted">الهدف: نفس الكمية على كمبيوتر الصيدلية وعندنا بالمزامنة، والخصم التلقائي عند قبول الطلب يوصل لسيستمهم ويرجع عند الرفض.</p>
        <div className="grid">
          {linkMethods.map((m) => (
            <button key={m.id} className={`link-method ${linkMethod === m.id ? 'active' : ''}`} onClick={() => setLinkMethod(m.id)}>
              <strong>{m.name}</strong><span>سرعة المزامنة: {m.speed}</span><span>المطلوب: {m.need}</span><small>{m.desc}</small>
            </button>
          ))}
        </div>
        <LinkSettings pharmacyId={pharmacyId} linkMethod={linkMethod} toast={toast} />
      </article>

      <article className="card">
        <h3>التطبيق والربط — Capacitor</h3>
        <ul>
          <li>دوايا صيدليات تطبيق موبايل Capacitor من نفس كود الويب، زي دوايا الأساسي.</li>
          <li>أي تحديث في الموقع/الكود يوصل للتطبيق بعد المزامنة، ونسخة متجر جديدة للتغييرات الأصلية بس (أيقونة، صلاحيات، Push، كاميرا).</li>
          <li>التطبيقان متوصلين على نفس Firebase والحساب والأدوار والطلبات والشات.</li>
          <li>إشعارات Push للطلبات والرسائل عبر Firebase Cloud Messaging في الإنتاج.</li>
          <li>نسخة Android القابلة للتنزيل بتتبني وتتوقع بمفتاح صاحب المنصة على جهاز عليه Android Studio.</li>
        </ul>
      </article>
    </section>
  );
}

// ---- Pharmacy-system linking: per-pharmacy API/Webhook settings ----
// Settings + key HASH are stored in commercePharmacyPrivate/{pharmacyId}.linking
// (same private doc as inventory). The plaintext API key is shown once at
// generation and never stored. Connection test calls the pharmacy system's
// own /health (and webhook ping) directly from the browser.
async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function newApiKey(): string {
  const bytes = new Uint8Array(24); crypto.getRandomValues(bytes);
  return 'dwk_' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function LinkSettings({ pharmacyId, linkMethod, toast }: { pharmacyId?: string; linkMethod: string; toast: (m: string) => void }) {
  const [apiBaseUrl, setApiBaseUrl] = useState(() => load('dp-link-api', ''));
  const [webhookUrl, setWebhookUrl] = useState(() => load('dp-link-webhook', ''));
  const [keyLast4, setKeyLast4] = useState(() => load('dp-link-key4', ''));
  const [freshKey, setFreshKey] = useState('');
  const [lastSync, setLastSync] = useState(() => load('dp-link-sync', ''));
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState('');

  useEffect(() => { save('dp-link-api', apiBaseUrl); }, [apiBaseUrl]);
  useEffect(() => { save('dp-link-webhook', webhookUrl); }, [webhookUrl]);

  const persist = async (extra: Record<string, unknown>) => {
    if (!pharmacyId) return;
    await setDoc(doc(db, 'commercePharmacyPrivate', pharmacyId),
      { pharmacyId, linking: { method: linkMethod, apiBaseUrl, webhookUrl, keyLast4, lastSync, ...extra }, updatedAt: Date.now() },
      { merge: true }).catch(() => toast('اتحفظ محليًا، ومزامنة Firestore محتاجة مراجعة الصلاحيات.'));
  };
  const generateKey = async () => {
    const key = newApiKey(); const hash = await sha256Hex(key);
    setFreshKey(key); setKeyLast4(key.slice(-4)); save('dp-link-key4', key.slice(-4));
    await persist({ keyHash: hash, keyLast4: key.slice(-4), keyCreatedAt: Date.now() });
    toast('اتولّد مفتاح API خاص بصيدليتك. انسخه دلوقتي، مش هيظهر تاني.');
  };
  const testConnection = async () => {
    if (!apiBaseUrl.trim() && !webhookUrl.trim()) { toast('حط عنوان API سيستم الصيدلية أو رابط Webhook الأول.'); return; }
    setTesting(true); setTestResult('');
    const results: string[] = [];
    const timed = async (url: string, init: RequestInit) => {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
      try { return await fetch(url, { ...init, signal: ctl.signal }); } finally { clearTimeout(t); }
    };
    if (apiBaseUrl.trim()) {
      const url = apiBaseUrl.replace(/\/+$/, '') + '/health';
      try {
        const r = await timed(url, { headers: freshKey ? { Authorization: `Bearer ${freshKey}` } : {} });
        results.push(`API /health: رد ${r.status}${r.ok ? ' — شغال' : ''}`);
        if (r.ok) { const now = new Date().toLocaleString('ar-EG'); setLastSync(now); save('dp-link-sync', now); }
      } catch (e: any) {
        results.push(`API /health: مفيش رد (${e?.name === 'AbortError' ? 'مهلة 8 ثواني' : 'شبكة/CORS'}). اتأكد إن السيستم شغال وبيسمح بطلبات من دومين دوايا صيدليات.`);
      }
    }
    if (webhookUrl.trim()) {
      try {
        const r = await timed(webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'dawaya.ping', pharmacyId: pharmacyId || null, at: Date.now() }) });
        results.push(`Webhook ping: رد ${r.status}${r.ok ? ' — بيستقبل' : ''}`);
      } catch (e: any) {
        results.push(`Webhook ping: مفيش رد (${e?.name === 'AbortError' ? 'مهلة 8 ثواني' : 'شبكة/CORS'}).`);
      }
    }
    setTestResult(results.join(' · ')); setTesting(false);
    await persist({ lastTestAt: Date.now(), lastTestResult: results.join(' | ') });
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
        <button onClick={generateKey}>{keyLast4 ? 'توليد مفتاح API جديد (يلغي القديم)' : 'توليد مفتاح API خاص بالصيدلية'}</button>
        {keyLast4 && <span className="pill">المفتاح الحالي بينتهي بـ ••••{keyLast4}</span>}
        <button className="primary" disabled={testing} onClick={testConnection}>{testing ? 'بيختبر…' : 'اختبار الاتصال'}</button>
        <button onClick={() => { persist({}); toast(pharmacyId ? 'اتحفظت إعدادات الربط لصيدليتك.' : 'اتحفظت محليًا.'); }}>حفظ إعدادات الربط</button>
        <span className="pill">آخر مزامنة ناجحة: {lastSync || 'لسه مفيش'}</span>
      </div>
      {freshKey && <p className="pill" dir="ltr" style={{ wordBreak: 'break-all' }}>{freshKey}</p>}
      {freshKey && <p className="muted">انسخ المفتاح وحطه في سيستم الصيدلية كـ Authorization: Bearer. بيظهر مرة واحدة بس، وعندنا محفوظ بصمته المشفرة مش المفتاح نفسه.</p>}
      {testResult && <p className="muted">{testResult}</p>}
      <details>
        <summary>مواصفة نقاط المزامنة (للمبرمج بتاع سيستم الصيدلية)</summary>
        <ul dir="ltr" style={{ textAlign: 'left' }}>
          <li>GET {'{apiBaseUrl}'}/health — connection test, 200 OK.</li>
          <li>POST {'{webhookUrl}'} — Dawaya sends order events: order.created / order.accepted / order.rejected / stock.deduct / stock.restore, header Authorization: Bearer {'{apiKey}'}.</li>
          <li>POST /api/pharmacy/inventory — pharmacy system pushes inventory {'{items:[{barcode,name,ingredient,price,qty}]}'} with its API key (backend endpoint, see LINKING_API.md).</li>
          <li>GET /api/pharmacy/orders — pharmacy system pulls pending orders with its API key (backend endpoint).</li>
        </ul>
        <p className="muted">اختبار الاتصال والبينج شغالين من التطبيق دلوقتي. استقبال دفع المخزون وبعت أحداث الطلبات من السيرفر محتاج Backend (Cloudflare Worker / Firebase Functions) بمفتاح خدمة، ومواصفته جاهزة في LINKING_API.md في الريبو.</p>
      </details>
    </div>
  );
}

function Admin({ joins, setJoins, orders, toast }: { joins: JoinReq[]; setJoins: (j: JoinReq[]) => void; orders: Order[]; toast: (m: string) => void }) {
  return (
    <section>
      <h2>الإدارة العليا — لحساب صاحب المنصة بس</h2>
      <p className="muted">القسم ده ما بيظهرش للصيدليات ولا الزوار. هنا طلبات الانضمام وكل الصيدليات والطلبات والإنذارات.</p>
      <div className="kpis">
        <div><strong>{joins.filter((j) => j.state === 'pending').length}</strong><span>طلب انضمام مستني</span></div>
        <div><strong>{orders.length}</strong><span>طلبات المنصة</span></div>
        <div><strong>{orders.filter((o) => o.status === 'rerouted').length}</strong><span>طلبات اتحولت</span></div>
        <div><strong>0</strong><span>صيدلية معتمدة</span></div>
      </div>
      {joins.length===0 && <div className="card empty-state"><h3>لسه مفيش طلبات انضمام</h3><p className="muted">طلبات الصيدليات الجديدة هتظهر هنا للمراجعة.</p></div>}
      <div className="grid">
        {joins.map((j) => (
          <article className="card" key={j.id}>
            <div className="row between"><strong>{j.pharmacy}</strong><span className="pill">{j.state === 'pending' ? 'قيد المراجعة' : j.state === 'approved' ? 'اتقبلت' : 'اترفضت'}</span></div>
            <p>{j.owner} · {j.phone} · {j.licence} · {j.area}</p>
            {j.state === 'pending' && <div className="row wrap">
              <button className="primary" onClick={() => { setJoins(joins.map((x) => x.id === j.id ? { ...x, state: 'approved' } : x)); toast(`${j.pharmacy} اتقبلت، وتظهر للعملاء في الصيدليات القريبة.`); }}>موافقة وتفعيل</button>
              <button className="danger-btn" onClick={() => { setJoins(joins.map((x) => x.id === j.id ? { ...x, state: 'rejected' } : x)); toast('اترفض طلب الانضمام بسبب يتبعت لمقدمه.'); }}>رفض بسبب</button>
            </div>}
          </article>
        ))}
      </div>
      <article className="card">
        <h3>مين يشوف إيه</h3>
        <table><thead><tr><th></th><th>مستني موافقة</th><th>صيدلية معتمدة</th><th>صاحب المنصة</th><th>عميل دوايا</th></tr></thead>
          <tbody>
            <tr><td>داشبورد الصيدلية</td><td>لا</td><td>بتاعته بس</td><td>الكل</td><td>لا</td></tr>
            <tr><td>شات العميل والصيدلية</td><td>لا</td><td>شاتها بس</td><td>لا</td><td>شاته بس</td></tr>
            <tr><td>الإدارة العليا</td><td>لا</td><td>لا</td><td>أيوه</td><td>لا</td></tr>
            <tr><td>الصيدليات القريبة والطلب</td><td>لا</td><td>تظهر بعد الاعتماد</td><td>الكل</td><td>أيوه</td></tr>
          </tbody></table>
      </article>
    </section>
  );
}
