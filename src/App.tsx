import { useEffect, useMemo, useRef, useState } from 'react';
import { UnslopIcon } from './UnslopIcons';
import { auth, db, googleProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut, doc, getDoc, type User } from './firebase';

/*
 * دوايا صيدليات — واجهة كاملة من البروتوتايب المعتمد (Space dwy-llsydlyt).
 * تسجيل Google حقيقي على نفس Firebase بتاع دوايا الأساسي (dawaya-343f8).
 * الدور بييجي من roles/{uid} أو commerceConfig/global roleBindings.
 * البيانات التشغيلية لسه محلية لحد ربط الطلبات والمخزون الحقيقي.
 */

type Role = 'guest' | 'applicant' | 'pharmacy' | 'owner';
type Tab = 'orders' | 'messages' | 'inventory' | 'discount' | 'reports' | 'account' | 'admin';
type OrderStatus = 'new' | 'accepted' | 'preparing' | 'delivery' | 'delivered' | 'rejected' | 'rerouted';

interface Item {
  id: string; name: string; ingredient: string; price: number; qty: number;
  barcode: string; rxOnly: boolean; lowAt: number;
}
interface OrderLine { itemId: string; name: string; qty: number; price: number }
interface Order {
  id: string; customer: string; phone: string; area: string; distanceKm: number;
  lines: OrderLine[]; status: OrderStatus; createdAt: string; minutesLeft: number;
  rx?: boolean; idCard?: boolean; verified?: 'pending' | 'approved' | 'rejected';
  alternative?: { from: string; to: string; price: number; state: 'waiting' | 'approved' | 'declined' };
  rating?: number; discount?: string;
}
interface Msg { from: 'customer' | 'pharmacy' | 'admin'; text: string; time: string; rx?: boolean }
interface Thread { id: string; customer: string; orderId: string; unread: number; rx?: boolean; messages: Msg[] }
interface Discount { code: string; pct: number; min: number; maxUses: number; used: number; expires: string; active: boolean; target?: string }
interface JoinReq { id: string; pharmacy: string; owner: string; phone: string; licence: string; area: string; state: 'pending' | 'approved' | 'rejected' }

const seedItems: Item[] = [
  { id: 'panadol', name: 'بانادول أدفانس 24 قرص', ingredient: 'باراسيتامول 500', price: 62, qty: 18, barcode: '6223001234567', rxOnly: false, lowAt: 5 },
  { id: 'para-alt', name: 'بارامول 24 قرص', ingredient: 'باراسيتامول 500', price: 48, qty: 12, barcode: '6223001234568', rxOnly: false, lowAt: 5 },
  { id: 'augmentin', name: 'أوجمنتين 1جم 14 قرص', ingredient: 'أموكسيسيلين/كلافولانيك', price: 176, qty: 0, barcode: '6223001234569', rxOnly: true, lowAt: 3 },
  { id: 'aug-alt', name: 'هاي بيوتك 1جم 14 قرص', ingredient: 'أموكسيسيلين/كلافولانيك', price: 158, qty: 7, barcode: '6223001234570', rxOnly: true, lowAt: 3 },
  { id: 'concor', name: 'كونكور 5 مجم 30 قرص', ingredient: 'بيسوبرولول', price: 92, qty: 4, barcode: '6223001234571', rxOnly: true, lowAt: 5 },
  { id: 'vitc', name: 'فيتامين سي 1000 فوار', ingredient: 'أسكوربيك أسيد', price: 85, qty: 25, barcode: '6223001234572', rxOnly: false, lowAt: 6 },
];

const seedOrders: Order[] = [
  {
    id: 'DW-1001', customer: 'أحمد محمود', phone: '0100 000 0001', area: 'مدينة نصر', distanceKm: 2.4,
    lines: [{ itemId: 'panadol', name: 'بانادول أدفانس 24 قرص', qty: 2, price: 62 }],
    status: 'new', createdAt: 'من 3 دقائق', minutesLeft: 4,
  },
  {
    id: 'DW-1002', customer: 'سارة علي', phone: '0100 000 0002', area: 'مصر الجديدة', distanceKm: 4.1,
    lines: [{ itemId: 'augmentin', name: 'أوجمنتين 1جم 14 قرص', qty: 1, price: 176 }],
    status: 'new', createdAt: 'من 6 دقائق', minutesLeft: 2, rx: true, idCard: true, verified: 'pending',
    alternative: { from: 'أوجمنتين 1جم', to: 'هاي بيوتك 1جم', price: 158, state: 'waiting' },
  },
  {
    id: 'DW-1003', customer: 'منى حسن', phone: '0100 000 0003', area: 'المعادي', distanceKm: 6.8,
    lines: [{ itemId: 'concor', name: 'كونكور 5 مجم 30 قرص', qty: 1, price: 92 }, { itemId: 'vitc', name: 'فيتامين سي 1000 فوار', qty: 1, price: 85 }],
    status: 'preparing', createdAt: 'من 20 دقيقة', minutesLeft: 0, rx: true, idCard: true, verified: 'approved',
  },
  {
    id: 'DW-1004', customer: 'خالد سمير', phone: '0100 000 0004', area: 'التجمع', distanceKm: 8.2,
    lines: [{ itemId: 'vitc', name: 'فيتامين سي 1000 فوار', qty: 3, price: 85 }],
    status: 'delivered', createdAt: 'امبارح', minutesLeft: 0, rating: 5,
  },
];

