import { INDEX_VERSION, normalizeConversation } from "./conversation-record.mjs";
import { summarize } from "./conversation-summary.mjs";
import { mergeTranscript } from "./conversation-transcript.mjs";
import { MAX_CONVERSATION_BYTES, StoreErrorCode, atomicWrite } from "./conversation-files.mjs";
import { readForMerge } from "./conversation-load.mjs";
import { errorCode } from "../providers/cursor/process-facts.mjs";

/**
 * Writing History for `ConversationStore`: one conversation file, the index, a batch of waiting
 * copies, and a save that says whether the disk has it. Every function here runs inside the
 * store's write queue.
 */

export const NOT_IN_HISTORY = "That conversation is no longer in History.";
export const RECORD_UNREADABLE = "DeskPet could not read that saved conversation.";
/** Passes `confirmSave` makes before it gives up on a conversation that keeps changing. */
const MAX_CONFIRM_ATTEMPTS = 8;

/**
 * @typedef {import("./conversation-store.mjs").ConversationStore} ConversationStore
 * @typedef {import("./conversation-record.mjs").Fields} Fields
 */

/**
 * Resolves true when this copy was written, false when it was skipped (a newer copy is waiting,
 * or the conversation is gone).
 * @param {ConversationStore} store @param {Fields} record
 */
export async function writeConversation(store, record) {
  const id = typeof record?.id === "string" ? record.id : null;
  if (!id || !store.summaries.has(id)) return false;
  // A later save already queued a newer copy; do not write or index this snapshot.
  if (store.pending.has(id)) return false;
  // Read from here until the file is in place (`read`, `readFile`).
  store.writing.set(id, record);
  try {
    const previous = store.transcripts.get(id) ?? await readForMerge(store, id);
    const normalized = normalizeConversation(mergeTranscript(previous, record), { redact: true });
    if (!normalized || !store.summaries.has(normalized.id) || store.pending.has(normalized.id)) return false;
    const text = JSON.stringify(normalized);
    if (Buffer.byteLength(`${text}\n`, "utf8") > MAX_CONVERSATION_BYTES) {
      throw Object.assign(new Error("Conversation is too large to save."), { code: StoreErrorCode.TOO_LARGE });
    }
    await atomicWrite(store, store.fileFor(normalized.id), text);
    store.noteDisk(normalized);
    // Written. A newer copy that arrived meanwhile owns the list entry and is written next.
    if (store.pending.has(normalized.id)) return true;
    store.transcripts.set(normalized.id, normalized);
    store.summaries.set(normalized.id, summarize(normalized));
    return true;
  } finally {
    if (store.writing.get(id) === record) store.writing.delete(id);
  }
}

/** @param {ConversationStore} store */
export async function writeIndex(store) {
  // Unread counts describe the files on disk, not copies still waiting to be written.
  const conversations = store.list().map((summary) => {
    const onDisk = store.diskUnread.get(summary.id);
    if (onDisk === undefined) return summary;
    const { unreadCount: _cached, ...rest } = summary;
    return onDisk > 0 ? { ...rest, unreadCount: onDisk } : rest;
  });
  const record = { version: INDEX_VERSION, selectedId: store.selectedId, conversations };
  await atomicWrite(store, store.indexFile, JSON.stringify(record));
}

/** Write every waiting copy, then the index. Reports, never throws. @param {ConversationStore} store */
export async function drain(store) {
  /** @type {unknown} */
  let failure = null;
  let wrote = false;
  // Each copy leaves `pending` only as its own write starts, so a read never finds it in neither.
  for (const id of [...store.pending.keys()]) {
    const record = store.pending.get(id);
    if (!record) continue;
    store.pending.delete(id);
    try {
      await writeConversation(store, record);
      wrote = true;
    } catch (error) {
      failure = error;
      // Keep the newest copy for the next attempt unless a newer one already arrived.
      store.keepWaiting(id, record);
    }
  }
  if (store.indexDirty) {
    store.indexDirty = false;
    try {
      await writeIndex(store);
      wrote = true;
    } catch (error) {
      store.indexDirty = true;
      failure = failure ?? error;
    }
  }
  if (failure) {
    store.log(`Conversation history could not be saved (${errorCode(failure) ?? "error"}).`);
    store.onWriteError(failure);
  } else if (wrote) {
    store.onWriteOk();
  }
}

/**
 * Write until a copy at least as new as the one just saved is on disk. A copy that arrives while
 * one is being written makes that write skip, so each pass takes the newest copy.
 * @param {ConversationStore} store @param {string} id
 */
export async function confirmSave(store, id) {
  for (let attempt = 0; attempt < MAX_CONFIRM_ATTEMPTS; attempt += 1) {
    const waiting = store.pending.get(id);
    // Nothing waiting: an earlier write already took this copy and succeeded (a failed one puts
    // it back), or the conversation was removed, which leaves nothing to confirm.
    if (!waiting) {
      if (!store.summaries.has(id)) throw new Error(NOT_IN_HISTORY);
      return;
    }
    store.pending.delete(id);
    let wrote;
    try {
      wrote = await writeConversation(store, waiting);
    } catch (error) {
      store.keepWaiting(id, waiting);
      store.onWriteError(error);
      throw error;
    }
    if (wrote) {
      store.indexDirty = true;
      store.arm();
      store.onWriteOk();
      return;
    }
  }
  throw new Error("Conversation history is changing too quickly to confirm the save.");
}
