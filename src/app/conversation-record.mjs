import { basename, isAbsolute } from "node:path";
import { CURSOR_PROVIDER, ConversationStatus, MessageStatus, StepStatus } from "./conversation-status.mjs";
import { redactForStorage } from "./text.mjs";

export const CONVERSATION_VERSION = 1;
export const INDEX_VERSION = 1;
export const MAX_STORED_CONTENT = 100_000;
export const MAX_TITLE = 80;
export const DEFAULT_TITLE = "New conversation";

const AUTO_TITLE = 60;
const MAX_ID = 128;
const MAX_LABEL = 200;
const MAX_PATH = 4096;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The statuses a saved conversation can have; anything else reads as ended. @type {Set<string>} */
export const CONVERSATION_STATUSES = new Set(Object.values(ConversationStatus));
const { PENDING, QUEUED, COMPLETE, UNSENT, STREAMING, CANCELLED, ERROR, INTERRUPTED } = MessageStatus;
const USER_STATUSES = new Set([PENDING, QUEUED, COMPLETE, UNSENT]);
const ASSISTANT_STATUSES = new Set([STREAMING, COMPLETE, CANCELLED, ERROR, INTERRUPTED]);
const STEP_STATUSES = /** @type {Set<string>} */ (new Set(Object.values(StepStatus)));
const MAX_STEPS = 40;
/** Unread replies kept per conversation. The newest are kept if there are more. */
export const MAX_UNREAD = 100;

/**
 * @typedef {{ kind: "general" | "project", cwd: string | null, label: string }} ConversationContext
 * @typedef {{ id: string, title: string, kind: string, status: string }} StoredStep
 * @typedef {{
 *   id: string,
 *   role: "user" | "assistant",
 *   createdAt: number,
 *   content: string,
 *   status: string,
 *   steps?: StoredStep[],
 * }} StoredMessage
 * @typedef {{
 *   version: number,
 *   id: string,
 *   title: string,
 *   titleSource: "user" | "auto",
 *   provider: "cursor",
 *   providerSessionId: string | null,
 *   context: ConversationContext,
 *   createdAt: number,
 *   updatedAt: number,
 *   status: string,
 *   messages: StoredMessage[],
 *   unreadMessageIds?: string[],
 * }} Conversation
 * @typedef {Record<string, unknown>} Fields
 */

/**
 * The value as an object whose fields can be read, or null for anything else (arrays included).
 * @param {unknown} value
 * @returns {Fields | null}
 */
export function asFields(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? /** @type {Fields} */ (value) : null;
}

/**
 * @param {Set<string>} allowed
 * @param {unknown} value
 * @returns {value is string}
 */
function isOneOf(allowed, value) {
  return typeof value === "string" && allowed.has(value);
}

/**
 * ACP titles are untrusted: an execute title can literally be a command with
 * private paths/credentials. Even read/edit titles can contain sensitive data.
 * Store only generic *kind-derived* descriptions; keep richer live details in
 * memory while the active session runs. Never serialize arbitrary ACP strings.
 */
const STORED_STEP_LABELS = Object.freeze({
  read: "Read files",
  search: "Searched files",
  edit: "Edited files",
  delete: "Deleted files",
  move: "Moved files",
  execute: "Command",
  fetch: "Fetched data",
  think: "Thought",
  switch_mode: "Switched mode",
  other: "Tool",
});

/**
 * Only allowlisted, privacy-safe tool metadata enters the local transcript.
 * @param {unknown} value
 * @returns {StoredStep[]}
 */
function normalizeSteps(value) {
  if (!Array.isArray(value)) return [];
  /** @type {StoredStep[]} */
  const steps = [];
  for (const [index, item] of value.slice(0, MAX_STEPS).entries()) {
    const step = asFields(item);
    if (!step) continue;
    const rawKind = oneLine(step.kind).toLowerCase();
    const kind = /** @type {keyof typeof STORED_STEP_LABELS} */ (Object.hasOwn(STORED_STEP_LABELS, rawKind) ? rawKind : "other");
    const title = STORED_STEP_LABELS[kind];
    // ACP tool-call identifiers have no meaning across restarts; never persist
    // a provider-controlled identifier that could include sensitive text.
    const id = `step-${index}`;
    steps.push({ id, title, kind, status: isOneOf(STEP_STATUSES, step.status) ? step.status : "updated" });
  }
  return steps;
}

