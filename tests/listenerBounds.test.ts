import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTIVE_REMOTE_ORDER_STATUSES,
  ORDER_RX_LISTENER_WINDOW_MS,
  isMissingIndexError,
  listenerWindowCutoff,
  shouldRunPeriodicSync,
  unionListenerDocs,
} from '../src/listenerBounds.ts';

test('window cutoff is exactly 180 days before now', () => {
  const now = 1_800_000_000_000;
  assert.equal(listenerWindowCutoff(now), now - ORDER_RX_LISTENER_WINDOW_MS);
  assert.equal(ORDER_RX_LISTENER_WINDOW_MS, 180 * 24 * 60 * 60 * 1000);
});

test('only a missing composite index may fall back; permission never does', () => {
  assert.equal(isMissingIndexError({ code: 'failed-precondition', message: 'The query requires an index' }), true);
  assert.equal(isMissingIndexError({ code: 'permission-denied', message: 'requires an index' }), false);
  assert.equal(isMissingIndexError({ code: 'unauthenticated' }), false);
  assert.equal(isMissingIndexError(null), false);
  assert.equal(isMissingIndexError(new Error('offline')), false);
});

test('union keeps a doc that left the active set but is still recent', () => {
  const active = new Map([['o2', { id: 'o2', status: 'pending' }]]);
  const recent = new Map([
    ['o1', { id: 'o1', status: 'delivered' }],
    ['o2', { id: 'o2', status: 'pending' }],
  ]);
  const union = unionListenerDocs([active, recent]);
  assert.deepEqual(union.map((o) => o.id).sort(), ['o1', 'o2']);
});

test('periodic sync stops while the tab is hidden', () => {
  assert.equal(shouldRunPeriodicSync('hidden'), false);
  assert.equal(shouldRunPeriodicSync('visible'), true);
  assert.equal(shouldRunPeriodicSync(undefined), true);
});

test('failed-delivery orders stay on the active working list', () => {
  for (const s of ['failed_delivery', 'delivery_failed', 'not_received']) {
    assert.ok((ACTIVE_REMOTE_ORDER_STATUSES as readonly string[]).includes(s), s);
  }
});