const seedThreads: Thread[] = [
  {
    id: 't1', customer: 'سارة علي', orderId: 'DW-1002', unread: 2, rx: true,
    messages: [
      { from: 'customer', text: 'بعت الروشتة والبطاقة، الاسم واحد زي ما طلبتوا.', time: '12:04', rx: true },
      { from: 'customer', text: 'الأوجمنتين مش موجود؟ البديل نفس المادة؟', time: '12:05' },
    ],
  },
  {
    id: 't2', customer: 'أحمد محمود', orderId: 'DW-1001', unread: 1,
    messages: [{ from: 'customer', text: 'التوصيل هياخد قد إيه؟', time: '12:10' }],
  },
  {
    id: 't3', customer: 'إدارة دوايا', orderId: 'تنبيه منصة', unread: 1,
    messages: [{ from: 'admin', text: 'راجع حد تنبيه قرب النفاد للأصناف المزمنة.', time: '11:30' }],
  },
];

const seedDiscounts: Discount[] = [
  { code: 'VIP10', pct: 10, min: 1000, maxUses: 50, used: 12, expires: '2027-01-31', active: true },
  { code: 'WELCOME5', pct: 5, min: 300, maxUses: 200, used: 64, expires: '2027-02-28', active: true },
];

const seedJoins: JoinReq[] = [
  { id: 'j1', pharmacy: 'صيدلية الشفا', owner: 'د. عمر فاروق', phone: '0100 111 2222', licence: 'رخصة 4821', area: 'المنصورة', state: 'pending' },
  { id: 'j2', pharmacy: 'صيدلية النور', owner: 'د. هبة سامي', phone: '0100 333 4444', licence: 'رخصة 9130', area: 'طنطا', state: 'pending' },
];

const loyal = [
  { name: 'خالد سمير', orders: 14, spend: 6420, last: 'امبارح' },
  { name: 'منى حسن', orders: 11, spend: 5180, last: 'النهاردة' },
  { name: 'أحمد محمود', orders: 8, spend: 3910, last: 'النهاردة' },
];

const linkMethods = [
  { id: 'api', name: 'API + Webhook مباشر', speed: 'لحظي', need: 'سيستم صيدلية حديث بيدعم API', desc: 'الطلب يوصل لحظيًا، والخصم عند القبول يتبعت لسيستم الصيدلية، وأي بيع عندهم يحدّث الكمية عندنا.' },
  { id: 'agent', name: 'برنامج وسيط على كمبيوتر الصيدلية', speed: 'كل دقائق', need: 'تثبيت برنامج صغير وقراءة قاعدة بياناتهم المحلية', desc: 'للأنظمة القديمة اللي مفيهاش API: الوسيط يزامن الجرد والطلبات رايح جاي.' },
  { id: 'files', name: 'ملفات جرد دورية تلقائية', speed: 'كل ساعة/يوم', need: 'تصدير ملف من سيستمهم في مجلد/رابط ثابت', desc: 'نقرأ الملف دوريًا ونحدّث الأسعار والكميات.' },
  { id: 'excel', name: 'شيت Excel يدوي ذكي', speed: 'عند الرفع', need: 'الصيدلي يرفع الشيت', desc: 'الموقع يقرأ الشيت لوحده ويعرض معاينة قبل تطبيق الأسعار والكميات.' },
  { id: 'manual', name: 'إدخال يدوي', speed: 'يدوي', need: 'تعديل من التطبيق', desc: 'آخر حل لو مفيش أي ربط: الكميات والأسعار تتعدل من هنا.' },
];

const statusLabel: Record<OrderStatus, string> = {
  new: 'جديد — مستني قبول', accepted: 'اتقبل', preparing: 'بيتجهز', delivery: 'في التوصيل',
  delivered: 'اتسلم', rejected: 'اترفض', rerouted: 'اتحوّل لصيدلية تانية',
};

