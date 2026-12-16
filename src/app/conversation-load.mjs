import { join } from "node:path";
import { SystemError, errorCode } from "../providers/cursor/process-facts.mjs";
import { CONVERSATION_VERSION, normalizeConversation } from "./conversation-record.mjs";
import { ConversationStatus } from "./conversation-status.mjs";
import { parseIndex, summarize } from "./conversation-summary.mjs";
import { migrateConversation, reviveConversation } from "./conversation-transcript.mjs";
import { MAX_CONVERSATION_BYTES, MAX_INDEX_BYTES, StoreErrorCode, isTempFile, modifiedTime, moveAside, readJson } from "./conversation-files.mjs";
import { peekUnread, writtenSince } from "./conversation-peek.mjs";

/**
 * Reading History from disk for `ConversationStore`: the folder at startup, the index, and one
 * conversation file. Damaged files are moved aside or left in place, never deleted, and nothing
 * here throws on a damaged file except `readForMerge`, which must not let a write replace it.
 */

/** What `load` found. */
export const HistoryStatus = Object.freeze({ OK: "ok", EMPTY: "empty", UNREADABLE: "unreadable", RECOVERED: "recovered" });
const IndexStatus = Object.freeze({ OK: "ok", MISSING: "missing", CORRUPT: "corrupt", INVALID: "invalid" });
const FILE_PATTERN = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/i;

/**
 * @typedef {import("./conversation-store.mjs").ConversationStore} ConversationStore
 * @typedef {import("./conversation-record.mjs").Conversation} Conversation
 * @typedef {import("./conversation-summary.mjs").ConversationSummary} ConversationSummary
 * @typedef {import("./conversation-summary.mjs").ConversationIndex} ConversationIndex
 * @typedef {typeof HistoryStatus[keyof typeof HistoryStatus]} HistoryStatusName
 * @typedef {{ status: HistoryStatusName, selectedId: string | null, conversations: ConversationSummary[] }} LoadResult
 * @typedef {{ status: typeof IndexStatus[keyof typeof IndexStatus], record: ConversationIndex | null }} IndexRead
 */

/** @param {ConversationStore} store @param {string[]} names */
async function conversationFiles(store, names) {
  /** @type {Set<string>} */
  const fileIds = new Set();
  for (const name of names) {
    // A leftover temporary file is DeskPet's own half-finished write, never a conversation.
    if (isTempFile(name)) await store.fs.unlink(join(store.directory, name)).catch(() => {});
    const match = FILE_PATTERN.exec(name);
    if (match) fileIds.add(match[1]);
  }
  return fileIds;
}

/**
 * The other direction from the unread check: a file written after the index may have unread
 * replies the index never heard of, because DeskPet stopped between the two writes. Only those
 * files are looked at, and only to count: a damaged file stays listed, untouched, and is dealt
 * with when it is opened.
 * @param {ConversationStore} store @param {ConversationSummary} summary @param {number | null} indexTime
 */
async function countLateUnread(store, summary, indexTime) {
  if (!await writtenSince(store.fs, store.fileFor(summary.id), indexTime)) return;
  const count = await peekUnread(store.fs, store.fileFor(summary.id), summary.id);
  if (count === null || count <= 0) return;
  store.summaries.set(summary.id, { ...summary, unreadCount: count });
  store.diskUnread.set(summary.id, count);
  store.indexDirty = true;
}

/**
 * Take the index's entries whose files exist. Returns the ids whose files must be read.
 * @param {ConversationStore} store @param {IndexRead} index @param {Set<string>} fileIds
 */
async function takeIndex(store, index, fileIds) {
  /** @type {Set<string>} */
  const toRead = new Set();
  const indexTime = index.status === IndexStatus.OK ? await modifiedTime(store.fs, store.indexFile) : null;
  for (const summary of index.record?.conversations ?? []) {
    if (!fileIds.has(summary.id)) {
      store.indexDirty = true;
      continue;
    }
    store.summaries.set(summary.id, summary);
    store.diskUnread.set(summary.id, summary.unreadCount ?? 0);
    // The index is a cache. An unread count is checked against its file, so a count left behind
    // by an index write that failed before quitting cannot show a marker the file does not
    // support. Only conversations with a count are opened.
    if (summary.status === ConversationStatus.ACTIVE || (summary.unreadCount ?? 0) > 0) toRead.add(summary.id);
    else await countLateUnread(store, summary, indexTime);
  }
  return toRead;
}

/** @param {ConversationStore} store @param {Set<string>} toRead */
async function readListed(store, toRead) {
  for (const id of toRead) {
    const record = await readConversationFile(store, id);
    if (!record) continue;
    const revived = reviveConversation(record);
    store.summaries.set(id, summarize(revived.record));
    store.transcripts.set(id, revived.record);
    store.indexDirty = true;
    if (revived.changed) store.pending.set(id, revived.record);
  }
}

/**
 * Read the list. A missing folder is an empty history. A damaged index is rebuilt from the
 * conversation files. A conversation that was still active when DeskPet stopped is revived as
 * ended or interrupted and written back.
 * @param {ConversationStore} store @returns {Promise<LoadResult>}
 */
