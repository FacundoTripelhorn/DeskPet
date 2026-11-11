// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
import { basename, isAbsolute } from "node:path";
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
const STATUSES = new Set(["active", "ended", "interrupted"]);
const USER_STATUSES = new Set(["pending", "queued", "complete", "unsent"]);
const ASSISTANT_STATUSES = new Set(["streaming", "complete", "cancelled", "error", "interrupted"]);
const STEP_STATUSES = new Set(["in_progress", "completed", "denied", "error", "updated", "cancelled", "allowed", "expired"]);
const MAX_STEPS = 40;
/** Unread replies kept per conversation (Issue #26). The newest are kept if there are more. */
export const MAX_UNREAD = 100;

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

/** Only allowlisted, privacy-safe tool metadata enters the local transcript. */
function normalizeSteps(value) {
  if (!Array.isArray(value)) return [];
  const steps = [];
  for (const [index, step] of value.slice(0, MAX_STEPS).entries()) {
    if (!step || typeof step !== "object" || Array.isArray(step)) continue;
    const rawKind = oneLine(step.kind).toLowerCase();
    const kind = Object.hasOwn(STORED_STEP_LABELS, rawKind) ? rawKind : "other";
    const title = STORED_STEP_LABELS[kind];
    // ACP tool-call identifiers have no meaning across restarts; never persist
    // a provider-controlled identifier that could include sensitive text.
    const id = `step-${index}`;
    steps.push({ id, title, kind, status: STEP_STATUSES.has(step.status) ? step.status : "updated" });
  }
  return steps;
}

/** Conversation ids are random UUIDs. They are also file names, so nothing else is accepted. */
export function isConversationId(value) {
  return typeof value === "string" && ID_PATTERN.test(value);
}

const finite = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;

function oneLine(value) {
  return String(value ?? "").replaceAll("\u0000", "").replace(/\s+/g, " ").trim();
}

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
 */
export function titleFromText(text) {
  const line = oneLine(redactForStorage(text));
  if (!line) return DEFAULT_TITLE;
  return cut(line, AUTO_TITLE);
}

/** A title from the user or from a file: one line, bounded, never empty. */
export function cleanTitle(value) {
  const line = oneLine(redactForStorage(typeof value === "string" ? value : ""));
  if (!line) return null;
  return line.length > MAX_TITLE ? cut(line, MAX_TITLE - 1) : line;
}

function normalizeContext(value) {
  const kind = value?.kind === "project" ? "project" : "general";
  const cwd = typeof value?.cwd === "string" && value.cwd.length <= MAX_PATH && !value.cwd.includes("\u0000") && isAbsolute(value.cwd)
    ? value.cwd
    : null;
  const fallback = kind === "general" ? "General chat" : (cwd ? basename(cwd) || cwd : "Project");
  const label = oneLine(typeof value?.label === "string" ? value.label : "").slice(0, MAX_LABEL) || fallback;
  return { kind, cwd, label };
}

