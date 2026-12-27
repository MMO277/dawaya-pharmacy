import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  LEGACY_ORDER_CHAT_FIELDS, ORDER_CHAT_COLLECTION, ORDER_CHAT_TTL_MS,
  canSendOrderChat, canViewOrderChat, orderChatViewMessages,
  planOrderChatReply, stripLegacyOrderChatFields,
} from '../src/orderChat.ts';
import { buildOfflineSnapshot } from '../src/offlineSnapshot.ts';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const NOW = 1_800_000_000_000;
const base = {
  orderId: 'ord-1', patientUid: 'patient-1', expectedPharmacyId: 'ph-1',
  staffRole: 'pharmacist', text: 'طلبك بيتجهز دلوقتي.', now: NOW, messageId: 'm-1',
};
const chatDoc = {
  orderId: 'ord-1', patientUid: 'patient-1', pharmacyId: 'ph-1',
  messages: [
    { id: 'a', sender: 'patient', text: 'فين الطلب؟', time: '10:00', sentAt: NOW - 60_000 },
    { id: 'b', sender: 'pharmacist', text: 'بنجهزه', time: '10:01', sentAt: NOW - 30_000 },
  ],
  chatExpiresAt: NOW + 1_000, createdAt: NOW - 60_000, updatedAt: NOW - 30_000,
};

test('legacy order.chat is stripped before screens/state/snapshot, input untouched', () => {
  const raw: Record<string, unknown> = {
    id: 'ord-1', pharmacyId: 'ph-1', status: 'accepted', total: 250,
    chat: [{ sender: 'patient', text: 'LEGACY-SECRET' }],
    chatExpiresAt: NOW, chatClearedAt: NOW, chatContentPurgedAt: NOW,
  };
  const stripped = stripLegacyOrderChatFields(raw);
  for (const field of LEGACY_ORDER_CHAT_FIELDS) assert.ok(!(field in stripped), field);
  assert.equal(stripped.status, 'accepted');
  assert.equal(stripped.total, 250);
  assert.ok(!JSON.stringify(stripped).includes('LEGACY-SECRET'));
  // Input not mutated (the Firestore snapshot object stays as delivered).
  assert.ok('chat' in raw);
});

test('order chat renders only from commerceOrderChats of this pharmacy', () => {
  assert.equal(ORDER_CHAT_COLLECTION, 'commerceOrderChats');
  assert.deepEqual(orderChatViewMessages(chatDoc, 'ph-1'), [
    { from: 'customer', text: 'فين الطلب؟', time: '10:00' },
    { from: 'pharmacy', text: 'بنجهزه', time: '10:01' },
  ]);
  // Another pharmacy's document, or no binding: fail closed, never shown.
  assert.equal(orderChatViewMessages(chatDoc, 'ph-2'), null);
  assert.equal(orderChatViewMessages(chatDoc, ''), null);
  assert.equal(orderChatViewMessages(null, 'ph-1'), null);
  // Unknown senders / empty text are ignored, never invented.
  const dirty = { ...chatDoc, messages: [
    { sender: 'courier', text: 'أنا المندوب', sentAt: NOW },
    { sender: 'admin', text: 'إدارة', sentAt: NOW },
    { sender: 'patient', text: '  ', sentAt: NOW },
    { sender: 'patient', text: 'تمام', sentAt: NOW },
  ] };
  assert.deepEqual(orderChatViewMessages(dirty, 'ph-1'),
    [{ from: 'customer', text: 'تمام', time: '' }]);
});

test('reply plan appends exactly one pharmacist message, expiry only slides forward', () => {
  const plan = planOrderChatReply({ ...base, chatDoc });
  assert.equal(plan.kind, 'update');
  if (plan.kind !== 'update') return;
  assert.deepEqual(Object.keys(plan).sort(), ['chatExpiresAt', 'kind', 'messages', 'updatedAt']);
  assert.equal(plan.messages.length, 3);
  assert.deepEqual(plan.messages.slice(0, 2), chatDoc.messages);
  assert.deepEqual(plan.messages[2], {
    id: 'm-1', sender: 'pharmacist', text: 'طلبك بيتجهز دلوقتي.', time: 'الآن', sentAt: NOW,
  });
  assert.equal(plan.chatExpiresAt, NOW + ORDER_CHAT_TTL_MS);
  assert.equal(plan.updatedAt, NOW);
  // A later existing expiry is never shortened.
  const later = planOrderChatReply({
    ...base, chatDoc: { ...chatDoc, chatExpiresAt: NOW + ORDER_CHAT_TTL_MS + 5_000 },
  });
  assert.equal(later.kind === 'update' && later.chatExpiresAt, NOW + ORDER_CHAT_TTL_MS + 5_000);
});

test('legacy order with no chat document plans the bound create, exact rules shape', () => {
  const plan = planOrderChatReply({ ...base, chatDoc: null });
  assert.deepEqual(plan, {
    kind: 'create', orderId: 'ord-1', patientUid: 'patient-1', pharmacyId: 'ph-1',
    messages: [{ id: 'm-1', sender: 'pharmacist', text: 'طلبك بيتجهز دلوقتي.', time: 'الآن', sentAt: NOW }],
    chatExpiresAt: NOW + ORDER_CHAT_TTL_MS, createdAt: NOW, updatedAt: NOW,
  });
  // No patient binding known: fail closed instead of an unbound create.
  assert.throws(
    () => planOrderChatReply({ ...base, chatDoc: null, patientUid: '' }),
    /order-chat-not-found/,
  );
});