export async function loadHistory(store) {
  let names;
  try {
    names = await store.fs.readdir(store.directory);
  } catch (error) {
    if (errorCode(error) === SystemError.NO_SUCH_FILE) return { status: HistoryStatus.EMPTY, selectedId: null, conversations: [] };
    store.log(`Conversation history could not be read (${errorCode(error) ?? "error"}).`);
    return { status: HistoryStatus.UNREADABLE, selectedId: null, conversations: [] };
  }
  const fileIds = await conversationFiles(store, names);
  const index = await readIndex(store);
  /** @type {HistoryStatusName} */
  let status = index.status === IndexStatus.OK || (index.status === IndexStatus.MISSING && fileIds.size === 0)
    ? HistoryStatus.OK : HistoryStatus.RECOVERED;
  const toRead = await takeIndex(store, index, fileIds);
  for (const id of fileIds) {
    if (store.summaries.has(id)) continue;
    toRead.add(id);
    store.indexDirty = true;
    status = HistoryStatus.RECOVERED;
  }
  await readListed(store, toRead);
  const selected = index.record?.selectedId ?? null;
  store.selectedId = selected && store.summaries.has(selected) ? selected : null;
  if (store.selectedId !== selected) store.indexDirty = true;
  if (store.indexDirty || store.pending.size > 0) await store.flush();
  return { status, selectedId: store.selectedId, conversations: store.list() };
}

/** @param {ConversationStore} store @returns {Promise<IndexRead>} */
export async function readIndex(store) {
  let parsed;
  try {
    parsed = await readJson(store.fs, store.indexFile, MAX_INDEX_BYTES);
  } catch (error) {
    if (errorCode(error) === SystemError.NO_SUCH_FILE) return { status: IndexStatus.MISSING, record: null };
    store.log(`Conversation index is unusable (${errorCode(error) ?? "invalid"}); rebuilding it from the saved conversations.`);
    await moveAside(store.fs, store.indexFile);
    return { status: IndexStatus.CORRUPT, record: null };
  }
  const record = parseIndex(parsed);
  if (!record) {
    store.log("Conversation index has an unexpected shape; rebuilding it from the saved conversations.");
    await moveAside(store.fs, store.indexFile);
    return { status: IndexStatus.INVALID, record: null };
  }
  return { status: IndexStatus.OK, record };
}

/** Leave a conversation out of History, with a log line that names no path. @param {ConversationStore} store @param {string} id @param {string} message */
function skip(store, id, message) {
  store.log(message);
  store.forget(id);
  store.skipped += 1;
  return null;
}

/** @param {unknown} parsed */
function fromNewerDeskPet(parsed) {
  const version = /** @type {{ version?: unknown } | null} */ (parsed)?.version;
  return typeof version === "number" && version > CONVERSATION_VERSION;
}

/**
 * Read one conversation file. Damaged files are moved aside, never deleted.
 * @param {ConversationStore} store @param {string} id @returns {Promise<Conversation | null>}
 */
export async function readConversationFile(store, id) {
  const file = store.fileFor(id);
  let parsed;
  try {
    parsed = await readJson(store.fs, file, MAX_CONVERSATION_BYTES);
  } catch (error) {
    const code = errorCode(error);
    if (code === SystemError.NO_SUCH_FILE) {
      // Missing only because its first write has not landed yet: it stays in History.
      if (!store.pending.has(id) && !store.writing.has(id)) store.forget(id);
      return null;
    }
    if (code === StoreErrorCode.TOO_LARGE) return skip(store, id, "A saved conversation is too large to open; it was left on disk and left out of History.");
    if (code === StoreErrorCode.NOT_JSON) await moveAside(store.fs, file);
    return skip(store, id, `A saved conversation is unusable (${code ?? "error"}); it was left out of History.`);
  }
  if (fromNewerDeskPet(parsed)) return skip(store, id, "A saved conversation comes from a newer DeskPet; it was left untouched and out of History.");
  const record = normalizeConversation(migrateConversation(parsed));
  if (!record || record.id !== id) {
    await moveAside(store.fs, file);
    return skip(store, id, "A saved conversation has an unexpected shape; it was left out of History.");
  }
  store.transcripts.set(id, record);
  store.noteDisk(record);
  return record;
}

/**
 * Read the file so a later window can merge into it. Missing is empty history for this id. A
 * newer or unreadable file is not overwritten: those throw.
 * @param {ConversationStore} store @param {string} id @returns {Promise<Conversation | null>}
 */
export async function readForMerge(store, id) {
  let parsed;
  try {
    parsed = await readJson(store.fs, store.fileFor(id), MAX_CONVERSATION_BYTES);
  } catch (error) {
    if (errorCode(error) === SystemError.NO_SUCH_FILE) return null;
    throw error;
  }
  if (fromNewerDeskPet(parsed)) {
    throw Object.assign(new Error("A saved conversation comes from a newer DeskPet."), { code: StoreErrorCode.NEWER });
  }
  const record = normalizeConversation(migrateConversation(parsed));
  if (!record || record.id !== id) {
    throw Object.assign(new Error("A saved conversation has an unexpected shape."), { code: StoreErrorCode.INVALID });
  }
  store.transcripts.set(id, record);
  store.noteDisk(record);
  return record;
}
