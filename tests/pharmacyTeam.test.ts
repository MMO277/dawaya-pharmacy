import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  TEAM_ROLE_OPTIONS, assignTeamRole, assignableTeamRole, canManageTeam,
  isValidDawayaCode, listTeamMembers, lookupTeamPerson, normalizeDawayaCode,
  removeTeamMember, suspendTeamMember, teamRoleLabel, teamStatusLabel,
} from '../src/pharmacyTeam.ts';
import { can } from '../src/permissions.ts';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const fakeResp = (ok: boolean, status: number, data: any) =>
  ({ ok, status, json: async () => data }) as Response;
const BASE = 'https://dawaya.online';

function teamSection(): string {
  const app = read('src/App.tsx');
  const start = app.indexOf('// ---- «فريق العمل»');
  const end = app.indexOf('function Account(', start);
  assert.ok(start >= 0 && end > start, 'team section present');
  return app.slice(start, end);
}

test('«فريق العمل» is pharmacy-owner only: manager/pharmacist/employee/courier/platform never see it', () => {
  assert.equal(canManageTeam('pharmacy_owner'), true);
  assert.equal(can('pharmacy_owner', 'manageTeam'), true);
  for (const role of ['pharmacy_manager', 'pharmacist', 'pharmacy_employee',
    'courier', 'owner', 'super_admin', 'admin', 'chain_owner',
    'regional_manager', 'customer', '']) {
    assert.equal(canManageTeam(role), false, role);
    assert.equal(can(role, 'manageTeam'), false, role);
  }
  const app = read('src/App.tsx');
  // Tab hidden for non-owners, render double-gated, component itself
  // re-checks before fetching or rendering anything.
  assert.ok(app.includes("{ id: 'team', label: 'فريق العمل', show: canManageTeam(staffRole) }"));
  assert.ok(app.includes("{activeTab === 'team' && canManageTeam(staffRole) && ("));
  const section = teamSection();
  assert.ok(section.includes('if (!canManageTeam(staffRole)) return null;'));
  assert.ok(section.includes('if (!canManageTeam(staffRole) || loadingRef.current) return false;'));
  assert.ok(section.indexOf('canManageTeam') < section.indexOf('listTeamMembers({'));
});

test('role choice uses the unified SmartChoiceSelect — no native <select> in the team section', () => {
  const section = teamSection();
  assert.doesNotMatch(section, /<select[\s>]/);
  assert.ok(section.includes('<SmartChoiceSelect'));
  assert.ok(section.includes('options={TEAM_ROLE_OPTIONS}'));
  // Approved shape: the four roles with their plain-Masri scope lines.
  assert.deepEqual(TEAM_ROLE_OPTIONS.map((o) => o.value),
    ['manager', 'pharmacist', 'employee', 'courier']);
  assert.deepEqual(TEAM_ROLE_OPTIONS.map((o) => o.label), [
    'مدير — تشغيل ودفع وتقارير',
    'صيدلي — قرارات وشات وروشتات',
    'موظف — عرض وتجهيز بس',
    'مندوب — طلباته المعينة بس',
  ]);
});

test('list posts {action:list} with bearer token and normalizes members', async () => {
  let seen: any;
  const r = await listTeamMembers({
    idToken: 'tok', baseUrl: `${BASE}/`,
    fetchFn: (async (url: any, opts: any) => {
      seen = { url, opts };
      return fakeResp(true, 200, {
        ok: true, pharmacyId: 'ph1',
        members: [
          { uid: 'u1', name: 'أحمد', code: 'dw-abcde-fghjk', role: 'pharmacist', status: 'active' },
          { uid: '', name: 'من غير uid', code: 'DW-123456', role: 'employee', status: 'active' },
          'junk',
        ],
      });
    }) as any,
  });
  assert.equal(seen.url, `${BASE}/api/pharmacy/team`);
  assert.equal(seen.opts.method, 'POST');
  assert.equal(seen.opts.headers.Authorization, 'Bearer tok');
  assert.equal(seen.opts.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(seen.opts.body), { action: 'list' });
  assert.equal(r.ok, true);
  assert.equal(r.pharmacyId, 'ph1');
  assert.deepEqual(r.members, [
    { uid: 'u1', name: 'أحمد', code: 'DW-ABCDE-FGHJK', role: 'pharmacist', status: 'active' },
  ]);
});