function load<T>(key: string, fallback: T): T {
  try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; }
}
function save(key: string, value: unknown) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ } }
const egp = (n: number) => `${n.toLocaleString('ar-EG')} ج.م`;
const eta = (km: number) => `${Math.round(15 + km * 6)}–${Math.round(25 + km * 7)} دقيقة`;

function authErrMsg(e: any): string {
  const code = String(e?.code || '');
  if (code.includes('unauthorized-domain')) return 'الدومين ده لسه مش مضاف في Firebase: Authentication ← Settings ← Authorized domains ← أضف dawaya-pharmacy.pages.dev';
  if (code.includes('popup-closed') || code.includes('cancelled')) return 'اتقفلت نافذة تسجيل Google قبل ما تكمل.';
  if (code.includes('popup-blocked')) return 'المتصفح منع النافذة المنبثقة، هنحوّلك لصفحة Google.';
  return 'حصلت مشكلة في تسجيل Google، جرّب تاني.';
}

export default function App() {
  const [splash, setSplash] = useState(true);
  const [role, setRole] = useState<Role>('guest');
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState('');
  const [tab, setTab] = useState<Tab>('orders');
  const [items, setItems] = useState<Item[]>(() => load('dp-items', seedItems));
  const [orders, setOrders] = useState<Order[]>(() => load('dp-orders', seedOrders));
  const [threads, setThreads] = useState<Thread[]>(() => load('dp-threads', seedThreads));
  const [discounts, setDiscounts] = useState<Discount[]>(() => load('dp-discounts', seedDiscounts));
  const [joins, setJoins] = useState<JoinReq[]>(() => load('dp-joins', seedJoins));
  const [openState, setOpenState] = useState<'open' | 'busy' | 'closed'>(() => load('dp-open', 'open'));
  const [prep, setPrep] = useState(20);
  const [notice, setNotice] = useState('');
  const [showNotifs, setShowNotifs] = useState(false);
  const [pharmacyLogo, setPharmacyLogo] = useState<string>(() => load('dp-logo', ''));
  const [retention, setRetention] = useState<12 | 24>(() => load('dp-retention', 24));
  const [linkMethod, setLinkMethod] = useState(() => load('dp-link', 'excel'));
  const [pricesUploaded, setPricesUploaded] = useState(() => load('dp-prices', true));

  useEffect(() => { const t = setTimeout(() => setSplash(false), 1250); return () => clearTimeout(t); }, []);
  useEffect(() => {
    getRedirectResult(auth).catch((e: any) => setAuthError(authErrMsg(e)));
    const unsub = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      if (!u) { setAuthLoading(false); setRole('guest'); return; }
      try {
        const email = (u.email || '').trim().toLowerCase();
        const token = await u.getIdTokenResult(true).catch(() => u.getIdTokenResult().catch(() => null));
        const claims: any = token?.claims || {};
        const claimRoles = [claims.role, ...(Array.isArray(claims.roles) ? claims.roles : []), claims.admin === true ? 'admin' : '', claims.owner === true ? 'owner' : '', claims.super_admin === true ? 'super_admin' : '']
          .map((x) => String(x || '').trim().toLowerCase()).filter(Boolean);
        let r = claimRoles.find((x) => ['owner','super_admin','admin','chain_owner','regional_manager','pharmacy_owner','pharmacist','pharmacy_manager','pharmacy_employee'].includes(x)) || claimRoles[0] || '';
        let pharmacyId = String(claims.pharmacyId || '');
        // Main Dawaya source of truth: roles/{uid}.role (authContext.tsx syncUserRoleInBackground)
        const snap = await getDoc(doc(db, 'roles', u.uid)).catch(() => null);
        if (snap?.exists()) { const d: any = snap.data(); const dr = String(d.role || '').trim().toLowerCase(); if (dr) r = dr; pharmacyId = String(d.pharmacyId || pharmacyId || ''); }
        // commerceConfig/global roleBindings: owner/admin bindings may have NO pharmacyId.
        // Previous code required pharmacyId, so platform-owner binding was ignored -> admin hidden.
        const cfg = await getDoc(doc(db, 'commerceConfig', 'global')).catch(() => null);
        const bindings: any[] = (cfg?.data() as any)?.roleBindings || [];
        const match = bindings.find((b) => String(b?.email || '').trim().toLowerCase() === email || (b?.uid && b.uid === u.uid));
        if (match) {
          const br = String(match.role || '').trim().toLowerCase();
          if (br) r = br;
          if (match.pharmacyId) pharmacyId = String(match.pharmacyId);
          if (!br && match.pharmacyId) r = 'pharmacy_owner';
        }
        // Platform owner account (Mostafa) — UI gate only; Firestore rules remain server protection.
        if (email === 'albrnsmstfy277@gmail.com') r = 'owner';
        if (['owner','super_admin','admin','chain_owner','regional_manager'].includes(r)) { setRole('owner'); setTab('admin'); }
        else if (['pharmacy_owner','pharmacist','pharmacy_manager','pharmacy_employee'].includes(r) || pharmacyId) { setRole('pharmacy'); setTab('orders'); }
        else { setRole('applicant'); }
      } catch (e: any) { setAuthError(authErrMsg(e)); setRole('applicant'); }
      setAuthLoading(false);
    });
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { save('dp-items', items); }, [items]);
  useEffect(() => { save('dp-orders', orders); }, [orders]);
  useEffect(() => { save('dp-threads', threads); }, [threads]);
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

  if (splash) return (
    <main className="splash">
      <img src="./brand/dawaya-icon.svg" alt="لوجو دوايا الأصلي" />
      <h1>دوايا <span>صيدليات</span></h1>
      <p>تطبيق الصيدليات الشريكة في دوايا</p><div className="splash-progress"><i /></div>
    </main>
  );

  if (authLoading) return <main className="splash"><img src="./brand/dawaya-icon.svg" alt="لوجو دوايا الأصلي" /><h1>دوايا <span>صيدليات</span></h1><p>بنجهز دوايا صيدليات</p><div className="splash-progress"><i /></div></main>;
  if (role === 'guest') return <Login authError={authError} setAuthError={setAuthError} />;
  if (role === 'applicant') return <JoinFlow user={user} onBack={async () => { await signOut(auth).catch(() => {}); setRole('guest'); }} toast={toast} notice={notice} />;

  const tabs: { id: Tab; label: string; badge?: number }[] = [
    { id: 'orders', label: 'الطلبات', badge: orders.filter((o) => o.status === 'new').length },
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
          <div className="op-switch" role="group" aria-label="حالة الاستقبال">
            <span className={openState !== 'closed' ? 'pulse-dot' : 'pulse-dot off'} />
            {([['open','مفتوحة'],['busy','مشغولة'],['closed','مغلقة مؤقتًا']] as const).map(([v,l]) => (
              <button key={v} className={openState === v ? 'active' : ''} onClick={() => setOpenState(v)}>{l}</button>
            ))}
          </div>
          <button className="icon-btn" aria-label="التنبيهات" onClick={() => setShowNotifs(!showNotifs)}>
            <UnslopIcon name="bell" size={19} />{(orders.filter((o) => o.status === 'new').length + unread + lowItems.length) > 0 &&
              <em>{orders.filter((o) => o.status === 'new').length + unread + lowItems.length}</em>}
          </button>
          {role === 'owner' && <button className="admin-pill" onClick={() => setTab(tab === 'admin' ? 'orders' : 'admin')}>{tab === 'admin' ? 'رجوع' : <><UnslopIcon name="lock" size={15} /> إدارة دوايا</>}</button>}
          <span className="avatar-m" aria-hidden="true">{(user?.displayName || 'M').trim().charAt(0).toUpperCase()}</span><button className="ghost" onClick={async () => { await signOut(auth).catch(() => {}); setRole('guest'); }}>خروج</button>
        </div>
      </header>

      
      <button className="open-bar" onClick={() => setOpenState(openState === 'open' ? 'closed' : 'open')}><span className={openState !== 'closed' ? 'pulse-dot' : 'pulse-dot off'} />{openState === 'open' ? 'مفتوحة — بيستقبل طلبات' : openState === 'busy' ? 'مشغولة — وقت تجهيز أطول' : 'مغلقة مؤقتًا'}</button>
      {notice && <div className="toast" role="status">{notice}</div>}

      {showNotifs && (
        <section className="notif-panel card">
          <div className="row between"><h2>التنبيهات</h2><button className="ghost" onClick={() => setShowNotifs(false)}>إغلاق</button></div>
          <ul>
            {orders.filter((o) => o.status === 'new').map((o) => <li key={o.id}>طلب جديد {o.id} من {o.customer} — فاضل {o.minutesLeft} دقائق للقبول قبل التحويل التلقائي.</li>)}
            {threads.filter((t) => t.unread).map((t) => <li key={t.id}>{t.unread} رسالة جديدة من {t.customer} ({t.orderId}).</li>)}
            {lowItems.map((i) => <li key={i.id}>صنف قرب يخلص: {i.name} — فاضل {i.qty}.</li>)}
            {!orders.some((o) => o.status === 'new') && !unread && !lowItems.length && <li>مفيش تنبيهات جديدة.</li>}
          </ul>
        </section>
      )}

      <nav className="tabs" aria-label="أقسام التطبيق">
        {tabs.map((t) => (
          <button key={t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>
            {t.label}{!!t.badge && <em>{t.badge}</em>}
          </button>
        ))}
      </nav>

      <main className="content">
        {tab === 'orders' && <Orders orders={orders} setOrders={setOrders} items={items} setItems={setItems} openState={openState} setOpenState={setOpenState} prep={prep} toast={toast} goMessages={() => setTab('messages')} />}
        {tab === 'messages' && <Messages threads={threads} setThreads={setThreads} retention={retention} toast={toast} orders={orders} setOrders={setOrders} />}
        {tab === 'inventory' && <Inventory items={items} setItems={setItems} toast={toast} pricesUploaded={pricesUploaded} setPricesUploaded={setPricesUploaded} />}
        {tab === 'discount' && <Discounts discounts={discounts} setDiscounts={setDiscounts} toast={toast} />}
        {tab === 'reports' && <Reports orders={orders} items={items} />}
        {tab === 'account' && (
          <Account
            logo={pharmacyLogo} setLogo={setPharmacyLogo} retention={retention} setRetention={setRetention}
            linkMethod={linkMethod} setLinkMethod={setLinkMethod} prep={prep} setPrep={setPrep} toast={toast}
          />
        )}
        {tab === 'admin' && role === 'owner' && <Admin joins={joins} setJoins={setJoins} orders={orders} toast={toast} />}
      </main>

      <nav className="bottom-nav" aria-label="تنقل سفلي">
        {tabs.slice(0, 6).map((t) => (
          <button key={t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>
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
    try { await signInWithPopup(auth, googleProvider); }
    catch (e: any) {
      const code = String(e?.code || '');
      if (code.includes('popup-blocked') || code.includes('popup-closed') || code.includes('cancelled')) {
        try { await signInWithRedirect(auth, googleProvider); return; } catch (e2: any) { setAuthError(authErrMsg(e2)); }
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
          <div className="login-features">
            <div><UnslopIcon name="bell" size={20} /><b>تنبيه فوري بكل طلب</b></div>
            <div><UnslopIcon name="chat" size={20} /><b>شات وروشتات وبدائل</b></div>
            <div><UnslopIcon name="shield" size={20} /><b>موافقة الإدارة بس</b></div>
          </div>
        </div>
        <div className="phone-preview float-a" aria-hidden="true">
          <div className="phone-head"><img src="./brand/dawaya-icon.svg" alt="" /><div><b>داشبورد صيدليتك</b><small><i className="pulse-dot" /> بيستقبل طلبات دلوقتي</small></div><span className="verified-pill">G موثق</span></div>
          <div className="phone-tiles"><div><strong>12</strong><span>طلبات النهاردة</span></div><div><strong>٣٬٤٥٠ ج.م</strong><span>إيراد اليوم</span></div><div><strong>٢٨٨ ج.م</strong><span>متوسط الطلب</span></div></div>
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
            {([['pharmacy', 'اسم الصيدلية'], ['owner', 'اسم صاحب الصيدلية'], ['phone', 'رقم التواصل'], ['licence', 'رقم الرخصة'], ['area', 'المنطقة / العنوان']] as const).map(([k, label]) => (
              <label key={k}>{label}<input required value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} /></label>
            ))}
            <label>صورة الرخصة<input type="file" accept="image/*" /></label>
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

function Orders({ orders, setOrders, items, setItems, openState, setOpenState, prep, toast, goMessages }: {
  orders: Order[]; setOrders: (o: Order[]) => void; items: Item[]; setItems: (i: Item[]) => void;
  openState: string; setOpenState: (s: 'open'|'busy'|'closed') => void; prep: number; toast: (m: string) => void; goMessages: () => void;
}) {
  const total = (o: Order) => o.lines.reduce((a, l) => a + l.price * l.qty, 0);
  const act = (o: Order, status: OrderStatus) => {
    if (status === 'accepted') {
      if (o.verified === 'pending') return toast('لازم تتحقق من الروشتة والبطاقة وتوافق قبل قبول الطلب.');
      if (o.alternative?.state === 'waiting') return toast('البديل مستني موافقة العميل الصريحة، ما ينفعش تقبل قبل رده.');
      setItems(items.map((i) => {
        const line = o.lines.find((l) => l.itemId === i.id);
        return line ? { ...i, qty: Math.max(0, i.qty - line.qty) } : i;
      }));
      toast(`اتقبل ${o.id} واتخصمت العلب من المخزون فورًا، والخصم يتبعت لسيستم الصيدلية بالمزامنة.`);
    }
    if (status === 'rejected' && (o.status === 'accepted' || o.status === 'preparing')) {
      setItems(items.map((i) => {
        const line = o.lines.find((l) => l.itemId === i.id);
        return line ? { ...i, qty: i.qty + line.qty } : i;
      }));
      toast('اترفض الطلب ورجعت العلب للمخزون.');
    }
    setOrders(orders.map((x) => (x.id === o.id ? { ...x, status } : x)));
  };
  const demoOrder = () => {
    const id = `DW-${1005 + orders.length}`;
    setOrders([{ id, customer: 'عميل تجريبي', phone: '0100 999 8888', area: 'الجيزة', distanceKm: 3.2, lines: [{ itemId: 'vitc', name: 'فيتامين سي 1000 فوار', qty: 1, price: 85 }], status: 'new', createdAt: 'دلوقتي', minutesLeft: 4 }, ...orders]);
    toast('وصل طلب تجريبي جديد، وعدّاد القبول 4 دقائق قبل التحويل التلقائي.');
  };
  return (
    <section>
      <div className="row between wrap">
        <h2>الطلبات {openState === 'closed' && <span className="pill danger">الاستقبال مقفول — الصيدلية مخفية/مقفولة عند العميل</span>}
          {openState === 'busy' && <span className="pill warn">مشغول — وقت تجهيز أطول باين للعميل</span>}</h2>
        <button className="primary" onClick={demoOrder}>محاكاة طلب جديد</button>
      </div>
      <div className="kpis">
        <div><i className="kpi-icon"><UnslopIcon name="bell" size={20} /></i><strong>{orders.filter((o) => o.status === 'new').length}</strong><span>طلبات جديدة مستنية</span></div>
        <div><i className="kpi-icon"><UnslopIcon name="clipboard" size={20} /></i><strong>{orders.length}</strong><span>طلبات النهاردة</span></div>
        <div><i className="kpi-icon"><UnslopIcon name="chart" size={20} /></i><strong>{egp(orders.filter((o) => o.status === 'delivered').reduce((a, o) => a + total(o), 0))}</strong><span>إيراد النهاردة</span></div>
        <div><i className="kpi-icon"><UnslopIcon name="calc" size={20} /></i><strong>{orders.length ? egp(Math.round(orders.reduce((a, o) => a + total(o), 0) / orders.length)) : '—'}</strong><span>متوسط قيمة الطلب</span></div>
      </div>
      <section className="card operating-card">
        <h3>حالة التشغيل دلوقتي</h3>
        <div className="op-options">
          {([['open','مفتوحة','بيستقبل طلبات عادي'],['busy','مشغولة','وقت تجهيز أطول باين للعميل'],['closed','مغلقة مؤقتًا','مخفية/مقفولة عند العميل']] as const).map(([v,l,d]) => (
            <button key={v} className={openState === v ? 'active' : ''} onClick={() => { setOpenState(v); toast(`حالة التشغيل: ${l}`); }}><UnslopIcon name={v === 'open' ? 'check' : v === 'busy' ? 'activity' : 'lock'} size={18} /><b>{l}</b><small>{d}</small></button>
          ))}
        </div>
        <p className="muted">وقت التجهيز المعلن: {prep} دقيقة</p>
      </section>
      <div className="kpis" style={{display:'none'}}>
      </div>
      <div className="grid">
        {orders.map((o) => (
          <article className="card order" key={o.id}>
            <div className="row between"><strong>{o.id} · {o.customer}</strong><span className="pill">{statusLabel[o.status]}</span></div>
            <p className="muted">{o.area} · {o.distanceKm} كم · وصول تقديري {eta(o.distanceKm)} · {o.createdAt}
              {o.status === 'new' && <> · <b>فاضل {o.minutesLeft} دقائق للقبول</b> وبعدها يتحول تلقائيًا وتوصل إنذار للإدارة</>}</p>
            <ul>{o.lines.map((l) => <li key={l.itemId}>{l.name} × {l.qty} — {egp(l.price * l.qty)}</li>)}</ul>
            <p><strong>الإجمالي: {egp(total(o))}</strong>{o.discount && <> · كود {o.discount}</>}{o.rating && <> · تقييم العميل {o.rating} / 5</>}</p>
            {o.rx && <p className="pill warn">روشتة + بطاقة: {o.verified === 'approved' ? 'اتحقق والاسم مطابق' : o.verified === 'rejected' ? 'اترفض التحقق' : 'مستني تحقق صاحب الصيدلية من تطابق الاسم'}</p>}
            {o.alternative && <p className="pill">بديل مقترح: {o.alternative.to} بدل {o.alternative.from} بسعر {egp(o.alternative.price)} — {o.alternative.state === 'waiting' ? 'مستني موافقة العميل الصريحة' : o.alternative.state}</p>}
            <div className="row wrap">
              {o.status === 'new' && <><button className="primary" onClick={() => act(o, 'accepted')}>قبول وخصم من المخزون</button>
                <button className="danger-btn" onClick={() => act(o, 'rejected')}>رفض بسبب</button>
                <button onClick={() => act(o, 'rerouted')}>محاكاة انتهاء مهلة القبول</button></>}
              {o.status === 'accepted' && <button className="primary" onClick={() => act(o, 'preparing')}>ابدأ التجهيز</button>}
              {o.status === 'preparing' && <button className="primary" onClick={() => act(o, 'delivery')}>طلع للتوصيل</button>}
              {o.status === 'delivery' && <button className="primary" onClick={() => act(o, 'delivered')}>اتسلم</button>}
              <button onClick={goMessages}>الشات والروشتة</button>
              {o.status === 'delivered' && <button onClick={() => toast('إعادة طلب بضغطة: اتعمل طلب جديد بأسعار وتوفر النهاردة.')}>إعادة طلب بضغطة</button>}
            </div>
            <ol className="timeline"><li>وصل الطلب</li><li>قبول/رفض/بديل</li><li>تجهيز</li><li>توصيل</li><li>تسليم وتقييم</li></ol>
          </article>
        ))}
      </div>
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
        <aside className="card">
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
              <input value={text} onChange={(e) => setText(e.target.value)} placeholder="اكتب ردك… (حد ضد السبام: رسالة كل 3 ثواني)" />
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
  const [sheet, setSheet] = useState('الاسم,المادة الفعالة,السعر,الكمية\nبانادول أدفانس 24 قرص,باراسيتامول 500,65,20\nدواء جديد,مادة جديدة,120,9');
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
        <input type="file" accept=".csv,.tsv,.txt" onChange={async (e) => {
          const file = e.target.files?.[0]; if (!file) return;
          const raw = await file.text(); setSheet(raw); parseSheet(raw);
        }} />
        <textarea rows={5} value={sheet} onChange={(e) => setSheet(e.target.value)} />
        <div className="row wrap"><button className="primary" onClick={() => parseSheet(sheet)}>قراءة الشيت ومعاينة</button>
          {preview && <button className="primary" onClick={applySheet}>تطبيق الأسعار والكميات</button>}</div>
        {preview && <table><thead><tr><th>الدواء</th><th>المادة</th><th>السعر</th><th>الكمية</th><th>الحالة</th></tr></thead>
          <tbody>{preview.map((r) => <tr key={r.id}><td>{r.name}</td><td>{r.ingredient}</td><td>{egp(r.price)}</td><td>{r.qty}</td>
            <td>{items.some((i) => i.name === r.name) ? 'تحديث' : 'جديد'}</td></tr>)}</tbody></table>}
      </article>

      <div className="row wrap">
        <input className="grow" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="بحث بالاسم أو المادة الفعالة أو الباركود…" />
        <button onClick={() => toast('مسح الباركود بالكاميرا ييجي مع تطبيق Capacitor، والإدخال اليدوي شغال هنا.')}>مسح باركود</button>
      </div>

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

      <article className="card">
        <h3>معاينة عربة العميل عند صيدليتك</h3>
        {cart.length === 0 ? <p className="muted">العربة فاضية. جرّب تضيف دواء متوفر، ودواء خلصان عشان تشوف البديل.</p> : (
          <>
            <ul>{cart.map((c) => { const item = items.find((i) => i.id === c.id)!; return <li key={c.id}>{item.name} × {c.qty} — {pricesUploaded ? egp(item.price * c.qty) : 'السعر عند القبول'}{item.rxOnly ? ' · محتاج روشتة وبطاقة' : ''}</li>; })}</ul>
            <p><strong>الإجمالي: {pricesUploaded ? egp(cart.reduce((a, c) => a + (items.find((i) => i.id === c.id)?.price || 0) * c.qty, 0)) : 'يتأكد عند قبول الصيدلية'}</strong></p>
            <button className="primary" onClick={() => toast('طلب تجريبي: يوصل للصيدلية، والقبول يخصم العلب ويزامن سيستمها.')}>إرسال طلب تجريبي</button>
          </>
        )}
        <button className="emergency" onClick={() => toast('طوارئ: أقرب صيدلية مفتوحة على بعد 1.2 كم، وصول تقديري 20–30 دقيقة.')}><UnslopIcon name="activity" size={17} /> طوارئ — أقرب صيدلية مفتوحة</button>
      </article>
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
        <label>الكود<input required value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="VIP10" /></label>
        <label>نسبة الخصم %<input type="number" min={1} max={90} value={form.pct} onChange={(e) => setForm({ ...form, pct: Number(e.target.value) })} /></label>
        <label>حد أدنى للطلب<input type="number" min={0} value={form.min} onChange={(e) => setForm({ ...form, min: Number(e.target.value) })} /></label>
        <label>أقصى استخدام<input type="number" min={1} value={form.maxUses} onChange={(e) => setForm({ ...form, maxUses: Number(e.target.value) })} /></label>
        <label>ينتهي في<input type="date" value={form.expires} onChange={(e) => setForm({ ...form, expires: e.target.value })} /></label>
        <label>لعميل معين (اختياري)<select value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value })}>
          <option value="">كل العملاء</option>{loyal.map((c) => <option key={c.name}>{c.name}</option>)}</select></label>
        <button className="primary" type="submit">إنشاء الكود</button>
      </form>
      <div className="grid">
        {discounts.map((d) => (
          <article className="card" key={d.code}>
            <div className="row between"><strong>{d.code}</strong><span className="pill">{d.active ? 'شغال' : 'موقوف'}</span></div>
            <p>خصم {d.pct}% فوق {egp(d.min)} · اتستخدم {d.used}/{d.maxUses} · ينتهي {d.expires}{d.target ? ` · لعميل: ${d.target} بس` : ''}</p>
            <p className="muted">مثال: طلب {egp(1000)} يبقى {egp(Math.round(1000 * (1 - d.pct / 100)))}.</p>
            <button onClick={() => setDiscounts(discounts.map((x) => x.code === d.code ? { ...x, active: !x.active } : x))}>{d.active ? 'إيقاف' : 'تشغيل'}</button>
          </article>
        ))}
      </div>
      <article className="card">
        <h3>العملاء الدائمون</h3>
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
  const days = [42, 58, 51, 73, 66, 89, 77];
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
          <li>طلبات جديدة: {orders.filter((o) => o.status === 'new').length}</li>
          <li>قيد التنفيذ: {orders.filter((o) => ['accepted', 'preparing', 'delivery'].includes(o.status)).length}</li>
          <li>أصناف قربت تخلص: {items.filter((i) => i.qty > 0 && i.qty <= i.lowAt).map((i) => i.name).join('، ') || 'مفيش'}</li>
          <li>أصناف خلصانة: {items.filter((i) => i.qty <= 0).map((i) => i.name).join('، ') || 'مفيش'}</li>
        </ul>
      </article>
    </section>
  );
}

function Account({ logo, setLogo, retention, setRetention, linkMethod, setLinkMethod, prep, setPrep, toast }: {
  logo: string; setLogo: (s: string) => void; retention: 12 | 24; setRetention: (n: 12 | 24) => void;
  linkMethod: string; setLinkMethod: (s: string) => void; prep: number; setPrep: (n: number) => void; toast: (m: string) => void;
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
          <input ref={fileRef} hidden type="file" accept="image/*" onChange={(e) => e.target.files?.[0] && uploadLogo(e.target.files[0])} />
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
        <div className="row wrap">
          <button className="primary" onClick={() => toast('اختبار اتصال تجريبي نجح، وآخر مزامنة دلوقتي. الربط الحقيقي بجهاز كل صيدلية في الإنتاج.')}>اختبار الاتصال</button>
          <span className="pill">آخر مزامنة: دلوقتي (محاكاة)</span>
          <span className="pill">API key خاص بالصيدلية + Webhook للطلبات</span>
        </div>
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

function Admin({ joins, setJoins, orders, toast }: { joins: JoinReq[]; setJoins: (j: JoinReq[]) => void; orders: Order[]; toast: (m: string) => void }) {
  return (
    <section>
      <h2>الإدارة العليا — لحساب صاحب المنصة بس</h2>
      <p className="muted">القسم ده ما بيظهرش للصيدليات ولا الزوار. هنا طلبات الانضمام وكل الصيدليات والطلبات والإنذارات.</p>
      <div className="kpis">
        <div><strong>{joins.filter((j) => j.state === 'pending').length}</strong><span>طلب انضمام مستني</span></div>
        <div><strong>{orders.length}</strong><span>طلبات المنصة</span></div>
        <div><strong>{orders.filter((o) => o.status === 'rerouted').length}</strong><span>طلبات اتحولت</span></div>
        <div><strong>1</strong><span>صيدلية معتمدة (تجريبي)</span></div>
      </div>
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
