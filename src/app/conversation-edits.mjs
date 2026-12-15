import { SystemError, errorCode } from "../providers/cursor/process-facts.mjs";
import { READ_NOT_SAVED } from "./controller-messages.mjs";
import { normalizeConversation } from "./conversation-record.mjs";
import { summarize } from "./conversation-summary.mjs";
import { readConversationFile } from "./conversation-load.mjs";
import { writeConversation, writeIndex } from "./conversation-writes.mjs";

/**
 * The person's own edits to a saved conversation, for `ConversationStore`: rename, mark as read
 * and remove. Each runs in the store's write queue, from the newest copy (a waiting save, else
 * the file), so an older copy can never undo it.
 */

const UNREADABLE = "DeskPet could not read that saved conversation.";
const TITLE_FROM_USER = "user";

/**
 * @typedef {import("./conversation-store.mjs").ConversationStore} ConversationStore
 * @typedef {import("./conversation-record.mjs").Conversation} Conversation
 * @typedef {import("./conversation-record.mjs").Fields} Fields
 */

/**
 * The newest copy to edit, or a rejection after the index is rewritten without it. A waiting copy
 * is taken synchronously: an await before the caller takes it out of `pending` would let a newer
 * save land there first, and that save would then be dropped.
 * @param {ConversationStore} store @param {string} id @param {Fields | undefined} waiting
 * @returns {Conversation | null | Promise<Conversation>}
 */
function currentCopy(store, id, waiting) {
  if (waiting) return normalizeConversation(waiting);
  return readConversationFile(store, id).then((read) => read ?? unreadable(store));
}

/** @param {ConversationStore} store @returns {Promise<never>} */
async function unreadable(store) {
  store.indexDirty = true;
  // The rejection below already tells the person; a failed index write is retried with the next save.
  await writeIndex(store).catch(() => {});
  throw new Error(UNREADABLE);
}

/** The index is a cache: a failed write is retried with the next save. @param {ConversationStore} store @param {unknown} error */
function retryIndexLater(store, error) {
  store.indexDirty = true;
  store.arm();
  store.onWriteError(error);
}

/** Rename a saved conversation that is not the one DeskPet is writing to. @param {ConversationStore} store @param {string} id @param {string} title */
export function renameConversation(store, id, title) {
  return store.enqueue(async () => {
    const waiting = store.pending.get(id);
    store.pending.delete(id);
    const copy = currentCopy(store, id, waiting);
    const current = copy instanceof Promise ? await copy : copy ?? await unreadable(store);
    const next = { ...current, title, titleSource: TITLE_FROM_USER };
    let written = false;
    try {
      await writeConversation(store, next);
      written = true;
      const normalized = normalizeConversation(next);
      if (normalized) store.summaries.set(id, summarize(normalized));
      await writeIndex(store);
    } catch (error) {
      // Not written: any copy that was waiting goes back, to be written later without the name.
      if (!written) store.keepWaiting(id, waiting);
      store.onWriteError(error);
      throw new Error("DeskPet could not save the new name.");
    }
    store.onWriteOk();
    return store.summary(id);
  });
}

/**
 * Nothing to write in the file, but the cached count may disagree with it (an index write that
 * failed earlier). The file is the source of truth: repair the cache, so a marker the file does
 * not support always clears on "Mark as read".
 * @param {ConversationStore} store @param {string} id @param {number} unread
 */
async function repairUnreadCache(store, id, unread) {
  const cachedSummary = store.summaries.get(id);
  if (!cachedSummary || (cachedSummary.unreadCount ?? 0) === unread) return;
  const { unreadCount: _stale, ...rest } = cachedSummary;
  store.summaries.set(id, unread > 0 ? { ...rest, unreadCount: unread } : rest);
  try {
    await writeIndex(store);
    store.indexDirty = false;
  } catch (error) {
    retryIndexLater(store, error);
  }
}

/**
 * Mark replies of a saved conversation as read; `messageIds` null marks all of them. Nothing is
 * written when nothing was unread. A failed write leaves the replies unread, keeps any waiting
 * transcript for the next attempt, and rejects.
 * @param {ConversationStore} store @param {string} id @param {string[] | null} messageIds
 */
export function markConversationRead(store, id, messageIds) {
  const drop = Array.isArray(messageIds) ? new Set(messageIds) : null;
  return store.enqueue(async () => {
    const waiting = store.pending.get(id);
    const copy = currentCopy(store, id, waiting);
    const current = copy instanceof Promise ? await copy : copy ?? await unreadable(store);
    const before = current.unreadMessageIds ?? [];
    const remaining = drop ? before.filter((messageId) => !drop.has(messageId)) : [];
    if (remaining.length === before.length) {
      await repairUnreadCache(store, id, before.length);
      return store.summary(id);
    }
    store.pending.delete(id);
    const next = { ...current, unreadMessageIds: remaining };
    try {
      await writeConversation(store, next);
    } catch (error) {
      // Still unread on disk: keep the waiting transcript for the next attempt.
      store.keepWaiting(id, waiting);
      store.onWriteError(error);
      throw new Error(READ_NOT_SAVED);
    }
    store.summaries.set(id, summarize(normalizeConversation(next) ?? next));
    try {
      await writeIndex(store);
    } catch (error) {
      // The conversation file, the source of truth, already says read.
      retryIndexLater(store, error);
      return store.summary(id);
    }
    store.onWriteOk();
    return store.summary(id);
  });
}

/** Remove DeskPet's local copy only. Nothing outside this folder is touched. @param {ConversationStore} store @param {string} id */
export function removeConversation(store, id) {
  store.pending.delete(id);
  return store.enqueue(async () => {
    try {
      await store.fs.unlink(store.fileFor(id));
    } catch (error) {
      if (errorCode(error) !== SystemError.NO_SUCH_FILE) {
        store.onWriteError(error);
        throw new Error("DeskPet could not remove that conversation.");
      }
    }
    store.forget(id);
    store.pending.delete(id);
    try {
      await writeIndex(store);
      store.indexDirty = false;
    } catch (error) {
      store.indexDirty = true;
      store.onWriteError(error);
    }
    return true;
  });
}
