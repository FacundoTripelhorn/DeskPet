/**
 * A saved transcript over time: upgrading an older file, merging a later copy into it, and
 * reading it back after a restart.
 */
import { CONVERSATION_VERSION, asFields, isConversationId } from "./conversation-record.mjs";
import { ConversationStatus, MessageStatus } from "./conversation-status.mjs";

/**
 * @typedef {import("./conversation-record.mjs").Conversation} Conversation
 * @typedef {import("./conversation-record.mjs").StoredMessage} StoredMessage
 * @typedef {import("./conversation-record.mjs").Fields} Fields
 */

/**
 * Upgrades an older file to the current shape. Version 1 is the first format,
 * so there is nothing to upgrade yet. A file from a newer DeskPet returns null
 * and is left untouched on disk.
 * @param {unknown} value
 * @returns {unknown}
 */
export function migrateConversation(value) {
  if (asFields(value)?.version === CONVERSATION_VERSION) return value;
  return null;
}

/**
 * Combine a stored transcript with a later snapshot of the same conversation.
 * Incoming messages with a known id replace that row (status, text, timestamps).
 * New ids are appended in incoming order. Messages that exist only in
 * `previous` stay, so a live window cannot erase earlier history.
 * Top-level fields, including `unreadMessageIds`, come from `incoming`: the newest copy is the
 * one that knows what was read, so an older copy can never bring a read reply back as unread.
 * @param {Fields | null | undefined} previous
 * @param {Fields | null | undefined} incoming
 * @returns {Fields | null | undefined}
 */
export function mergeTranscript(previous, incoming) {
  if (!asFields(incoming) || !incoming) return previous ?? incoming;
  if (previous?.id && incoming.id && previous.id !== incoming.id) return incoming;
  // Explicit, UUID-scoped removals are transient merge instructions only.
  // They prevent a queued instruction removed by the user from resurfacing
  // during a later merge/flush of the complete local conversation transcript.
  const removed = new Set([
    ...(Array.isArray(previous?.removedMessageIds) ? previous.removedMessageIds : []),
    ...(Array.isArray(incoming.removedMessageIds) ? incoming.removedMessageIds : []),
  ].filter(isConversationId));
  /** @param {unknown} message */
  const kept = (message) => !removed.has(/** @type {string} */ (asFields(message)?.id));
  /** @type {unknown[]} */
  const incomingMessages = (Array.isArray(incoming.messages) ? incoming.messages : []).filter(kept);
  /** @type {unknown[]} */
  const previousMessages = (Array.isArray(previous?.messages) ? previous.messages : []).filter(kept);
  const removal = removed.size ? { removedMessageIds: [...removed] } : {};
  if (previousMessages.length === 0) return { ...incoming, ...removal, messages: incomingMessages };

  /** @type {unknown[]} */
  const merged = [];
  /** @type {Map<string, number>} */
  const indexById = new Map();
  for (const message of previousMessages) {
    const id = asFields(message)?.id;
    if (typeof id === "string" && id) indexById.set(id, merged.length);
    merged.push(message);
  }
  for (const message of incomingMessages) {
    const rawId = asFields(message)?.id;
    const id = typeof rawId === "string" ? rawId : "";
    const index = id ? indexById.get(id) : undefined;
    if (index === undefined) {
      if (id) indexById.set(id, merged.length);
      merged.push(message);
    } else {
      merged[index] = message;
    }
  }
  return { ...incoming, ...removal, messages: merged };
}

/**
 * A message whose turn has not ended: a reply still streaming, or a message waiting to be sent.
 * @param {StoredMessage} message
 */
export function inFlight(message) {
  return message.status === MessageStatus.STREAMING || message.status === MessageStatus.PENDING || message.status === MessageStatus.QUEUED;
}

/**
 * A conversation read after a restart has no live Cursor session. A turn that
 * was still running, queued, or waiting for setup is marked as interrupted or
 * unsent. It is never marked complete and never sent again.
 * @param {Conversation} record
 * @returns {{ record: Conversation, changed: boolean }}
 */
export function reviveConversation(record) {
  const wasMidTurn = record.messages.some(inFlight);
  const messages = record.messages.map((message) => {
    if (message.status === MessageStatus.STREAMING) return { ...message, status: MessageStatus.INTERRUPTED };
    if (message.status === MessageStatus.PENDING || message.status === MessageStatus.QUEUED) return { ...message, status: MessageStatus.UNSENT };
    return message;
  });
  let status = record.status;
  if (status === ConversationStatus.ACTIVE) status = wasMidTurn ? ConversationStatus.INTERRUPTED : ConversationStatus.ENDED;
  else if (wasMidTurn) status = ConversationStatus.INTERRUPTED;
  const changed = status !== record.status || messages.some((message, index) => message !== record.messages[index]);
  return { record: changed ? { ...record, status, messages } : record, changed };
}