/**
 * Conversation ids are random UUIDs. They are also file names, so nothing else is accepted.
 * @param {unknown} value
 * @returns {value is string}
 */
export function isConversationId(value) {
  return typeof value === "string" && ID_PATTERN.test(value);
}

/** @type {(value: unknown) => value is number} */
export const finite = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** @param {unknown} value */
function oneLine(value) {
  return String(value ?? "").replaceAll("\u0000", "").replace(/\s+/g, " ").trim();
}

/**
 * @param {string} text
 * @param {number} max
 */
function cut(text, max) {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const space = head.lastIndexOf(" ");
  const clean = space >= max - 20 ? head.slice(0, space) : head;
  return `${clean.replace(/[\s.,;:!?-]+$/, "")}…`;
}

/**
 * Deterministic title from the first user message: one line, redacted, and
 * cut at a word boundary when possible. No model call is involved.
 * @param {unknown} text
 */
export function titleFromText(text) {
  const line = oneLine(redactForStorage(text));
  if (!line) return DEFAULT_TITLE;
  return cut(line, AUTO_TITLE);
}

/**
 * A title from the user or from a file: one line, bounded, never empty.
 * @param {unknown} value
 * @returns {string | null}
 */
export function cleanTitle(value) {
  const line = oneLine(redactForStorage(typeof value === "string" ? value : ""));
  if (!line) return null;
  return line.length > MAX_TITLE ? cut(line, MAX_TITLE - 1) : line;
}

/**
 * @param {unknown} value
 * @returns {ConversationContext}
 */
export function normalizeContext(value) {
  const fields = asFields(value);
  const kind = fields?.kind === "project" ? "project" : "general";
  const rawCwd = fields?.cwd;
  const cwd = typeof rawCwd === "string" && rawCwd.length <= MAX_PATH && !rawCwd.includes("\u0000") && isAbsolute(rawCwd)
    ? rawCwd
    : null;
  const fallback = kind === "general" ? "General chat" : (cwd ? basename(cwd) || cwd : "Project");
  const label = oneLine(typeof fields?.label === "string" ? fields.label : "").slice(0, MAX_LABEL) || fallback;
  return { kind, cwd, label };
}

/**
 * @param {unknown} item
 * @param {number} index
 * @param {number} fallbackTime
 * @param {boolean} redactContent
 * @returns {StoredMessage | null}
 */
function normalizeMessage(item, index, fallbackTime, redactContent) {
  const value = asFields(item);
  if (!value) return null;
  const role = value.role === "user" || value.role === "assistant" ? value.role : null;
  if (!role || typeof value.content !== "string") return null;
  const allowed = role === "user" ? USER_STATUSES : ASSISTANT_STATUSES;
  // An unknown status never becomes a finished turn.
  const status = isOneOf(allowed, value.status) ? value.status : (role === "user" ? "unsent" : "interrupted");
  let content = value.content.replaceAll("\u0000", "");
  if (redactContent) content = redactForStorage(content);
  if (content.length > MAX_STORED_CONTENT) {
    content = role === "assistant"
      ? content.slice(content.length - MAX_STORED_CONTENT)
      : content.slice(0, MAX_STORED_CONTENT);
  }
  const id = typeof value.id === "string" && value.id.length > 0 && value.id.length <= MAX_ID ? value.id : `message-${index + 1}`;
  const steps = role === "assistant" ? normalizeSteps(value.steps) : [];
  return { id, role, createdAt: finite(value.createdAt) ? value.createdAt : fallbackTime, content, status, ...(steps.length ? { steps } : {}) };
}