function normalizeMessage(value, index, fallbackTime, redactContent) {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return null;
  const role = value.role === "user" || value.role === "assistant" ? value.role : null;
  if (!role || typeof value.content !== "string") return null;
  const allowed = role === "user" ? USER_STATUSES : ASSISTANT_STATUSES;
  // An unknown status never becomes a finished turn.
  const status = allowed.has(value.status) ? value.status : (role === "user" ? "unsent" : "interrupted");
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
 * A reply that can be unread (Issue #26): an assistant message that finished normally and has
 * something to read: visible text, or tool steps. A streaming reply is never unread yet. A cancelled, failed or interrupted
 * reply is not an unread response either; the person stopped it, or the error is shown as an error.
 */
export function isReadableReply(message) {
  return Boolean(message)
    && message.role === "assistant"
    && message.status === "complete"
    // Visible text, not raw length: a whitespace-only reply renders as nothing, so it could never
    // be seen and its marker could never clear (Codex review on #45).
    && ((typeof message.content === "string" && message.content.trim().length > 0) || (message.steps?.length ?? 0) > 0);
}

/**
 * The unread reply ids that still mean something for these messages: unique, in transcript
 * order, only finished readable replies, at most `MAX_UNREAD` (the newest). An id that names a
 * message the transcript does not have, or one that is not a finished reply, is dropped, so a
 * damaged or hand-edited file can never show a marker for something that cannot be read.
 */
export function unreadIdsIn(ids, messages) {
  if (!Array.isArray(ids) || ids.length === 0 || !Array.isArray(messages)) return [];
  const wanted = new Set(ids.filter((id) => typeof id === "string" && id.length > 0 && id.length <= MAX_ID));
  if (wanted.size === 0) return [];
  const kept = [];
  for (const message of messages) {
    if (wanted.has(message?.id) && isReadableReply(message)) {
      kept.push(message.id);
      wanted.delete(message.id);
    }
  }
  return kept.slice(-MAX_UNREAD);
}

/**
 * Validates a conversation and keeps only the documented fields, including
 * bounded redacted step metadata. Raw tool input, full permissions, and all
 * unrecognized fields are never written to disk.
 * Returns null for anything that is not a usable version 1 conversation.
 */
export function normalizeConversation(value, { redact = false } = {}) {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.version !== CONVERSATION_VERSION) return null;
  if (!isConversationId(value.id)) return null;
  if (value.provider !== "cursor") return null;
  const createdAt = finite(value.createdAt) ? value.createdAt : 0;
  const updatedAt = finite(value.updatedAt) ? Math.max(value.updatedAt, createdAt) : createdAt;
  const rawMessages = Array.isArray(value.messages) ? value.messages : [];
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
  // Optional within version 1 (Issue #26): a file without it has no unread replies, so older
  // transcripts never show a marker. It is written only when something is unread.
  const unread = unreadIdsIn(value.unreadMessageIds, messages);
  return {
    version: CONVERSATION_VERSION,
    id: value.id,
    title,
    titleSource: value.titleSource === "user" ? "user" : "auto",
    provider: "cursor",
    providerSessionId,
    context: normalizeContext(value.context),
    createdAt,
    updatedAt,
    status: STATUSES.has(value.status) ? value.status : "ended",
    messages,
    ...(unread.length ? { unreadMessageIds: unread } : {}),
  };
}

/**
 * Upgrades an older file to the current shape. Version 1 is the first format,
 * so there is nothing to upgrade yet. A file from a newer DeskPet returns null
 * and is left untouched on disk.
 */
export function migrateConversation(value) {
  if (value?.version === CONVERSATION_VERSION) return value;
  return null;
}

/**
 * Combine a stored transcript with a later snapshot of the same conversation.
 * Incoming messages with a known id replace that row (status, text, timestamps).
 * New ids are appended in incoming order. Messages that exist only in
 * `previous` stay, so a live window cannot erase earlier history.
 * Top-level fields, including `unreadMessageIds`, come from `incoming`: the newest copy is the
 * one that knows what was read, so an older copy can never bring a read reply back as unread.
 */
export function mergeTranscript(previous, incoming) {
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) return previous ?? incoming;
  if (previous?.id && incoming.id && previous.id !== incoming.id) return incoming;
  // Explicit, UUID-scoped removals are transient merge instructions only.
  // They prevent a queued instruction removed by the user from resurfacing
  // during a later merge/flush of the complete local conversation transcript.
  const removed = new Set([
    ...(Array.isArray(previous?.removedMessageIds) ? previous.removedMessageIds : []),
    ...(Array.isArray(incoming.removedMessageIds) ? incoming.removedMessageIds : []),
  ].filter(isConversationId));
  const incomingMessages = (Array.isArray(incoming.messages) ? incoming.messages : [])
    .filter((message) => !removed.has(message?.id));
  const previousMessages = (Array.isArray(previous?.messages) ? previous.messages : [])
    .filter((message) => !removed.has(message?.id));
  const removal = removed.size ? { removedMessageIds: [...removed] } : {};
  if (previousMessages.length === 0) return { ...incoming, ...removal, messages: incomingMessages };

  const merged = [];
  const indexById = new Map();
  for (const message of previousMessages) {
    if (message && typeof message === "object" && typeof message.id === "string" && message.id) {
      indexById.set(message.id, merged.length);
    }
    merged.push(message);
  }
  for (const message of incomingMessages) {
    const id = message && typeof message === "object" && typeof message.id === "string" ? message.id : "";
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

function inFlight(message) {
  return message.status === "streaming" || message.status === "pending" || message.status === "queued";
}

/**
 * A conversation read after a restart has no live Cursor session. A turn that
 * was still running, queued, or waiting for setup is marked as interrupted or
 * unsent. It is never marked complete and never sent again.
 */
export function reviveConversation(record) {
  const wasMidTurn = record.messages.some(inFlight);
  const messages = record.messages.map((message) => {
    if (message.status === "streaming") return { ...message, status: "interrupted" };
    if (message.status === "pending" || message.status === "queued") return { ...message, status: "unsent" };
    return message;
  });
  let status = record.status;
  if (status === "active") status = wasMidTurn ? "interrupted" : "ended";
  else if (wasMidTurn) status = "interrupted";
  const changed = status !== record.status || messages.some((message, index) => message !== record.messages[index]);
  return { record: changed ? { ...record, status, messages } : record, changed };
}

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

/** The index caches how many replies are unread, so the marker never has to open every file. */
function unreadCountField(count) {
  return Number.isInteger(count) && count > 0 ? { unreadCount: Math.min(count, MAX_UNREAD) } : {};
}

export function normalizeSummary(value) {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return null;
  if (!isConversationId(value.id) || value.provider !== "cursor") return null;
  const context = normalizeContext(value.context);
  const createdAt = finite(value.createdAt) ? value.createdAt : 0;
  return {
    id: value.id,
    title: cleanTitle(value.title) ?? DEFAULT_TITLE,
    titleSource: value.titleSource === "user" ? "user" : "auto",
    provider: "cursor",
    context: { kind: context.kind, label: context.label },
    createdAt,
    updatedAt: finite(value.updatedAt) ? Math.max(value.updatedAt, createdAt) : createdAt,
    status: STATUSES.has(value.status) ? value.status : "ended",
    messageCount: Number.isInteger(value.messageCount) && value.messageCount >= 0 ? value.messageCount : 0,
    ...unreadCountField(value.unreadCount),
  };
}

/** Index entries are a cache of the conversation files. A bad entry is dropped, not trusted. */
export function parseIndex(value) {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.version !== INDEX_VERSION || !Array.isArray(value.conversations)) return null;
  const conversations = [];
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

export function byRecent(a, b) {
  return b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1);
}
