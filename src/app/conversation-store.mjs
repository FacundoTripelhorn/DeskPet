import { promises as fsPromises } from "node:fs";
import { join } from "node:path";
import { isConversationId, normalizeConversation, unreadIdsIn } from "./conversation-record.mjs";
import { byRecent, summarize } from "./conversation-summary.mjs";
import { mergeTranscript, reviveConversation } from "./conversation-transcript.mjs";
import { wait } from "./conversation-files.mjs";
import { HistoryStatus, loadHistory, readConversationFile } from "./conversation-load.mjs";
import { NOT_IN_HISTORY, confirmSave, drain } from "./conversation-writes.mjs";
import { markConversationRead, removeConversation, renameConversation } from "./conversation-edits.mjs";
import { SHUTTING_DOWN } from "./controller-messages.mjs";

export const CONVERSATIONS_FOLDER = "conversations";
export const INDEX_FILE = "index.json";

/**
 * @typedef {import("./conversation-record.mjs").Conversation} Conversation
 * @typedef {import("./conversation-record.mjs").Fields} Fields
 * @typedef {import("./conversation-summary.mjs").ConversationSummary} ConversationSummary
 * @typedef {import("./conversation-load.mjs").LoadResult} LoadResult
 * @typedef {import("./conversation-files.mjs").StoreFs} StoreFs
 * @typedef {ReturnType<typeof setTimeout>} Timer
 * @typedef {{
 *   directory: string, fs?: StoreFs, delayMs?: number, setTimer?: (fn: () => void, ms: number) => unknown,
 *   clearTimer?: (timer: unknown) => void, log?: (message: string) => void, onWriteError?: (error: unknown) => void,
 *   onWriteOk?: () => void, retryDelay?: (ms: number) => Promise<void>,
 * }} StoreOptions
 */

/**
 * Local conversation history under `<userData>/conversations/`.
 * One JSON file per conversation plus `index.json` for the list. Every write
 * goes to a temporary file and is renamed into place. Writes run one at a
 * time. Saves are batched: a streaming reply writes at most once per
 * `delayMs`, and `flush` writes everything that is waiting. Until a copy's
 * file is in place, reads return the copy itself.
 * Saves merge into the complete persisted transcript; a live window cannot
 * replace it. Conversations are never deleted automatically.
 * The store never talks to Cursor and never throws on damaged files.
 */
export class ConversationStore {
  /** @param {StoreOptions} options */
  constructor({
    directory,
    fs = fsPromises,
    delayMs = 1000,
    setTimer = setTimeout,
    clearTimer = (timer) => clearTimeout(/** @type {Timer} */ (timer)),
    log = () => {},
    onWriteError = () => {},
    onWriteOk = () => {},
    retryDelay = wait,
  }) {
    if (typeof directory !== "string" || directory.length === 0) throw new Error("The conversation folder is not configured.");
    this.directory = directory;
    this.fs = fs;
    this.delayMs = delayMs;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.log = log;
    this.onWriteError = onWriteError;
    this.onWriteOk = onWriteOk;
    this.retryDelay = retryDelay;
    /** @type {Map<string, ConversationSummary>} */
    this.summaries = new Map();
    /** @type {Map<string, Conversation>} */
    this.transcripts = new Map();
    /**
     * How many unread replies each conversation's file on disk has, as far as this store knows:
     * from the index at startup, then from every file it reads or writes. The index is written
     * from this, never from a copy still waiting to be written, so the index cannot claim a read
     * (or an unread reply) its file does not have.
     * @type {Map<string, number>}
     */
    this.diskUnread = new Map();
    /** @type {string | null} */
    this.selectedId = null;
    /** @type {Map<string, Fields>} The copy each conversation is waiting to have written. */
    this.pending = new Map();
    /** @type {Map<string, Fields>} The copy each write in progress took from `pending`, until its file is in place. */
    this.writing = new Map();
    this.indexDirty = false;
    /** @type {unknown} */
    this.timer = null;
    /** @type {Promise<unknown>} */
    this.chain = Promise.resolve();
    this.loaded = false;
    this.closed = false;
    /** Saved conversations left out because they could not be used. */
    this.skipped = 0;
  }

  /**
   * Record what a conversation file on disk says about unread replies. A change makes the index
   * dirty: an index written while an older copy was on disk must be written again once a newer
   * copy lands, or it would keep the older count (seen with overlapping batched writes).
   * @param {Conversation} record
   */
  noteDisk(record) {
    if (!record?.id) return;
    const count = unreadIdsIn(record.unreadMessageIds, record.messages).length;
    if (this.diskUnread.get(record.id) !== count) this.indexDirty = true;
    this.diskUnread.set(record.id, count);
  }

  get indexFile() {
    return join(this.directory, INDEX_FILE);
  }

  /** @param {string} id */
  fileFor(id) {
    if (!isConversationId(id)) throw new Error("Unknown conversation.");
    return join(this.directory, `${id}.json`);
  }

  list() {
    return [...this.summaries.values()].sort(byRecent).map((summary) => ({ ...summary, context: { ...summary.context } }));
  }

  /** @param {string} id */
  has(id) {
    return this.summaries.has(id);
  }

  /** @param {string} id */
  summary(id) {
    const found = this.summaries.get(id);
    return found ? { ...found, context: { ...found.context } } : null;
  }

  /** Read the list (conversation-load.mjs). @returns {Promise<LoadResult>} */
  async load() {
    if (this.loaded) return { status: HistoryStatus.OK, selectedId: this.selectedId, conversations: this.list() };
    this.loaded = true;
    return loadHistory(this);
  }

  /** @param {string} id */
  readFile(id) {
    return readConversationFile(this, id);
  }

