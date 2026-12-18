import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalPharmacyIdForApplication,
  resolveCanonicalPharmacyId,
  findDuplicateApplication,
  buildOperatingStatusPatch,
  shouldApplyRemoteOperatingStatus,
  PHARMACY_SELF_SYNC_FIELDS,
} from '../src/pharmacyRegistry.ts';

test('canonical id is deterministic per application (re-approval cannot mint a second pharmacy)', () => {
  assert.equal(canonicalPharmacyIdForApplication('pharm_app_abc'), 'pharm_pharm_app_abc');
  assert.equal(canonicalPharmacyIdForApplication('pharm_pharm_app_abc'), 'pharm_pharm_app_abc');
  assert.throws(() => canonicalPharmacyIdForApplication(''));
});

test('canonical resolution prefers explicit stamps over document id', () => {
  assert.equal(resolveCanonicalPharmacyId({ id: 'legacy1', canonicalPharmacyId: 'pharm_x' }), 'pharm_x');
  assert.equal(resolveCanonicalPharmacyId({ id: 'legacy1', approvedPharmacyId: 'pharm_y' }), 'pharm_y');
  assert.equal(resolveCanonicalPharmacyId({ pharmacyId: 'pharm_z' }), 'pharm_z');
  assert.equal(resolveCanonicalPharmacyId({ id: 'only-id' }), 'only-id');
  assert.equal(resolveCanonicalPharmacyId(null), '');
});

test('duplicate pending application by same applicant is blocked', () => {
  const dup = findDuplicateApplication(
    { applicantUid: 'u1', licenseNumber: 'LIC-9' },
    [{ id: 'a1', applicantUid: 'u1', licenseNumber: 'OTHER', status: 'pending_review' }],
  );
  assert.deepEqual(dup, { id: 'a1', reason: 'same-applicant-pending' });
});

test('duplicate pending application by same license (normalized) is blocked', () => {
  const dup = findDuplicateApplication(
    { applicantUid: 'u2', licenseNumber: 'lic 9' },
    [{ id: 'a1', applicantUid: 'u1', licenseNumber: 'LIC-9', status: 'pending_review' }],
  );
  assert.equal(dup?.reason, 'same-license-pending');
});

test('already-approved applicant/license must sign in, not re-apply', () => {
  const dup = findDuplicateApplication(
    { applicantUid: 'u1', licenseNumber: 'X' },
    [{ id: 'a1', applicantUid: 'u1', licenseNumber: 'Y', status: 'approved' }],
  );
  assert.equal(dup?.reason, 'already-approved');
});

test('rejected application does not block a fresh attempt', () => {
  assert.equal(
    findDuplicateApplication(
      { applicantUid: 'u1', licenseNumber: 'LIC-9' },
      [{ id: 'a1', applicantUid: 'u1', licenseNumber: 'LIC-9', status: 'rejected' }],
    ),
    null,
  );
});

test('operating-status patch contains only self-sync fields, never verification fields', () => {
  const patch = buildOperatingStatusPatch('busy', 35, 123);
  assert.deepEqual(patch, { operatingStatus: 'busy', prepMinutes: 35, updatedAt: 123 });
  for (const k of Object.keys(patch)) assert.ok((PHARMACY_SELF_SYNC_FIELDS as readonly string[]).includes(k));
  assert.throws(() => buildOperatingStatusPatch('verified' as never, 10, 1));
});

test('stale remote operating status cannot override a newer local change', () => {
  assert.equal(shouldApplyRemoteOperatingStatus({ operatingStatus: 'open', updatedAt: 100 }, 200), null);
  assert.equal(shouldApplyRemoteOperatingStatus({ operatingStatus: 'closed', updatedAt: 300 }, 200), 'closed');
  assert.equal(shouldApplyRemoteOperatingStatus({ operatingStatus: 'bogus', updatedAt: 300 }, 0), null);
  assert.equal(shouldApplyRemoteOperatingStatus(null, 0), null);
});
