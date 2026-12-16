/**
 * Read state in the controller: a shown reply marked read, the person's Mark as read and Mark
 * all as read, and the History writes Continue and Quit wait for. A read is shown only once it
 * is saved; a failed save keeps the reply unread and the store raises the save notice.
 */
import { SHUTTING_DOWN } from "./controller-messages.mjs";
import { whenResumeAbandoned } from "./controller-continue.mjs";
import { RESUME_CANCELLED } from "./continue-restore.mjs";
import { NOT_IN_HISTORY } from "./conversation-writes.mjs";

export const MARK_ALL_FAILED = "DeskPet could not mark every reply as read.";
/** How a bounded wait for History writes ended. */
const WaitOutcome = Object.freeze({ DONE: "done", ABANDONED: "abandoned", TIMEOUT: "timeout" });

/**
 * @typedef {import("./controller.mjs").DeskPetController} Controller
 * @typedef {import("./conversation-runtime.mjs").ConversationRuntime} ConversationRuntime
 * @typedef {import("./conversation-store.mjs").ConversationStore} ConversationStore
 */

/**
 * A live runtime, focused or not, for this conversation.
 * @param {Controller} controller
 * @param {string} id
 * @returns {ConversationRuntime | undefined}
 */
function liveFor(controller, id) {
  return controller.trackedRuntimes().find((candidate) => !candidate.retired && candidate.conversation.id === id);
}

/**
 * A focused surface reports that the end of these replies is on screen. Only replies of the
 * conversation that surface shows right now are cleared; anything else in the report is ignored,
 * so a late report after switching conversations, closing the panel, or a background window can
 * never mark a reply read. Repeating a report changes nothing. Reports are passive, so a failed
 * save is shown as the usual storage notice, not thrown.
 * @param {Controller} controller
 * @param {string} surface
 * @param {{ conversationId: string, messageIds: string[] }} report the conversation and the replies seen
 */
export async function acknowledgeSeen(controller, surface, { conversationId, messageIds }) {
  if (controller.closed || controller.shownConversation(surface) !== conversationId) return controller.snapshot();
  if (conversationId === controller.runtime.conversation.id) {
    // A failed save leaves it unread on disk, so it stays unread here; the store raised the notice.
    await saved(controller.runtime.commitActiveRead(messageIds));
    return controller.snapshot();
  }
  const viewing = controller.viewing;
  const store = controller.store;
  if (!store || viewing?.id !== conversationId) return controller.snapshot();
  const unread = new Set(viewing.unreadMessageIds ?? []);
  const seen = messageIds.filter((id) => unread.has(id));
  if (seen.length === 0) return controller.snapshot();
  try {
    await trackHistoryWrite(controller, conversationId, store.markRead(conversationId, seen));
  } catch {
    // Still unread on disk, so it stays unread here. The store raised the save notice. Nothing
    // a page shows changed, so nothing is published: a page re-checks on its own triggers.
    return controller.snapshot();
  }
  applyStoredRead(controller, conversationId, seen);
  if (!controller.closed) controller.publish();
  return controller.snapshot();
}

/**
 * The person's explicit "Mark as read" for one conversation.
 * @param {Controller} controller
 * @param {string} id
 */
export async function markConversationRead(controller, id) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  if (id === controller.runtime.conversation.id) {
    await controller.runtime.commitActiveRead([...controller.runtime.unread]);
    return controller.snapshot();
  }
  const background = liveFor(controller, id);
  if (background) await background.commitActiveRead([...background.unread]);
  else {
    const store = controller.store;
    if (!store?.has(id)) throw new Error(NOT_IN_HISTORY);
    await trackHistoryWrite(controller, id, store.markRead(id, null));
  }
  applyStoredRead(controller, id, null);
  controller.publish();
  return controller.snapshot();
}

/**
 * Mark one conversation that is not on screen read: through its live runtime, else in History.
 * @param {Controller} controller
 * @param {string} id
 */
async function markOtherRead(controller, id) {
  const background = liveFor(controller, id);
  if (background) await background.commitActiveRead([...background.unread]);
  else await trackHistoryWrite(controller, id, /** @type {ConversationStore} */ (controller.store).markRead(id, null));
  applyStoredRead(controller, id, null);
}

/**
 * Whether a save went through. A failed one keeps its reply unread; the caller reports it.
 * @param {Promise<unknown>} work
 */
async function saved(work) {
  try {
    await work;
    return true;
  } catch {
    return false;
  }
}

