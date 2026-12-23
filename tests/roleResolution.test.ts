import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveStaffRole } from '../src/roleResolution.ts';

const base = { uid: 'u1', email: 'staff@pharmacy.eg', emailVerified: true };

test('owner comes from roles/{uid}, no hardcoded email needed', () => {
  const r = resolveStaffRole({ ...base, email: 'anyone@example.com', roleDoc: { role: 'owner' } });
  assert.equal(r.role, 'owner');
});

test('owner claim flag resolves to owner', () => {
  assert.equal(resolveStaffRole({ ...base, claims: { owner: true } }).role, 'owner');
  assert.equal(resolveStaffRole({ ...base, claims: { role: 'super_admin' } }).role, 'super_admin');
});

test('pharmacy staff bound by commerceStaffRoles email document', () => {
  const r = resolveStaffRole({
    ...base,
    staffDoc: { email: 'staff@pharmacy.eg', role: 'pharmacist', pharmacyId: 'ph-9' },
  });
  assert.deepEqual(r, { role: 'pharmacist', pharmacyId: 'ph-9' });
});

test('staff document without role but with pharmacyId means least privilege, not owner', () => {
  const r = resolveStaffRole({ ...base, staffDoc: { email: base.email, pharmacyId: 'ph-2' } });
  assert.deepEqual(r, { role: 'pharmacy_employee', pharmacyId: 'ph-2' });
});

test('main-rules spelling employee canonicalizes to pharmacy_employee', () => {
  const r = resolveStaffRole({ ...base, roleDoc: { role: 'employee', pharmacyId: 'ph-3' } });
  assert.deepEqual(r, { role: 'pharmacy_employee', pharmacyId: 'ph-3' });
});

test('chain_owner / regional_manager are not platform admins', () => {
  assert.equal(resolveStaffRole({ ...base, roleDoc: { role: 'chain_owner' } }).role, 'chain_owner');
  assert.equal(resolveStaffRole({ ...base, claims: { role: 'regional_manager' } }).role, 'regional_manager');
});

test('unverified email cannot inherit an email-keyed staff binding', () => {
  const r = resolveStaffRole({
    ...base, emailVerified: false,
    staffDoc: { email: base.email, role: 'pharmacy_owner', pharmacyId: 'ph-2' },
  });
  assert.deepEqual(r, { role: '', pharmacyId: '' });
});

test('staff binding cannot re-point an account bound to another pharmacy', () => {
  const r = resolveStaffRole({
    ...base,
    roleDoc: { role: 'pharmacist', pharmacyId: 'ph-1' },
    staffDoc: { email: base.email, role: 'pharmacy_owner', pharmacyId: 'ph-2' },
  });
  assert.deepEqual(r, { role: '', pharmacyId: '' });
});

test('deactivated roles document revokes stale claims', () => {
  const r = resolveStaffRole({
    ...base, claims: { role: 'pharmacy_owner', pharmacyId: 'ph-1' },
    roleDoc: { role: 'pharmacy_owner', pharmacyId: 'ph-1', active: false },
  });
  assert.deepEqual(r, { role: '', pharmacyId: '' });
});

test('staff document cannot grant admin/owner (rules do not trust it for that)', () => {
  const r = resolveStaffRole({
    ...base,
    staffDoc: { email: base.email, role: 'owner', pharmacyId: 'ph-2' },
  });
  assert.notEqual(r.role, 'owner');
});

test('staff document cannot downgrade an admin from roles/{uid}', () => {
  const r = resolveStaffRole({
    ...base,
    roleDoc: { role: 'admin' },
    staffDoc: { email: base.email, role: 'pharmacist', pharmacyId: 'ph-2' },
  });
  assert.equal(r.role, 'admin');
  assert.equal(r.pharmacyId, 'ph-2');
});

test('staff document naming another person is ignored', () => {
  const r = resolveStaffRole({
    ...base,
    staffDoc: { email: 'other@pharmacy.eg', role: 'pharmacy_owner', pharmacyId: 'ph-2' },
  });
  assert.deepEqual(r, { role: '', pharmacyId: '' });
  const r2 = resolveStaffRole({
    ...base,
    staffDoc: { uid: 'someone-else', role: 'pharmacy_owner', pharmacyId: 'ph-2' },
  });
  assert.deepEqual(r2, { role: '', pharmacyId: '' });
});

test('inactive role/staff documents are ignored', () => {
  const r = resolveStaffRole({
    ...base,
    roleDoc: { role: 'owner', active: false },
    staffDoc: { email: base.email, role: 'pharmacist', pharmacyId: 'ph-2', active: false },
  });
  assert.deepEqual(r, { role: '', pharmacyId: '' });
});

test('ordinary signed-in user gets no staff role (fail secure)', () => {
  assert.deepEqual(resolveStaffRole({ ...base }), { role: '', pharmacyId: '' });
  assert.deepEqual(
    resolveStaffRole({ ...base, claims: { role: 'customer' }, roleDoc: { role: 'customer' } }),
    { role: '', pharmacyId: '' },
  );
});
