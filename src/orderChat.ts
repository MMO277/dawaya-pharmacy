/*
 * Order chat (commerceOrderChats/{orderId}) — pharmacy side.
 *
 * Separation (2026-12-27): patient–pharmacy order messages live ONLY in
 * commerceOrderChats/{orderId}, never inside commerceOrders/{orderId}.
 * The assigned courier reads the whole order document for delivery, so
 * chat stored on it was courier-readable. Main Dawaya owns the schema
 * and firestore.rules: the chat document is readable by the patient and
 * the assigned pharmacy's strict tenant only (employee view-only), with
 * no courier/admin branch; writes are append-only, sender-bound, one
 * message at a time ({messages, chatExpiresAt, updatedAt} on update;
 * a legacy order with no chat document yet is created bound to the
 * order with exactly one message). Delete is server-only (retention).
 *
 * This module is pure (no Firebase/React imports) so the strip/plan
 * decisions are unit-tested in tests/orderChat.test.ts. Legacy
 * order.chat is never read here: stripLegacyOrderChatFields drops it
 * (and its expiry/purge stamps) before an order document reaches any
 * screen, state, or the offline snapshot.
 */

import { can } from './permissions.ts';
import { CHAT_MAX_MESSAGES, CHAT_MIN_INTERVAL_MS, validateChatText } from './pharmacyOps.ts';

export const ORDER_CHAT_COLLECTION = 'commerceOrderChats';

/** Chat content is purged server-side 24h after the last message. */
export const ORDER_CHAT_TTL_MS = 24 * 60 * 60 * 1000;

/** Fields that must never be read from / written to the order document. */
export const LEGACY_ORDER_CHAT_FIELDS = [
  'chat',
  'chatExpiresAt',
  'chatClearedAt',
  'chatContentPurgedAt',
] as const;

export interface OrderChatMessage {
  id: string;
  sender: 'patient' | 'pharmacist';
  text: string;
  time: string;
  sentAt: number;
}

export interface OrderChatViewMessage {
  from: 'customer' | 'pharmacy';
  text: string;
  time: string;
}

/**
 * Copy of a raw commerceOrders document with every legacy chat field
 * removed. The input is not mutated; everything else passes through
 * verbatim so order mapping is unchanged.
 */
export function stripLegacyOrderChatFields<T extends Record<string, unknown>>(doc: T): T {
  const copy: Record<string, unknown> = { ...(doc || {}) };
  for (const field of LEGACY_ORDER_CHAT_FIELDS) delete copy[field];
  return copy as T;
}

/** Employee (and platform admin) may view order chat, never send. */
export function canSendOrderChat(staffRole: string): boolean {
  return can(staffRole, 'sendChat');
}

export function canViewOrderChat(staffRole: string): boolean {
  return can(staffRole, 'viewChat');
}

/**
 * Messages to render for one chat document, or null when the document
 * is not this pharmacy's (fail closed: a mis-scoped listener result is
 * never shown). Only patient/pharmacist messages with text render;
 * anything else in the array is ignored, never invented.
 */
export function orderChatViewMessages(
  chatDoc: Record<string, any> | null | undefined,
  expectedPharmacyId: string,
): OrderChatViewMessage[] | null {
  if (!chatDoc || !expectedPharmacyId) return null;
  if (String(chatDoc.pharmacyId || '') !== expectedPharmacyId) return null;
  const messages: any[] = Array.isArray(chatDoc.messages) ? chatDoc.messages : [];
  return messages
    .filter((m) => m && (m.sender === 'patient' || m.sender === 'pharmacist')
      && typeof m.text === 'string' && m.text.trim() !== '')
    .map((m) => ({
      from: m.sender === 'pharmacist' ? 'pharmacy' as const : 'customer' as const,
      text: m.text,
      time: typeof m.time === 'string' ? m.time : '',
    }));
}

export type OrderChatReplyPlan =
  | {
      kind: 'update';
      messages: OrderChatMessage[];
      chatExpiresAt: number;
      updatedAt: number;
    }
  | {
      kind: 'create';
      orderId: string;
      patientUid: string;
      pharmacyId: string;
      messages: OrderChatMessage[];
      chatExpiresAt: number;
      createdAt: number;
      updatedAt: number;
    };

/**
 * Transaction plan for one pharmacist reply. Existing history is
 * preserved verbatim (append-only, exactly one new sender-bound
 * message — the rules shape), the pharmacy binding must match, the
 * anti-spam interval and message cap match Rx chat, and the expiry
 * only ever slides forward (≤25h out, alongside the append).
 *
 * A missing chat document (legacy pre-split order) plans the bound
 * create the rules allow: exactly the identity fields + one message,
 * with patientUid taken from the order the pharmacy already holds.
 *
 * Employee view-only is enforced here as well as in the UI: any role
 * without sendChat throws before a write is even attempted.
 * Throws Error with a stable code.
 */
export function planOrderChatReply(input: {
  chatDoc: Record<string, any> | null;
  orderId: string;
  patientUid: string;
  expectedPharmacyId: string;
  staffRole: string;
  text: string;
  now: number;
  messageId: string;
}): OrderChatReplyPlan {
  const { chatDoc, orderId, expectedPharmacyId, now } = input;
  if (!canSendOrderChat(input.staffRole)) throw new Error('order-chat-view-only');
  if (!orderId || !expectedPharmacyId) throw new Error('order-chat-other-pharmacy');
  if (validateChatText(input.text)) throw new Error('order-chat-invalid-text');
  const message: OrderChatMessage = {
    id: input.messageId,
    sender: 'pharmacist',
    text: input.text.trim(),
    time: 'الآن',
    sentAt: now,
  };
  if (!chatDoc) {
    const patientUid = String(input.patientUid || '');
    if (!patientUid) throw new Error('order-chat-not-found');
    return {
      kind: 'create',
      orderId,
      patientUid,
      pharmacyId: expectedPharmacyId,
      messages: [message],
      chatExpiresAt: now + ORDER_CHAT_TTL_MS,
      createdAt: now,
      updatedAt: now,
    };
  }
  if (String(chatDoc.pharmacyId || '') !== expectedPharmacyId) {
    throw new Error('order-chat-other-pharmacy');
  }
  if (String(chatDoc.orderId || orderId) !== orderId) {
    throw new Error('order-chat-other-pharmacy');
  }
  const existing: any[] = Array.isArray(chatDoc.messages) ? chatDoc.messages : [];
  if (existing.length >= CHAT_MAX_MESSAGES) throw new Error('order-chat-full');
  const lastPharmacistAt = existing.reduce(
    (max, m) => (m?.sender === 'pharmacist' ? Math.max(max, Number(m?.sentAt || 0)) : max),
    0,
  );
  if (lastPharmacistAt && now - lastPharmacistAt < CHAT_MIN_INTERVAL_MS) {
    throw new Error('order-chat-too-fast');
  }
  return {
    kind: 'update',
    messages: [...existing, message],
    // Never shorten an existing later expiry; rules only let this move
    // forward alongside an appended message.
    chatExpiresAt: Math.max(Number(chatDoc.chatExpiresAt || 0), now + ORDER_CHAT_TTL_MS),
    updatedAt: now,
  };
}
