import { CONVERSATION_VERSION, normalizeConversation, unreadIdsIn } from "./conversation-record.mjs";
import { MAX_CONVERSATION_BYTES, modifiedTime, readJson } from "./conversation-files.mjs";

/*
 * Read-only looks at a saved conversation file while the store loads History: whether the file
 * changed after the index was written, and how many unread replies it has. They never move a file
 * aside, never forget a conversation and never keep a transcript.
 */

/**
 * Whether a conversation file changed at or after the index was written. Unknown is no.
 * @param {import("./conversation-files.mjs").StoreFs} fs
 * @param {string} file
 * @param {number | null} indexTime when the index was last changed, or null when unknown
 * @returns {Promise<boolean>}
 */
export async function writtenSince(fs, file, indexTime) {
  if (!Number.isFinite(indexTime)) return false;
  const fileTime = await modifiedTime(fs, file);
  return Number.isFinite(fileTime) && /** @type {number} */ (fileTime) >= /** @type {number} */ (indexTime);
}

/**
 * How many unread replies a conversation file has, or null when it cannot be used as it is.
 * @param {import("./conversation-files.mjs").StoreFs} fs
 * @param {string} file
 * @param {string} id the conversation the file must hold
 * @returns {Promise<number | null>}
 */
export async function peekUnread(fs, file, id) {
  let parsed;
  try {
    parsed = await readJson(fs, file, MAX_CONVERSATION_BYTES);
  } catch {
    // Missing, too large or not JSON: the count is unknown, and the file is dealt with when opened.
    return null;
  }
  if (/** @type {{ version?: unknown } | null} */ (parsed)?.version !== CONVERSATION_VERSION) return null;
  const record = normalizeConversation(parsed);
  if (!record || record.id !== id) return null;
  return unreadIdsIn(record.unreadMessageIds, record.messages).length;
}