test('lookup posts the normalized code and returns name/current role for confirmation', async () => {
  let seen: any;
  const r = await lookupTeamPerson({
    idToken: 'tok', baseUrl: BASE, code: ' dw-abcde-fghjk ',
    fetchFn: (async (url: any, opts: any) => {
      seen = { url, opts };
      return fakeResp(true, 200, {
        ok: true,
        person: { name: 'سارة', code: 'DW-ABCDE-FGHJK', currentRole: 'employee', currentPharmacyId: 'ph9' },
      });
    }) as any,
  });
  assert.deepEqual(JSON.parse(seen.opts.body), { action: 'lookup', code: 'DW-ABCDE-FGHJK' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.person, {
    name: 'سارة', code: 'DW-ABCDE-FGHJK', currentRole: 'employee', currentPharmacyId: 'ph9',
  });
});

test('assign/suspend/remove post exactly the contract bodies', async () => {
  const seen: any[] = [];
  const fetchFn = (async (url: any, opts: any) => {
    seen.push({ url, body: JSON.parse(opts.body) });
    return fakeResp(true, 200, {
      ok: true,
      member: { uid: 'u2', name: 'منى', code: 'DW-123456', role: 'manager', status: 'active' },
    });
  }) as any;
  const assigned = await assignTeamRole({
    idToken: 'tok', baseUrl: BASE, code: 'dw-123456', role: 'manager', fetchFn,
  });
  const suspended = await suspendTeamMember({ idToken: 'tok', baseUrl: BASE, uid: 'u2', fetchFn });
  const removed = await removeTeamMember({ idToken: 'tok', baseUrl: BASE, uid: 'u2', fetchFn });
  assert.deepEqual(seen.map((s) => s.body), [
    { action: 'assign', code: 'DW-123456', role: 'manager' },
    { action: 'suspend', uid: 'u2' },
    { action: 'remove', uid: 'u2' },
  ]);
  assert.ok(seen.every((s) => s.url === `${BASE}/api/pharmacy/team`));
  assert.equal(assigned.ok, true);
  assert.equal(assigned.member?.role, 'manager');
  assert.equal(suspended.ok, true);
  assert.equal(removed.ok, true);
});

test('server Arabic error is surfaced as-is with its machine code — never fake success', async () => {
  const r = await assignTeamRole({
    idToken: 'tok', baseUrl: BASE, code: 'DW-123456', role: 'courier',
    fetchFn: (async () => fakeResp(false, 403, {
      ok: false, error: 'الشخص ده مربوط بصيدلية تانية ومينفعش يتنقل من هنا.', code: 'OTHER_PHARMACY',
    })) as any,
  });
  assert.equal(r.ok, false);
  assert.equal(r.message, 'الشخص ده مربوط بصيدلية تانية ومينفعش يتنقل من هنا.');
  assert.equal(r.error, 'OTHER_PHARMACY');
});

test('fail closed: bare 404 (route not live yet), missing ok flag, HTTP error, network error', async () => {
  const notLive = await listTeamMembers({
    idToken: 'tok', baseUrl: BASE,
    fetchFn: (async () => fakeResp(false, 404, {})) as any,
  });
  assert.equal(notLive.ok, false);
  assert.match(notLive.message, /لسه مش متاحة على الخادم/);
  assert.match(notLive.message, /مفيش حاجة اتغيرت/);

  const noOkFlag = await suspendTeamMember({
    idToken: 'tok', baseUrl: BASE, uid: 'u1',
    fetchFn: (async () => fakeResp(true, 200, { status: 'suspended' })) as any,
  });
  assert.equal(noOkFlag.ok, false);

  const httpErr = await removeTeamMember({
    idToken: 'tok', baseUrl: BASE, uid: 'u1',
    fetchFn: (async () => fakeResp(false, 500, { ok: true })) as any,
  });
  assert.equal(httpErr.ok, false);

  const network = await lookupTeamPerson({
    idToken: 'tok', baseUrl: BASE, code: 'DW-123456',
    fetchFn: (async () => { throw new Error('offline'); }) as any,
  });
  assert.equal(network.ok, false);
  assert.equal(network.error, 'NETWORK');
  assert.match(network.message, /مفيش اتصال/);
});

test('invalid code/role/uid and missing token never reach the network', async () => {
  let calls = 0;
  const fetchFn = (async () => { calls += 1; return fakeResp(true, 200, { ok: true }); }) as any;
  for (const code of ['', '123456', 'DW-', 'DW-!', 'XX-123456']) {
    const r = await lookupTeamPerson({ idToken: 'tok', baseUrl: BASE, code, fetchFn });
    assert.equal(r.ok, false, code);
    assert.equal(r.error, 'INVALID_CODE', code);
  }
  const badRole = await assignTeamRole({
    idToken: 'tok', baseUrl: BASE, code: 'DW-123456', role: 'owner' as any, fetchFn,
  });
  assert.equal(badRole.ok, false);
  assert.equal(badRole.error, 'INVALID_ROLE');
  const badUid = await suspendTeamMember({ idToken: 'tok', baseUrl: BASE, uid: '  ', fetchFn });
  assert.equal(badUid.ok, false);
  const noToken = await listTeamMembers({ idToken: '', baseUrl: BASE, fetchFn });
  assert.equal(noToken.ok, false);
  assert.equal(noToken.error, 'NO_ID_TOKEN');
  assert.equal(calls, 0);
});

test('code normalization and role/status labels read both server vocabularies', () => {
  assert.equal(normalizeDawayaCode(' dw-abcde - fghjk '), 'DW-ABCDE-FGHJK');
  assert.equal(isValidDawayaCode('DW-123456'), true);
  assert.equal(isValidDawayaCode('DW-ABCDE-FGHJK'), true);
  assert.equal(isValidDawayaCode('DW-'), false);
  assert.equal(teamRoleLabel('manager'), 'مدير');
  assert.equal(teamRoleLabel('pharmacy_manager'), 'مدير');
  assert.equal(teamRoleLabel('pharmacy_employee'), 'موظف');
  assert.equal(teamRoleLabel('courier'), 'مندوب');
  assert.equal(teamRoleLabel('pharmacy_owner'), 'صاحب الصيدلية');
  assert.equal(teamRoleLabel(''), 'مش مربوط بدور حاليًا');
  assert.equal(assignableTeamRole('pharmacy_manager'), 'manager');
  assert.equal(assignableTeamRole('pharmacy_owner'), null);
  assert.equal(teamStatusLabel('active'), 'نشط');
  assert.equal(teamStatusLabel('suspended'), 'موقوف مؤقتًا');
});

test('UI flow: confirm before assign/suspend/remove, honest empty state, offline fails closed', () => {
  const section = teamSection();
  assert.ok(section.includes('window.confirm(confirmText)'));
  assert.ok(section.includes('إيقاف دور'));
  assert.ok(section.includes('إزالة دور'));
  assert.ok(section.includes('تغيير الدور'));
  assert.ok(section.includes('لسه مفيش أعضاء في فريق العمل'));
  // Empty state only after a successful load — a failed load shows the
  // error, never a fake "empty team".
  assert.ok(section.includes('loaded && members.length === 0'));
  assert.ok(section.includes('listError'));
  // Offline: writes blocked with Arabic copy, nothing claimed saved.
  assert.ok(section.includes('writesBlocked'));
  assert.ok(section.includes('مفيش اتصال دلوقتي، فمفيش حاجة اتغيرت'));
  assert.ok(section.includes('بيانات فريق العمل مش محفوظة على الجهاز'));
  // Changing the typed code invalidates the looked-up person, so the
  // owner can never confirm one person and assign another.
  assert.ok(section.includes('setCode(e.target.value); setPerson(null)'));
  // Another pharmacy's team is never rendered under this account.
  assert.ok(section.includes('r.pharmacyId !== pharmacyId'));
});

test('team personal data is never cached on the device', () => {
  const section = teamSection();
  const client = read('src/pharmacyTeam.ts');
  for (const src of [section, client]) {
    assert.doesNotMatch(src, /localStorage\.|sessionStorage\.|indexedDB\.|saveOfflineSnapshot\(/);
  }
  // State wiped on unmount; parent remounts on identity/tenant switch.
  assert.ok(section.includes('return () => { setMembers([]); setPerson(null); setCode(\'\'); };'));
  const app = read('src/App.tsx');
  assert.ok(app.includes("key={`${user?.uid || ''}:${pharmacyId}:${staffRole}`}"));
});
