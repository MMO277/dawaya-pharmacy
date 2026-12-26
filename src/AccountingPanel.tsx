import { useEffect, useState } from 'react';
import { auth } from './firebase';
import {
  MOVEMENT_TYPE_LABELS, createStockCount, decideStockCount,
  downloadMovementsCsv, fetchAlerts, fetchCountSessions, fetchMovements,
  fetchSales, newIdempotencyKey, postMovement, validateMovementInput,
  type ManualMovementType,
} from './accounting.ts';

/*
 * Staging-only accounting panel (rendered only behind
 * VITE_APP_ENV=staging + VITE_ACCOUNTING_STAGING=1 — see accounting.ts).
 * Movements ledger, stock-count sessions, expiry/reorder alerts and
 * server daily sales buckets. Owner/manager only (server enforces too).
 */
export interface AccountingItem {
  id: string; name: string; qty: number;
  costPrice?: number | null; batchNo?: string | null;
  expiryDate?: string | null; reorderPoint?: number;
}

const egp = (n: number) => `${Number(n || 0).toLocaleString('ar-EG')} ج.م`;
const dayOf = (ms: number) => new Date(ms).toLocaleString('ar-EG');
const numOrNull = (v: string) => (v.trim() === '' ? null : Number(v));

export default function AccountingPanel({ items, pharmacyId, toast }: {
  items: AccountingItem[]; pharmacyId?: string; toast: (m: string) => void;
}) {
  const [busy, setBusy] = useState('');
  const [alerts, setAlerts] = useState<any>(null);
  const [movements, setMovements] = useState<any[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [sessions, setSessions] = useState<any[]>([]);
  const [sales, setSales] = useState<any>(null);
  const [range, setRange] = useState({ from: '', to: '' });
  const [moveForm, setMoveForm] = useState({
    medId: '', type: 'supply' as ManualMovementType, deltaBoxes: '',
    reason: '', batchNo: '', expiryDate: '', costPrice: '', supplier: '',
    reorderPoint: '', reorderQty: '', idempotencyKey: newIdempotencyKey(),
  });
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [countKey, setCountKey] = useState(newIdempotencyKey());
  const [rejectReason, setRejectReason] = useState('');

  const token = async () => auth.currentUser?.getIdToken().catch(() => '') || '';

  const loadAll = async () => {
    if (!pharmacyId || busy) return;
    setBusy('load');
    try {
      const idToken = await token();
      const [a, m, c, s] = await Promise.all([
        fetchAlerts(pharmacyId, idToken),
        fetchMovements({ pharmacyId, ...range, limit: 50 }, idToken),
        fetchCountSessions(pharmacyId, idToken),
        fetchSales({ pharmacyId, ...range }, idToken),
      ]);
      if (a.ok) setAlerts(a.alerts);
      if (m.ok) { setMovements(m.movements || []); setNextCursor(m.nextCursor ?? null); }
      if (c.ok) setSessions(c.sessions || []);
      if (s.ok) setSales(s);
      const failed = [a, m, c, s].find((r) => !r.ok);
      if (failed) toast(failed.message);
    } finally { setBusy(''); }
  };
  useEffect(() => { void loadAll(); }, [pharmacyId]); // eslint-disable-line react-hooks/exhaustive-deps

  const submitMovement = async () => {
    if (!pharmacyId || busy) return;
    const item = items.find((i) => i.id === moveForm.medId);
    const input = {
      pharmacyId, medId: moveForm.medId, medName: item?.name,
      type: moveForm.type, deltaBoxes: Number(moveForm.deltaBoxes),
      reason: moveForm.reason, idempotencyKey: moveForm.idempotencyKey,
      batchNo: moveForm.batchNo, expiryDate: moveForm.expiryDate || undefined,
      costPrice: numOrNull(moveForm.costPrice), supplier: moveForm.supplier,
      reorderPoint: numOrNull(moveForm.reorderPoint),
      reorderQty: numOrNull(moveForm.reorderQty),
    };
    const invalid = validateMovementInput(input);
    if (invalid) return toast(invalid);
    setBusy('movement');
    try {
      const r = await postMovement(input, await token());
      toast(r.message);
      if (r.ok) {
        setMoveForm({ ...moveForm, deltaBoxes: '', reason: '',
          idempotencyKey: newIdempotencyKey() });
        await loadAll();
      }
    } finally { setBusy(''); }
  };

  const submitCount = async () => {
    if (!pharmacyId || busy) return;
    const lines = items.slice(0, 500).map((i) => ({
      medId: i.id, medName: i.name,
      actualBoxes: counted[i.id] === undefined || counted[i.id] === ''
        ? i.qty : Number(counted[i.id]),
    }));
    if (!lines.length) return toast('المخزون فاضي، مفيش جرد يتعمل.');
    if (lines.some((l) => !Number.isFinite(l.actualBoxes) || l.actualBoxes < 0))
      return toast('فيه كمية جرد غير صالحة.');
    setBusy('count');
    try {
      const r = await createStockCount(
        { pharmacyId, idempotencyKey: countKey, counted: lines }, await token());
      toast(r.message);
      if (r.ok) { setCountKey(newIdempotencyKey()); setCounted({}); await loadAll(); }
    } finally { setBusy(''); }
  };

  const decide = async (sessionId: string, decision: 'approve' | 'reject') => {
    if (!pharmacyId || busy) return;
    if (decision === 'reject' && rejectReason.trim().length < 3)
      return toast('اكتب سبب رفض الجرد الأول.');
    setBusy(sessionId);
    try {
      const r = await decideStockCount(
        { pharmacyId, sessionId, decision, reason: rejectReason }, await token());
      toast(r.message);
      if (r.ok) await loadAll();
    } finally { setBusy(''); }
  };

  const moreMovements = async () => {
    if (!pharmacyId || !nextCursor || busy) return;
    setBusy('more');
    try {
      const r = await fetchMovements(
        { pharmacyId, ...range, cursor: nextCursor, limit: 50 }, await token());
      if (r.ok) {
        setMovements([...movements, ...(r.movements || [])]);
        setNextCursor(r.nextCursor ?? null);
      } else toast(r.message);
    } finally { setBusy(''); }
  };

  if (!pharmacyId)
    return <article className="card empty-state"><h3>المحاسبة والمخزون (تجريبي)</h3>
      <p className="muted">حسابك مش مربوط بصيدلية، فالمحاسبة مش هتظهر هنا.</p></article>;

  return (
    <section aria-label="المحاسبة والمخزون">
      <article className="card">
        <div className="row between wrap">
          <h3>المحاسبة والمخزون — تجريبي على بيئة الاختبار</h3>
          <button disabled={!!busy} onClick={() => void loadAll()}>
            {busy === 'load' ? 'بيحمّل…' : 'تحديث'}</button>
        </div>
        <p className="muted">دفتر حركات دائم لكل خصم وتوريد وتلف وجرد، وتنبيهات انتهاء وإعادة طلب، ومبيعات يومية من الخادم. الشاشة دي مش ظاهرة في النسخة الحقيقية غير بعد اعتماد شكلها.</p>
        <div className="row wrap">
          <label>من <input type="date" value={range.from}
            onChange={(e) => setRange({ ...range, from: e.target.value })} /></label>
          <label>إلى <input type="date" value={range.to}
            onChange={(e) => setRange({ ...range, to: e.target.value })} /></label>
          <button disabled={!!busy} onClick={() => void loadAll()}>تطبيق الفترة</button>
          <button disabled={!!busy} onClick={async () => {
            const r = await downloadMovementsCsv(
              { pharmacyId, ...range }, await token());
            toast(r.message);
          }}>تصدير الحركات CSV</button>
        </div>
      </article>

      <article className="card">
        <h3>تنبيهات المخزون</h3>
        {!alerts && <p className="muted">لسه ما اتحملتش التنبيهات.</p>}
        {alerts && <>
          <p><strong>منتهية الصلاحية:</strong> {alerts.expired.length
            ? alerts.expired.map((a: any) =>
              `${a.medName} (${a.batchNo || 'بدون تشغيلة'}، ${a.expiryDate}، ${a.qtyBoxes} علبة)`).join('؛ ')
            : 'مفيش'}</p>
          <p><strong>قربت تنتهي (90 يوم):</strong> {alerts.expiring.length
            ? alerts.expiring.map((a: any) =>
              `${a.medName} (${a.expiryDate}، ${a.qtyBoxes} علبة)`).join('؛ ')
            : 'مفيش'}</p>
          <p><strong>إعادة طلب:</strong> {alerts.reorder.length
            ? alerts.reorder.map((a: any) =>
              `${a.medName}: فاضل ${a.boxes}، اطلب ${a.suggestedQty}${a.supplier ? ` من ${a.supplier}` : ''}`).join('؛ ')
            : 'مفيش'}</p>
        </>}
      </article>

      <article className="card">
        <h3>تسجيل حركة مخزون</h3>
        <div className="form-grid">
          <label>الصنف
            <select value={moveForm.medId}
              onChange={(e) => setMoveForm({ ...moveForm, medId: e.target.value })}>
              <option value="">اختار الصنف</option>
              {items.map((i) => <option key={i.id} value={i.id}>
                {i.name} — فاضل {i.qty} علبة</option>)}
            </select></label>
          <label>نوع الحركة
            <select value={moveForm.type}
              onChange={(e) => setMoveForm({ ...moveForm,
                type: e.target.value as ManualMovementType })}>
              {(['supply', 'damage', 'expiry_writeoff', 'manual_adjust',
                 'transfer_in', 'transfer_out'] as ManualMovementType[])
                .map((t) => <option key={t} value={t}>{MOVEMENT_TYPE_LABELS[t]}</option>)}
            </select></label>
          <label>الكمية بالعلب (سالب للتلف/الانتهاء)
            <input type="number" step="0.001" value={moveForm.deltaBoxes}
              onChange={(e) => setMoveForm({ ...moveForm, deltaBoxes: e.target.value })} /></label>
          <label>السبب (لازم)
            <input value={moveForm.reason}
              onChange={(e) => setMoveForm({ ...moveForm, reason: e.target.value })}
              placeholder="مثال: توريد من المورد" /></label>
          <label>رقم التشغيلة
            <input value={moveForm.batchNo}
              onChange={(e) => setMoveForm({ ...moveForm, batchNo: e.target.value })} /></label>
          <label>تاريخ الانتهاء
            <input type="date" value={moveForm.expiryDate}
              onChange={(e) => setMoveForm({ ...moveForm, expiryDate: e.target.value })} /></label>
          <label>سعر تكلفة العلبة
            <input type="number" step="0.01" min="0" value={moveForm.costPrice}
              onChange={(e) => setMoveForm({ ...moveForm, costPrice: e.target.value })} /></label>
          <label>المورد
            <input value={moveForm.supplier}
              onChange={(e) => setMoveForm({ ...moveForm, supplier: e.target.value })} /></label>
          <label>حد إعادة الطلب
            <input type="number" step="0.001" min="0" value={moveForm.reorderPoint}
              onChange={(e) => setMoveForm({ ...moveForm, reorderPoint: e.target.value })} /></label>
          <label>كمية إعادة الطلب
            <input type="number" step="0.001" min="0" value={moveForm.reorderQty}
              onChange={(e) => setMoveForm({ ...moveForm, reorderQty: e.target.value })} /></label>
        </div>
        <button className="primary" disabled={!!busy}
          onClick={() => void submitMovement()}>
          {busy === 'movement' ? 'بيتسجل…' : 'تسجيل الحركة في الدفتر'}</button>
      </article>

      <article className="card">
        <h3>جرد المخزون</h3>
        <p className="muted">اكتب الكمية الفعلية على الرف. الجرد نفسه ما بيغيرش المخزون؛ الفروق بتتطبق بس لما المالك أو المدير يعتمدها، ومرة واحدة.</p>
        <table><thead><tr><th>الدواء</th><th>على النظام</th><th>الفعلي</th><th>الفرق</th></tr></thead>
          <tbody>{items.slice(0, 500).map((i) => {
            const actual = counted[i.id] === undefined || counted[i.id] === ''
              ? i.qty : Number(counted[i.id]);
            return <tr key={i.id}><td>{i.name}</td><td>{i.qty}</td>
              <td><input type="number" step="0.001" min="0" style={{ width: 90 }}
                aria-label={`الكمية الفعلية ${i.name}`}
                value={counted[i.id] ?? ''} placeholder={String(i.qty)}
                onChange={(e) => setCounted({ ...counted, [i.id]: e.target.value })} /></td>
              <td>{Number.isFinite(actual) ? Math.round((actual - i.qty) * 1000) / 1000 : '—'}</td></tr>;
          })}</tbody></table>
        <button className="primary" disabled={!!busy || !items.length}
          onClick={() => void submitCount()}>
          {busy === 'count' ? 'بيتعمل…' : 'إنشاء جلسة جرد'}</button>
        <h4>جلسات الجرد</h4>
        <label>سبب الرفض (عند الرفض)
          <input value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)} /></label>
        {sessions.length === 0 && <p className="muted">لسه مفيش جلسات جرد.</p>}
        {sessions.map((s: any) => (
          <div key={s.id} className="row between wrap">
            <span>{dayOf(s.createdAt)} — {s.status === 'pending_approval'
              ? 'مستنية اعتماد' : s.status === 'approved' ? 'اتعتمدت' : 'اترفضت'}
              {' '}· أصناف {s.summary?.counted ?? s.lines?.length ?? 0}
              {' '}· عجز {s.summary?.shortage ?? 0} · زيادة {s.summary?.surplus ?? 0}
              {' '}· قيمة الفرق {egp(s.summary?.varianceValueEgp ?? 0)}</span>
            {s.status === 'pending_approval' && <span className="row">
              <button className="primary" disabled={!!busy}
                onClick={() => void decide(s.id, 'approve')}>اعتماد الفروق</button>
              <button disabled={!!busy}
                onClick={() => void decide(s.id, 'reject')}>رفض</button>
            </span>}
          </div>
        ))}
      </article>

      <article className="card">
        <h3>دفتر حركات المخزون</h3>
        {movements.length === 0 && <p className="muted">مفيش حركات في الفترة دي.</p>}
        <table><thead><tr><th>التاريخ</th><th>الدواء</th><th>النوع</th>
          <th>الحركة</th><th>قبل ← بعد</th><th>السبب</th></tr></thead>
          <tbody>{movements.map((m: any) => (
            <tr key={m.id}><td>{dayOf(m.createdAt)}</td><td>{m.medName}</td>
              <td>{MOVEMENT_TYPE_LABELS[m.type] || m.type}</td>
              <td>{m.deltaBoxes > 0 ? '+' : ''}{m.deltaBoxes} علبة</td>
              <td>{m.beforeBoxes} ← {m.afterBoxes}</td><td>{m.reason}</td></tr>
          ))}</tbody></table>
        {nextCursor && <button disabled={!!busy}
          onClick={() => void moreMovements()}>حركات أقدم</button>}
      </article>

      <article className="card">
        <h3>المبيعات اليومية (من الخادم)</h3>
        {!sales && <p className="muted">لسه ما اتحملتش المبيعات.</p>}
        {sales && <>
          <div className="kpis">
            <div><strong>{sales.totals?.orders ?? 0}</strong><span>طلبات متسلمة</span></div>
            <div><strong>{egp(sales.totals?.netEgp ?? 0)}</strong><span>صافي المبيعات</span></div>
            <div><strong>{egp(sales.totals?.returnsEgp ?? 0)}</strong><span>مرتجعات</span></div>
            <div><strong>{sales.totals?.costKnown
              ? egp(sales.totals?.profitEgp ?? 0) : 'غير معروف'}</strong>
              <span>الربح (بعد التكلفة)</span></div>
          </div>
          <table><thead><tr><th>اليوم</th><th>طلبات</th><th>صافي</th>
            <th>مرتجعات</th><th>ربح</th></tr></thead>
            <tbody>{(sales.days || []).map((d: any) => (
              <tr key={d.day}><td>{d.day}</td><td>{d.orders}</td>
                <td>{egp(d.netEgp)}</td><td>{egp(d.returnsEgp)}</td>
                <td>{d.costKnown ? egp(d.profitEgp) : 'غير معروف'}</td></tr>
            ))}</tbody></table>
          <p className="muted">الربح بيتحسب من سعر التكلفة وقت الخصم. المبيعات اللي قبل تسجيل التكلفة ربحها «غير معروف» ومش بيتحسب بتخمين.</p>
        </>}
      </article>
    </section>
  );
}