/**
 * The person's explicit "Mark all as read". A conversation that fails to save stays unread.
 * @param {Controller} controller
 */
export async function markAllRead(controller) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  const runtime = controller.runtime;
  let failed = !(await saved(runtime.commitActiveRead([...runtime.unread])));
  for (const row of controller.unreadSummary().conversations) {
    if (row.current) continue;
    if (!(await saved(markOtherRead(controller, row.id)))) failed = true;
  }
  controller.publish();
  if (failed) throw new Error(MARK_ALL_FAILED);
  return controller.snapshot();
}

/**
 * Remember an in-flight History write (mark-read / rename) so Continue can wait before
 * promoting. Chains with any earlier pending write for the same id. Callers still see the real
 * outcome through the returned `run`.
 * @template T
 * @param {Controller} controller
 * @param {string} id
 * @param {Promise<T>} run
 * @returns {Promise<T>}
 */
export function trackHistoryWrite(controller, id, run) {
  const pending = controller.historyWritePending;
  const previous = pending.get(id) ?? Promise.resolve();
  // Only the order matters here; each caller handles its own write's outcome through `run`.
  const settled = previous.then(() => saved(run)).then(() => undefined);
  pending.set(id, settled);
  void settled.finally(() => {
    if (pending.get(id) === settled) pending.delete(id);
  });
  return run;
}

/**
 * Resolve after `ms`, without keeping the process alive.
 * @param {number} ms
 * @returns {{ promise: Promise<void>, clear: () => void }}
 */
function delay(ms) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const promise = new Promise((resolveLate) => {
    timer = setTimeout(resolveLate, ms);
    timer.unref?.();
  });
  return { promise: /** @type {Promise<void>} */ (promise), clear: () => clearTimeout(timer) };
}

/**
 * Wait for in-flight History writes for `id` before Continue promotes. With a `token`, abandoning
 * that Continue (or the deadline) interrupts the wait, so the lifecycle lock is never held
 * indefinitely after the person navigates away from a stalled mark-read or rename.
 * @param {Controller} controller
 * @param {string} id
 * @param {{ token?: number | null, ms?: number }} [options]
 */
export async function awaitHistoryWrites(controller, id, { token = null, ms = controller.shutdownWaitMs } = {}) {
  const pending = controller.historyWritePending.get(id);
  if (!pending) return;
  if (token == null) {
    await pending;
    return;
  }
  const deadline = delay(ms);
  const abandon = whenResumeAbandoned(controller, token);
  try {
    const outcome = await Promise.race([
      pending.then(() => WaitOutcome.DONE),
      abandon.promise.then(() => WaitOutcome.ABANDONED),
      deadline.promise.then(() => WaitOutcome.TIMEOUT),
    ]);
    if (outcome === WaitOutcome.DONE && token === controller.resumeToken && !controller.closed) return;
    throw new Error(RESUME_CANCELLED);
  } finally {
    deadline.clear();
    abandon.dispose();
  }
}

/**
 * Wait, at most `ms`, for History mark-read / rename writes. Never rejects; Quit must not hang.
 * @param {Controller} controller
 * @param {number} ms
 */
export async function settleHistoryWrites(controller, ms) {
  const inFlight = [...controller.historyWritePending.values()];
  if (inFlight.length === 0) return;
  const late = delay(ms);
  await Promise.race([Promise.all(inFlight), late.promise]);
  late.clear();
}

/**
 * A saved read reaches every live runtime of the conversation and the saved one on screen. A
 * background runtime keeps its own unread set: clearing only the focused one would let its next
 * save put the reply back (`docs/design.md`, "Focus and the snapshot").
 * @param {Controller} controller
 * @param {string} id
 * @param {string[] | null} messageIds the replies read, or `null` for all of them
 */
export function applyStoredRead(controller, id, messageIds) {
  for (const runtime of controller.trackedRuntimes()) {
    if (!runtime.retired && runtime.conversation.id === id) runtime.applyStoredRead(messageIds);
  }
  const viewing = controller.viewing;
  if (viewing?.id !== id) return;
  const drop = messageIds ? new Set(messageIds) : null;
  const remaining = drop ? (viewing.unreadMessageIds ?? []).filter((messageId) => !drop.has(messageId)) : [];
  const { unreadMessageIds: _old, ...rest } = viewing;
  controller.viewing = remaining.length ? { ...rest, unreadMessageIds: remaining } : rest;
}
