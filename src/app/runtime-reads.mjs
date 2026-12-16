/**
 * Unread replies of one live conversation, and reads that wait for the disk to confirm them.
 */
import { READ_NOT_SAVED } from "./controller-messages.mjs";
import { MAX_UNREAD } from "./conversation-record.mjs";
import { activeRecord } from "./runtime-records.mjs";

/** Rounds of waiting on other confirmations before giving up; only a safeguard. */
const MAX_READ_ROUNDS = 8;

/**
 * @typedef {import("./conversation-runtime.mjs").ConversationRuntime} Runtime
 * @typedef {import("./conversation-record.mjs").Conversation} Conversation
 */

/**
 * A finished reply became unread. It moves to the end, and only the newest `MAX_UNREAD` stay.
 * @param {Runtime} runtime
 * @param {string} id
 */
export function noteUnread(runtime, id) {
  runtime.unread.delete(id);
  runtime.unread.add(id);
  for (const oldest of runtime.unread) {
    if (runtime.unread.size <= MAX_UNREAD) break;
    runtime.unread.delete(oldest);
  }
}

/**
 * The confirmations already running for any of `ids`.
 * @param {Runtime} runtime
 * @param {string[]} ids
 */
function readsInFlight(runtime, ids) {
  /** @type {Set<Promise<void>>} */
  const running = new Set();
  for (const id of ids) {
    const settled = runtime.readPending.get(id);
    if (settled) running.add(settled);
  }
  return [...running];
}

/**
 * Mark replies of this conversation read, and say so only once the conversation file has it.
 * Until then the replies stay unread on screen; every copy saved meanwhile already leaves them
 * out. If the write fails they stay unread, the newest copy is saved again with them unread, and
 * this rejects. Reading is not activity: `updatedAt` (and the History order) is unchanged.
 * Without a store there is no disk to wait for.
 *
 * A reply whose read is being confirmed (by this surface, another one, or another waiter's retry)
 * is not done yet. This joins every such confirmation until none of these replies has one in
 * flight, then looks again: each one is then either read, or still unread and retried here, so
 * the caller always gets the real outcome and never a success that only another waiter's attempt
 * could have earned.
 * @param {Runtime} runtime
 * @param {string[]} messageIds
 */
export async function commitActiveRead(runtime, messageIds) {
  const wanted = [...new Set(messageIds)];
  for (let round = 0; round < MAX_READ_ROUNDS; round += 1) {
    const inFlight = readsInFlight(runtime, wanted);
    if (inFlight.length > 0) {
      await Promise.all(inFlight);
      continue;
    }
    await readSettled(runtime, wanted);
    return;
  }
  throw new Error("DeskPet could not confirm that the reply was read.");
}

/**
 * Nothing of `wanted` is in flight now, so whatever is not unread really is read.
 * @param {Runtime} runtime
 * @param {string[]} wanted
 */
async function readSettled(runtime, wanted) {
  // The runtime was retired while this waited: its last copy kept these replies unread unless
  // a confirmation already landed. Read them there, through the store, and report that result.
  if (runtime.retired) {
    await readInStore(runtime, runtime.conversation.id, wanted);
    return;
  }
  const ids = wanted.filter((id) => runtime.unread.has(id));
  if (ids.length === 0) return;
  if (!runtime.store) {
    for (const id of ids) runtime.unread.delete(id);
    runtime.hooks.publish();
    return;
  }
  // Counted as read in every copy saved from here on, so no concurrent save writes them back.
  for (const id of ids) runtime.readPending.set(id, null);
  const record = activeRecord(runtime);
  if (!record) {
    for (const id of ids) runtime.readPending.delete(id);
    return;
  }
  const run = confirmActiveRead(runtime, record, ids);
  // What a later caller waits for: the whole confirmation, including its bookkeeping.
  const settled = run.then(() => undefined, () => undefined);
  for (const id of ids) runtime.readPending.set(id, settled);
  await run;
}

/**
 * A conversation that left memory: its read goes to the store, then the panel is told.
 * @param {Runtime} runtime
 * @param {string} conversationId
 * @param {string[]} ids
 */
async function readInStore(runtime, conversationId, ids) {
  if (!runtime.hooks.isClosed() && runtime.store?.has(conversationId)) await runtime.store.markRead(conversationId, ids);
  if (!runtime.hooks.isClosed()) runtime.hooks.publish();
}

/**
 * Save `record` (with `ids` read) and apply the outcome. Rejects with `READ_NOT_SAVED` if it failed.
 * @param {Runtime} runtime
 * @param {Conversation} record
 * @param {string[]} ids
 */
async function confirmActiveRead(runtime, record, ids) {
  const store = runtime.store;
  if (!store) return;
  try {
    await store.saveConfirmed(record);
  } catch {
    if (!runtime.retired) {
      for (const id of ids) runtime.readPending.delete(id);
      // The failed copy said "read"; save one that says what is true (already shown unread).
      runtime.persist(false);
    }
    // An ended conversation was saved with these unread, so nothing is left to undo. The store
    // raised the save notice; the page gets DeskPet's own message, never the OS's error text.
    throw new Error(READ_NOT_SAVED);
  }
  if (runtime.retired) {
    // The conversation ended while this was confirmed, and its last copy said unread. The read
    // did reach the disk, so record it there. If that write fails the reply stays unread.
    await readInStore(runtime, record.id, ids);
    return;
  }
  for (const id of ids) {
    runtime.readPending.delete(id);
    runtime.unread.delete(id);
  }
  if (!runtime.hooks.isClosed()) runtime.hooks.publish();
}

/**
 * Wait, at most `ms`, for every read confirmation in flight to finish. Never rejects.
 * @param {Runtime} runtime
 * @param {number} ms
 */
export async function settleReads(runtime, ms) {
  const inFlight = [...new Set(runtime.readPending.values())].filter((settled) => settled !== null);
  if (inFlight.length === 0) return;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  const late = new Promise((resolveLate) => {
    timer = setTimeout(resolveLate, ms);
    timer.unref?.();
  });
  await Promise.race([Promise.all(inFlight), late]);
  if (timer) clearTimeout(timer);
}

/**
 * A read that History already stored for this conversation. `null` means every reply.
 * @param {Runtime} runtime
 * @param {string[] | null} messageIds
 */
export function applyStoredRead(runtime, messageIds) {
  if (messageIds) {
    for (const messageId of messageIds) runtime.unread.delete(messageId);
  } else {
    runtime.unread.clear();
  }
}
