/**
 * The index of saved conversations: one short summary per conversation, cached in the index
 * file so History never has to open every transcript.
 */
import {
  CONVERSATION_STATUSES,
  DEFAULT_TITLE,
  INDEX_VERSION,
  MAX_UNREAD,
  asFields,
  cleanTitle,
  finite,
  isConversationId,
  normalizeContext,
  unreadIdsIn,
} from "./conversation-record.mjs";
import { CURSOR_PROVIDER } from "./conversation-status.mjs";

/**
 * @typedef {import("./conversation-record.mjs").Conversation} Conversation
 * @typedef {{
 *   id: string,
 *   title: string,
 *   titleSource: "user" | "auto",
 *   provider: "cursor",
 *   context: { kind: "general" | "project", label: string },
 *   createdAt: number,
 *   updatedAt: number,
 *   status: string,
 *   messageCount: number,
 *   unreadCount?: number,
 * }} ConversationSummary
 * @typedef {{ version: number, selectedId: string | null, conversations: ConversationSummary[] }} ConversationIndex
 */

/**
 * @param {Conversation} record
 * @returns {ConversationSummary}
 */
export function summarize(record) {
  return {
    id: record.id,
    title: record.title,
    titleSource: record.titleSource,
    provider: record.provider,
    context: { kind: record.context.kind, label: record.context.label },
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    status: record.status,
    messageCount: record.messages.length,
    ...unreadCountField(unreadIdsIn(record.unreadMessageIds, record.messages).length),
  };
}

/**
 * The index caches how many replies are unread, so the marker never has to open every file.
 * @param {unknown} count
 * @returns {{ unreadCount?: number }}
 */
function unreadCountField(count) {
  return typeof count === "number" && Number.isInteger(count) && count > 0 ? { unreadCount: Math.min(count, MAX_UNREAD) } : {};
}

/**
 * @param {unknown} input
 * @returns {ConversationSummary | null}
 */
export function normalizeSummary(input) {
  const value = asFields(input);
  if (!value) return null;
  if (!isConversationId(value.id) || value.provider !== CURSOR_PROVIDER) return null;
  const context = normalizeContext(value.context);
  const createdAt = finite(value.createdAt) ? value.createdAt : 0;
  const { status, messageCount } = value;
  return {
    id: value.id,
    title: cleanTitle(value.title) ?? DEFAULT_TITLE,
    titleSource: value.titleSource === "user" ? "user" : "auto",
    provider: CURSOR_PROVIDER,
    context: { kind: context.kind, label: context.label },
    createdAt,
    updatedAt: finite(value.updatedAt) ? Math.max(value.updatedAt, createdAt) : createdAt,
    status: typeof status === "string" && CONVERSATION_STATUSES.has(status) ? status : "ended",
    messageCount: typeof messageCount === "number" && Number.isInteger(messageCount) && messageCount >= 0 ? messageCount : 0,
    ...unreadCountField(value.unreadCount),
  };
}

/**
 * Index entries are a cache of the conversation files. A bad entry is dropped, not trusted.
 * @param {unknown} input
 * @returns {ConversationIndex | null}
 */
export function parseIndex(input) {
  const value = asFields(input);
  if (!value) return null;
  if (value.version !== INDEX_VERSION || !Array.isArray(value.conversations)) return null;
  /** @type {ConversationSummary[]} */
  const conversations = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (const entry of value.conversations) {
    const summary = normalizeSummary(entry);
    if (!summary || seen.has(summary.id)) continue;
    seen.add(summary.id);
    conversations.push(summary);
  }
  const selectedId = isConversationId(value.selectedId) && seen.has(value.selectedId) ? value.selectedId : null;
  return { version: INDEX_VERSION, selectedId, conversations };
}

/**
 * Newest first; ties broken by creation time, then by id, so the order is stable.
 * @param {ConversationSummary} a
 * @param {ConversationSummary} b
 */
export function byRecent(a, b) {
  return b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1);
}
