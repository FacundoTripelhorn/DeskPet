/**
 * The saved side of one live conversation: the record it starts as, the session it binds, and
 * the copy the store writes.
 */
import { randomUUID } from "node:crypto";
import { CONVERSATION_VERSION, DEFAULT_TITLE, titleFromText } from "./conversation-record.mjs";
import { ConversationStatus, MessageStatus, TitleSource } from "./conversation-status.mjs";
import { PanelPhase, PetAnimation } from "./pet-state.mjs";
import { trimMessages } from "./runtime-messages.mjs";

const PROVIDER = "cursor";

/** Where a runtime is in its life (see the class comment). */
export const Lifecycle = Object.freeze({
  DRAFT: "draft",
  CONNECTING: "connecting",
  RESTORING: "restoring",
  LIVE: "live",
  DISCONNECTED: "disconnected",
  RELEASED: "released",
  ENDING: "ending",
});

/**
 * @typedef {import("./conversation-runtime.mjs").ConversationRuntime} Runtime
 * @typedef {import("./conversation-record.mjs").Conversation} Conversation
 * @typedef {import("./conversation-record.mjs").ConversationContext} ConversationContext
 * @typedef {{
 *   id: string,
 *   title: string | null,
 *   titleSource: "user" | "auto",
 *   createdAt: number | null,
 *   updatedAt: number | null,
 *   status: string | null,
 *   providerSessionId: string | null,
 *   context: ConversationContext | null,
 * }} LiveConversation
 * @typedef {{ deskpetSessionId: string, providerSessionId: string, cwd: string, active: boolean }} RuntimeSession
 * @typedef {{ providerSessionId: string, cwd: string }} BoundSession
 */

/**
 * The conversation the composer talks to. It becomes a saved record once its
 * first message reaches Cursor. A new draft always gets a new id and never
 * carries an earlier provider session id.
 * @returns {LiveConversation}
 */
export function draftConversation() {
  return {
    id: randomUUID(),
    title: null,
    titleSource: TitleSource.AUTO,
    createdAt: null,
    updatedAt: null,
    status: null,
    providerSessionId: null,
    context: null,
  };
}

/**
 * A provider session is now bound: nothing of an earlier turn is left, and this is the one
 * active session.
 * @param {Runtime} runtime
 * @param {BoundSession} bound
 */
function bindSession(runtime, { providerSessionId, cwd }) {
  /** @type {RuntimeSession} */
  const session = { deskpetSessionId: runtime.runtimeId, providerSessionId, cwd, active: true };
  runtime.sessions = [session];
  runtime.activity = null;
  runtime.tools = [];
  runtime.permissions = [];
  runtime.pendingPermission = null;
  runtime.queued = 0;
  runtime.queueNote = null;
  runtime.error = null;
  runtime.statusError = false;
  runtime.phase = PanelPhase.IDLE;
  runtime.pet = PetAnimation.IDLE;
  runtime.lifecycle = Lifecycle.LIVE;
  return session;
}

/**
 * `session/new` returned: this conversation now has a write-capable Cursor session.
 * @param {Runtime} runtime
 * @param {BoundSession & { context: ConversationContext }} started
 */
export function markSessionStarted(runtime, { providerSessionId, cwd, context }) {
  runtime.conversation.providerSessionId = providerSessionId;
  runtime.conversation.context = context;
  runtime.conversation.status = ConversationStatus.ACTIVE;
  return bindSession(runtime, { providerSessionId, cwd });
}

/**
 * `session/load` succeeded: take the saved record as this live conversation.
 * @param {Runtime} runtime
 * @param {Conversation} source
 * @param {BoundSession} bound
 */
export function promoteFromRecord(runtime, source, { providerSessionId, cwd }) {
  runtime.conversation = {
    id: source.id,
    title: source.title,
    titleSource: source.titleSource,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
    status: ConversationStatus.ACTIVE,
    providerSessionId,
    context: { kind: source.context.kind, cwd, label: source.context.label },
  };
  runtime.messages = source.messages.map((message) => ({
    ...message,
    ...(message.steps ? { steps: message.steps.map((step) => ({ ...step })) } : {}),
  }));
  trimMessages(runtime);
  runtime.unread = new Set(source.unreadMessageIds ?? []);
  runtime.readPending.clear();
  runtime.removedMessageIds.clear();
  runtime.assistantRaw = "";
  bindSession(runtime, { providerSessionId, cwd });
}

/**
 * Latest live window of this conversation. The store merges this into the complete persisted
 * transcript; it is not a full-history snapshot.
 *
 * `settledOnly` writes replies whose read is still being confirmed as unread: the last copy of a
 * conversation that is leaving (New conversation, quit) must not claim a read the disk may never
 * get. The confirmation applies its own outcome afterwards.
 * @param {Runtime} runtime
 * @param {{ settledOnly?: boolean }} [options]
 * @returns {Conversation & { removedMessageIds?: string[] } | null}
 */
export function activeRecord(runtime, { settledOnly = false } = {}) {
  const conversation = runtime.conversation;
  const messages = runtime.messages.filter((message) => message.status !== MessageStatus.PENDING);
  const { createdAt, status } = conversation;
  if (!createdAt || !status || messages.length === 0) return null;
  return {
    version: CONVERSATION_VERSION,
    id: conversation.id,
    title: conversation.title ?? DEFAULT_TITLE,
    titleSource: conversation.titleSource,
    provider: PROVIDER,
    providerSessionId: conversation.providerSessionId,
    context: conversation.context ? { ...conversation.context } : runtime.hooks.contextFallback(),
    createdAt,
    updatedAt: conversation.updatedAt ?? createdAt,
    status,
    messages: messages.map((message) => ({ ...message })),
    // Always present, even when empty: this copy is the newest and decides what is unread.
    unreadMessageIds: settledOnly ? [...runtime.unread] : [...runtime.unread].filter((id) => !runtime.readPending.has(id)),
    ...(runtime.removedMessageIds.size ? { removedMessageIds: [...runtime.removedMessageIds] } : {}),
  };
}

/**
 * Never blocks on disk: the store batches the write and reports failures later.
 * @param {Runtime} runtime
 * @param {boolean} immediate
 * @param {{ settledOnly?: boolean }} [options]
 */
export function saveActive(runtime, immediate, options = {}) {
  // New conversation already wrote the ended copy. A later save must not recreate a removed one.
  if (runtime.retired || !runtime.store) return;
  const record = activeRecord(runtime, options);
  if (!record) return;
  const known = runtime.store.has(record.id);
  void runtime.store.save(record, { immediate });
  if (!known) runtime.hooks.onNewRecord(record.id);
}

/**
 * The first message dates the conversation and, unless the person named it, titles it.
 * @param {Runtime} runtime
 * @param {{ createdAt: number, content: string }} message
 */
export function noteConversationMessage(runtime, message) {
  const conversation = runtime.conversation;
  if (!conversation.createdAt) conversation.createdAt = message.createdAt;
  if (!conversation.title && conversation.titleSource === TitleSource.AUTO) conversation.title = titleFromText(message.content);
  runtime.touch();
}

/**
 * Write this conversation one last time as ended before it leaves memory.
 * @param {Runtime} runtime
 */
export function endConversation(runtime) {
  if (runtime.conversation.status === ConversationStatus.ACTIVE) {
    runtime.conversation.status = ConversationStatus.ENDED;
    runtime.touch();
  }
  // A read still being confirmed is saved as unread; commitActiveRead settles it (or not) later.
  saveActive(runtime, true, { settledOnly: true });
}