/**
 * A reply that can be unread: an assistant message that finished normally and has
 * something to read: visible text, or tool steps. A streaming reply is never unread yet. A cancelled, failed or interrupted
 * reply is not an unread response either; the person stopped it, or the error is shown as an error.
 * @param {{ role?: unknown, status?: unknown, content?: unknown, steps?: unknown[] } | null | undefined} message
 * @returns {boolean}
 */
export function isReadableReply(message) {
  if (!message) return false;
  return message.role === "assistant"
    && message.status === "complete"
    // Visible text, not raw length: a whitespace-only reply renders as nothing, so it could never
    // be seen and its marker could never clear.
    && ((typeof message.content === "string" && message.content.trim().length > 0) || (message.steps?.length ?? 0) > 0);
}

/**
 * The unread reply ids that still mean something for these messages: unique, in transcript
 * order, only finished readable replies, at most `MAX_UNREAD` (the newest). An id that names a
 * message the transcript does not have, or one that is not a finished reply, is dropped, so a
 * damaged or hand-edited file can never show a marker for something that cannot be read.
 * @param {unknown} ids
 * @param {unknown} messages
 * @returns {string[]}
 */
export function unreadIdsIn(ids, messages) {
  if (!Array.isArray(ids) || ids.length === 0 || !Array.isArray(messages)) return [];
  /** @type {Set<string>} */
  const wanted = new Set(ids.filter((id) => typeof id === "string" && id.length > 0 && id.length <= MAX_ID));
  if (wanted.size === 0) return [];
  /** @type {string[]} */
  const kept = [];
  for (const item of messages) {
    const message = asFields(item);
    const id = message?.id;
    if (typeof id === "string" && wanted.has(id) && isReadableReply(message)) {
      kept.push(id);
      wanted.delete(id);
    }
  }
  return kept.slice(-MAX_UNREAD);
}

/**
 * Validates a conversation and keeps only the documented fields, including
 * bounded redacted step metadata. Raw tool input, full permissions, and all
 * unrecognized fields are never written to disk.
 * Returns null for anything that is not a usable version 1 conversation.
 * @param {unknown} input
 * @param {{ redact?: boolean }} [options]
 * @returns {Conversation | null}
 */
export function normalizeConversation(input, { redact = false } = {}) {
  const value = asFields(input);
  if (!value) return null;
  if (value.version !== CONVERSATION_VERSION) return null;
  if (!isConversationId(value.id)) return null;
  if (value.provider !== CURSOR_PROVIDER) return null;
  const createdAt = finite(value.createdAt) ? value.createdAt : 0;
  const updatedAt = finite(value.updatedAt) ? Math.max(value.updatedAt, createdAt) : createdAt;
  const rawMessages = Array.isArray(value.messages) ? value.messages : [];
  /** @type {StoredMessage[]} */
  const messages = [];
  for (const [index, item] of rawMessages.entries()) {
    const message = normalizeMessage(item, index, createdAt, redact);
    if (message) messages.push(message);
  }
  const firstUser = messages.find((message) => message.role === "user");
  const title = cleanTitle(value.title) ?? (firstUser ? titleFromText(firstUser.content) : DEFAULT_TITLE);
  const providerSessionId = typeof value.providerSessionId === "string"
    && value.providerSessionId.length > 0
    && value.providerSessionId.length <= MAX_ID
    ? value.providerSessionId
    : null;
  // Optional within version 1: a file without it has no unread replies, so older
  // transcripts never show a marker. It is written only when something is unread.
  const unread = unreadIdsIn(value.unreadMessageIds, messages);
  return {
    version: CONVERSATION_VERSION,
    id: value.id,
    title,
    titleSource: value.titleSource === "user" ? "user" : "auto",
    provider: CURSOR_PROVIDER,
    providerSessionId,
    context: normalizeContext(value.context),
    createdAt,
    updatedAt,
    status: isOneOf(CONVERSATION_STATUSES, value.status) ? value.status : "ended",
    messages,
    ...(unread.length ? { unreadMessageIds: unread } : {}),
  };
}