test('employee is view-only: can view, can never send (planner re-checks role)', () => {
  assert.equal(canViewOrderChat('pharmacy_employee'), true);
  assert.equal(canSendOrderChat('pharmacy_employee'), false);
  assert.throws(
    () => planOrderChatReply({ ...base, chatDoc, staffRole: 'pharmacy_employee' }),
    /order-chat-view-only/,
  );
  assert.throws(
    () => planOrderChatReply({ ...base, chatDoc: null, staffRole: 'pharmacy_employee' }),
    /order-chat-view-only/,
  );
  for (const role of ['pharmacy_owner', 'pharmacy_manager', 'pharmacist']) {
    assert.equal(canSendOrderChat(role), true, role);
    assert.equal(planOrderChatReply({ ...base, chatDoc, staffRole: role }).kind, 'update', role);
  }
  // Platform admin alone: no view, no send.
  for (const role of ['owner', 'super_admin', 'admin', 'chain_owner', '']) {
    assert.equal(canViewOrderChat(role), false, role);
    assert.equal(canSendOrderChat(role), false, role);
  }
});

test('reply plan fails closed: other pharmacy, spam interval, cap, empty text', () => {
  assert.throws(
    () => planOrderChatReply({ ...base, chatDoc: { ...chatDoc, pharmacyId: 'ph-2' } }),
    /order-chat-other-pharmacy/,
  );
  assert.throws(
    () => planOrderChatReply({ ...base, chatDoc, now: NOW - 29_000 }),
    /order-chat-too-fast/,
  );
  const full = { ...chatDoc, messages: Array.from({ length: 500 }, (_, i) => (
    { id: `m${i}`, sender: 'patient', text: 'x', sentAt: NOW - 100_000 + i })) };
  assert.throws(() => planOrderChatReply({ ...base, chatDoc: full }), /order-chat-full/);
  assert.throws(
    () => planOrderChatReply({ ...base, chatDoc, text: '   ' }),
    /order-chat-invalid-text/,
  );
});

test('offline snapshot stays without chat even when orders carry chat fields', async () => {
  const snap = await buildOfflineSnapshot({
    uid: 'uid-pharmacy-a', pharmacyId: 'ph-1', staffRole: 'pharmacist',
    operatingStatus: 'open',
    orders: [{
      id: 'ord-1', status: 'accepted', total: 250, createdAtMs: 123,
      patientUid: 'PATIENT-UID-SECRET', customer: 'Patient Name',
      chat: [{ sender: 'patient', text: 'ORDER-CHAT-SECRET' }],
      chatExpiresAt: NOW, messages: [{ text: 'ORDER-CHAT-SECRET' }],
    }],
    inventory: [],
  });
  assert.ok(snap);
  assert.deepEqual(snap.orders, [{ id: 'ord-1', status: 'accepted', total: 250, createdAtMs: 123 }]);
  const text = JSON.stringify(snap);
  for (const secret of ['ORDER-CHAT-SECRET', 'PATIENT-UID-SECRET', 'Patient Name', 'chatExpiresAt']) {
    assert.ok(!text.includes(secret), secret);
  }
});

test('App wiring: order chat only via commerceOrderChats, never order.chat', () => {
  const app = read('src/App.tsx');
  // Listener + send target the separated collection, pharmacy-scoped.
  assert.ok(app.includes("collection(db, ORDER_CHAT_COLLECTION), where('pharmacyId', '==', pharmacyId)"));
  assert.ok(app.includes('doc(db, ORDER_CHAT_COLLECTION, thread.orderId)'));
  assert.ok(app.includes('planOrderChatReply({'));
  assert.ok(app.includes('stripLegacyOrderChatFields({ id: x.id, ...x.data() })'));
  // No read of legacy embedded chat anywhere in the app sources.
  for (const file of ['src/App.tsx', 'src/orderActions.ts', 'src/orderDecisions.ts',
    'src/deliverySync.ts', 'src/trustedOrderAcceptClient.ts', 'src/offlineSnapshot.ts']) {
    const code = read(file);
    assert.ok(!/\.chat\b/.test(code), `${file} must not read .chat`);
    assert.ok(!/chatExpiresAt/.test(code), `${file} must not touch chatExpiresAt`);
  }
  // The only chat write targets are the Rx thread and the order-chat doc:
  // no updateDoc/setDoc of chat fields onto commerceOrders.
  assert.ok(!/doc\(db, 'commerceOrders'[^)]*\)[^;]*chat/.test(app));
  // Employee view-only in the UI gate shared by Rx + order chat.
  assert.ok(app.includes("const canSend = can(staffRole, 'sendChat');"));
  assert.ok(app.includes('disabled={!canSend || sending || quoting}'));
  // Order chats clear with the rest of private state (logout/identity).
  assert.ok((app.match(/setOrderChats\(\[\]\)/g) || []).length >= 4);
});
