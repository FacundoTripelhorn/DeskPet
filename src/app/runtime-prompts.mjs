/**
 * Messages the person sends on one live conversation: sending, queueing, and taking back a
 * message that is still waiting.
 */
import { asFields } from "./conversation-record.mjs";
import { MessageStatus, Role } from "./conversation-status.mjs";
import { DIAGNOSTIC, fromProvider, unsentError } from "./runtime-diagnostics.mjs";
import { pushUserMessage, removeMessage, trimMessages } from "./runtime-messages.mjs";
import { noteConversationMessage } from "./runtime-records.mjs";
import { sanitizeUserText } from "./text.mjs";

export const QUEUED_NOTE = "Waiting to send. Mid-turn steering is not available.";
const { QUEUED, COMPLETE } = MessageStatus;
const PROMPT_FAILURE = "prompt";

/**
 * @typedef {import("./conversation-runtime.mjs").ConversationRuntime} Runtime
 * @typedef {import("./runtime-records.mjs").RuntimeSession} RuntimeSession
 * @typedef {import("./runtime-messages.mjs").LiveMessage} LiveMessage
 * @typedef {{ text: string, pending?: LiveMessage | null }} Prompt the text, and the message that waited for setup, if any
 */

/**
 * Whether `session` is the open, connected session of this runtime's adapter.
 * @param {Runtime} runtime
 * @param {RuntimeSession} session
 */
function canSend(runtime, session) {
  const adapter = runtime.adapter;
  return Boolean(adapter?.sessionId)
    && adapter?.sessionId === session.providerSessionId
    && !adapter.disconnected
    && !adapter.connection.dead
    && session.active;
}

/**
 * Put the message at the end of the window, as sent or as waiting behind a running turn.
 * @param {Runtime} runtime
 * @param {Prompt} prompt
 * @param {string} status
 */
function placeMessage(runtime, { text, pending }, status) {
  if (!pending) return pushUserMessage(runtime, text, status);
  // Keep the conversation in send order when several messages waited for setup.
  removeMessage(runtime, pending.id);
  pending.status = status;
  runtime.messages.push(pending);
  trimMessages(runtime);
  return pending;
}

/**
 * What the panel says about a turn that failed. DeskPet's own queue and session messages are
 * safe to show; Cursor's are not. The turn may already have reached Cursor, so this says what
 * happened to it.
 * @param {Runtime} runtime
 * @param {unknown} error
 */
function failedTurn(runtime, error) {
  const fields = asFields(error);
  const provider = fromProvider(error);
  const shown = fields?.transportError === true ? DIAGNOSTIC.disconnected
    : provider ? DIAGNOSTIC.turnFailed
      : sanitizeUserText(fields?.message) || DIAGNOSTIC.send;
  if (provider) runtime.hooks.noteFailure(PROMPT_FAILURE, error);
  if (fields?.reported !== true) runtime.noteRunError(shown);
  runtime.hooks.publish();
  return new Error(shown);
}

/**
 * Send one message on the open session. `pending` is a message that waited for setup.
 * Resolves when the turn ends, or right away when the message is queued.
 * @param {Runtime} runtime
 * @param {RuntimeSession} session
 * @param {Prompt} prompt
 */
export async function submitPrompt(runtime, session, { text, pending }) {
  const queue = runtime.queue;
  if (!queue || !canSend(runtime, session)) {
    if (pending) removeMessage(runtime, pending.id);
    runtime.hooks.publish();
    throw unsentError("Cursor is disconnected.");
  }
  const message = placeMessage(runtime, { text, pending }, queue.wouldQueue() ? QUEUED : COMPLETE);
  noteConversationMessage(runtime, message);
  runtime.persist(true);
  runtime.hooks.clearPreview();
  runtime.hooks.publish();
  try {
    // Resolves when the turn ends, or right away when the message is queued.
    const result = await queue.submit(session.providerSessionId, text, undefined, message.id);
    if (result.queued) {
      runtime.queued = result.position ?? runtime.queued;
      if (message.status === COMPLETE) {
        message.status = QUEUED;
        runtime.persist(true);
      }
    }
    runtime.hooks.publish();
  } catch (error) {
    throw failedTurn(runtime, error);
  }
}

/**
 * Remove only a pending queued message; a drained/started turn cannot be unsent.
 * @param {Runtime} runtime
 * @param {string} id
 */
export function removeQueuedMessage(runtime, id) {
  const queue = runtime.queue;
  const message = runtime.messages.find((row) => row.id === id && row.role === Role.USER && row.status === QUEUED);
  if (!message || !queue?.removePending(id)) {
    throw new Error("This message is no longer waiting to send.");
  }
  removeMessage(runtime, id);
  runtime.removedMessageIds.add(id);
  runtime.queued = queue.pending.length;
  runtime.queueNote = runtime.queued ? QUEUED_NOTE : null;
  runtime.touch();
  runtime.persist(true);
}