  /** @param {string} id */
  forget(id) {
    this.transcripts.delete(id);
    this.diskUnread.delete(id);
    if (this.summaries.delete(id)) this.indexDirty = true;
    if (this.selectedId === id) {
      this.selectedId = null;
      this.indexDirty = true;
    }
  }

  /**
   * The copy waiting to be written or being written, if any: newer than the file, which a first
   * write has not created yet.
   * @param {string} id
   * @returns {Conversation | null} the copy, normalized and redacted as it is written
   */
  unwrittenCopy(id) {
    const copy = this.pending.get(id) ?? this.writing.get(id);
    return copy ? normalizeConversation(copy, { redact: true }) : null;
  }

  /**
   * Put back the copy a failed write took from `pending`, to be written later. A newer copy that
   * arrived meanwhile is kept instead, and a conversation no longer in History gets nothing back.
   * @param {string} id
   * @param {Fields | undefined} copy the copy that was waiting before the write, if any
   */
  keepWaiting(id, copy) {
    if (copy && this.summaries.has(id) && !this.pending.has(id)) this.pending.set(id, copy);
  }

  /** The newest saved copy of one conversation, revived for display. @param {string} id */
  async read(id) {
    if (!isConversationId(id) || !this.summaries.has(id)) return null;
    // Still listed after a missing file: a write took or handed back its copy during the read.
    const record = this.unwrittenCopy(id)
      ?? await this.readFile(id)
      ?? (this.summaries.has(id) ? this.unwrittenCopy(id) : null);
    if (!record) {
      this.scheduleIndex();
      return null;
    }
    return reviveConversation(record).record;
  }

  /**
   * Queue the latest copy of a conversation. The list updates right away.
   * `immediate` writes now (still after any write in progress); otherwise the
   * write is batched with everything else that arrives within `delayMs`.
   * @param {Fields} record @param {{ immediate?: boolean }} [options]
   */
  save(record, { immediate = false } = {}) {
    if (this.closed) return Promise.resolve();
    // Only the list entry is needed now; messages are checked and redacted when written.
    const head = normalizeConversation({ ...record, messages: [] });
    if (!head) return Promise.resolve();
    const previous = this.pending.get(head.id) ?? this.transcripts.get(head.id);
    const merged = mergeTranscript(previous, record) ?? record;
    const incomingCount = Array.isArray(record.messages) ? record.messages.length : 0;
    const mergedCount = Array.isArray(merged.messages) ? merged.messages.length : incomingCount;
    const knownCount = this.summaries.get(head.id)?.messageCount ?? 0;
    // The list entry says right away how many replies are unread, so the marker
    // and History never wait for the batched write.
    const unread = unreadIdsIn(merged.unreadMessageIds, merged.messages).length;
    this.pending.set(head.id, merged);
    this.summaries.set(head.id, {
      ...summarize(head),
      messageCount: Math.max(mergedCount, knownCount),
      ...(unread > 0 ? { unreadCount: unread } : {}),
    });
    this.indexDirty = true;
    if (immediate) return this.flush();
    this.arm();
    return Promise.resolve();
  }

  /**
   * `save` that says whether the disk has it. It resolves only once this copy, or a
   * newer copy of the same conversation, is in the conversation file, and rejects when that write
   * failed. `flush` cannot tell its callers this: it reports failures through `onWriteError` and
   * keeps the copy for a later attempt. Used where a change must not be reported as done while it
   * exists only in memory, such as a reply being read. A failure is also reported through
   * `onWriteError`, and the copy is kept for the next attempt, as with any other save.
   * @param {Fields} record
   */
  saveConfirmed(record) {
    if (this.closed) return Promise.reject(new Error(SHUTTING_DOWN));
    const id = record?.id;
    if (!isConversationId(id)) return Promise.reject(new Error("Unknown conversation."));
    void this.save(record);
    return this.enqueue(() => confirmSave(this, id));
  }

  /** @param {string | null} id */
  setSelected(id) {
    const next = isConversationId(id) && this.summaries.has(id) ? id : null;
    if (next === this.selectedId) return;
    this.selectedId = next;
    this.scheduleIndex();
  }

  scheduleIndex() {
    if (this.closed) return;
    this.indexDirty = true;
    this.arm();
  }

  arm() {
    if (this.timer || this.closed) return;
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.flush();
    }, this.delayMs);
    /** @type {{ unref?: () => unknown } | null} */ (this.timer)?.unref?.();
  }

  /** Write everything that is waiting. Resolves after the write, even when it failed. */
  flush() {
    if (this.timer) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    return this.enqueue(() => drain(this)).catch(() => {});
  }

  /** Run `task` after every write before it. @template T @param {() => T | Promise<T>} task @returns {Promise<T>} */
  enqueue(task) {
    const run = this.chain.then(task);
    this.chain = run.catch(() => {});
    return run;
  }

  /** @param {string} id */
  requireListed(id) {
    return isConversationId(id) && this.summaries.has(id) ? null : Promise.reject(new Error(NOT_IN_HISTORY));
  }

  /** Rename a saved conversation that is not the one DeskPet is writing to. @param {string} id @param {string} title */
  rename(id, title) {
    return this.requireListed(id) ?? renameConversation(this, id, title);
  }

  /** Mark replies as read; `messageIds` null marks all of them. @param {string} id @param {string[] | null} [messageIds] */
  markRead(id, messageIds = null) {
    return this.requireListed(id) ?? markConversationRead(this, id, messageIds);
  }

  /** Remove DeskPet's local copy only. @param {string} id */
  remove(id) {
    return this.requireListed(id) ?? removeConversation(this, id);
  }

  async close() {
    await this.flush();
    await this.chain;
    this.closed = true;
  }
}
