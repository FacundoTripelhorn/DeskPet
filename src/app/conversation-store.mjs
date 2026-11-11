// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
import { randomUUID } from "node:crypto";
import { promises as fsPromises } from "node:fs";
import { join } from "node:path";
import {
  CONVERSATION_VERSION,
  INDEX_VERSION,
  byRecent,
  isConversationId,
  mergeTranscript,
  migrateConversation,
  normalizeConversation,
  parseIndex,
  reviveConversation,
  summarize,
  unreadIdsIn,
} from "./conversation-record.mjs";

export const CONVERSATIONS_FOLDER = "conversations";
export const INDEX_FILE = "index.json";

const MAX_INDEX_BYTES = 32 * 1024 * 1024;
const MAX_CONVERSATION_BYTES = 32 * 1024 * 1024;
const FILE_PATTERN = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/i;
// Windows indexers and antivirus can hold a file for a moment; rename is retried briefly.
const RENAME_RETRY_MS = [40, 120, 300];
const RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);

// Not unref'd: a write waiting for its retry is work in progress, and an unref'd timer would let a
// process with nothing else pending exit mid-write (the retries are bounded: 40 + 120 + 300 ms).
const wait = (ms) => new Promise((resolveWait) => {
  setTimeout(resolveWait, ms);
});

/**
 * Local conversation history under `<userData>/conversations/`.
 * One JSON file per conversation plus `index.json` for the list. Every write
 * goes to a temporary file and is renamed into place. Writes run one at a
 * time. Saves are batched: a streaming reply writes at most once per
 * `delayMs`, and `flush` writes everything that is waiting.
 * Saves merge into the complete persisted transcript; a live window cannot
 * replace it. Conversations are never deleted automatically.
 * The store never talks to Cursor and never throws on damaged files.
 */
export class ConversationStore {
  /**
   * @param {{
   *   directory: string,
   *   fs?: any,
   *   delayMs?: number,
   *   setTimer?: (fn: () => void, ms: number) => any,
   *   clearTimer?: (timer: any) => void,
   *   log?: (message: string) => void,
   *   onWriteError?: (error: unknown) => void,
   *   onWriteOk?: () => void,
   *   retryDelay?: (ms: number) => Promise<void>,
   * }} options
   */
  constructor({
    directory,
    fs = fsPromises,
    delayMs = 1000,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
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
    this.summaries = new Map();
    this.transcripts = new Map();
    /**
     * How many unread replies each conversation's file on disk has, as far as this store knows:
     * from the index at startup, then from every file it reads or writes. The index is written
     * from this, never from a copy still waiting to be written, so the index cannot claim a read
     * (or an unread reply) its file does not have (Issue #26, Codex review on #45).
     */
    this.diskUnread = new Map();
    this.selectedId = null;
    this.pending = new Map();
    this.indexDirty = false;
    this.timer = null;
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
   */
  noteDisk(record) {
    if (!record?.id) return;
    const count = unreadIdsIn(record.unreadMessageIds, record.messages).length;
    if (this.diskUnread.get(record.id) !== count) this.indexDirty = true;
    this.diskUnread.set(record.id, count);
  }

  async modifiedTime(file) {
    try {
      const stat = await this.fs.stat(file);
      return Number.isFinite(stat?.mtimeMs) ? stat.mtimeMs : null;
    } catch {
      return null;
    }
  }

  /** Whether a conversation file changed at or after the index was written. Unknown is no. */
  async writtenSince(id, indexTime) {
    if (!Number.isFinite(indexTime)) return false;
    const fileTime = await this.modifiedTime(this.fileFor(id));
    return Number.isFinite(fileTime) && fileTime >= indexTime;
  }

  /**
   * How many unread replies a conversation file has, or null when it cannot be used as it is.
   * Read-only: it never moves a file aside, never forgets a conversation, never keeps a transcript.
   */
  async peekUnread(id) {
    let parsed;
    try {
      parsed = await this.readJson(this.fileFor(id), MAX_CONVERSATION_BYTES);
    } catch {
      return null;
    }
    if (parsed?.version !== CONVERSATION_VERSION) return null;
    const record = normalizeConversation(parsed);
    if (!record || record.id !== id) return null;
    return unreadIdsIn(record.unreadMessageIds, record.messages).length;
  }

  get indexFile() {
    return join(this.directory, INDEX_FILE);
  }

  fileFor(id) {
    if (!isConversationId(id)) throw new Error("Unknown conversation.");
    return join(this.directory, `${id}.json`);
  }

  list() {
    return [...this.summaries.values()].sort(byRecent).map((summary) => ({ ...summary, context: { ...summary.context } }));
  }

  has(id) {
    return this.summaries.has(id);
  }

  summary(id) {
    const found = this.summaries.get(id);
    return found ? { ...found, context: { ...found.context } } : null;
  }

  /**
   * Read the list. A missing folder is an empty history. A damaged index is
   * rebuilt from the conversation files. A conversation that was still active
   * when DeskPet stopped is revived as ended or interrupted and written back.
   */
  async load() {
    if (this.loaded) return { status: "ok", selectedId: this.selectedId, conversations: this.list() };
    this.loaded = true;
    let names;
    try {
      names = await this.fs.readdir(this.directory);
    } catch (error) {
      if (error?.code === "ENOENT") return { status: "empty", selectedId: null, conversations: [] };
      this.log(`Conversation history could not be read (${error?.code ?? "error"}).`);
      return { status: "unreadable", selectedId: null, conversations: [] };
    }
    for (const name of names) {
      if (name.endsWith(".tmp")) await this.fs.unlink(join(this.directory, name)).catch(() => {});
    }
    const fileIds = new Set();
    for (const name of names) {
      const match = FILE_PATTERN.exec(name);
      if (match) fileIds.add(match[1]);
    }

    let status = "ok";
    const index = await this.readIndex();
    if (index.status !== "ok") {
      if (index.status !== "missing") status = "recovered";
      else if (fileIds.size > 0) status = "recovered";
    }
    const toRead = new Set();
    const indexTime = index.status === "ok" ? await this.modifiedTime(this.indexFile) : null;
    for (const summary of index.record?.conversations ?? []) {
      if (!fileIds.has(summary.id)) {
        this.indexDirty = true;
        continue;
      }
      this.summaries.set(summary.id, summary);
      this.diskUnread.set(summary.id, summary.unreadCount ?? 0);
      // The index is a cache (Issue #26). An unread count is checked against its file, so a count
      // left behind by an index write that failed before quitting cannot show a marker the file
      // does not support. Only conversations with a count are opened.
      if (summary.status === "active" || (summary.unreadCount ?? 0) > 0) {
        toRead.add(summary.id);
        continue;
      }
      // The other direction (Codex review on #45): a file written after the index may have unread
      // replies the index never heard of, because DeskPet stopped between the two writes. Only
      // those files are looked at, and only to count: a damaged file stays listed, untouched, and
      // is dealt with when it is opened, exactly as before.
      if (await this.writtenSince(summary.id, indexTime)) {
        const count = await this.peekUnread(summary.id);
        if (count !== null && count > 0) {
          this.summaries.set(summary.id, { ...summary, unreadCount: count });
          this.diskUnread.set(summary.id, count);
          this.indexDirty = true;
        }
      }
    }
    for (const id of fileIds) {
      if (!this.summaries.has(id)) {
        toRead.add(id);
        this.indexDirty = true;
        if (status === "ok") status = "recovered";
      }
    }
    for (const id of toRead) {
      const record = await this.readFile(id);
      if (!record) continue;
      const revived = reviveConversation(record);
      this.summaries.set(id, summarize(revived.record));
      this.transcripts.set(id, revived.record);
      this.indexDirty = true;
      if (revived.changed) this.pending.set(id, revived.record);
    }
    const selected = index.record?.selectedId ?? null;
    this.selectedId = selected && this.summaries.has(selected) ? selected : null;
    if (this.selectedId !== selected) this.indexDirty = true;
    if (this.indexDirty || this.pending.size > 0) await this.flush();
    return { status, selectedId: this.selectedId, conversations: this.list() };
  }

  async readIndex() {
    let parsed;
    try {
      parsed = await this.readJson(this.indexFile, MAX_INDEX_BYTES);
    } catch (error) {
      if (error?.code === "ENOENT") return { status: "missing", record: null };
      this.log(`Conversation index is unusable (${error?.code ?? "invalid"}); rebuilding it from the saved conversations.`);
      await this.moveAside(this.indexFile);
      return { status: "corrupt", record: null };
    }
    const record = parseIndex(parsed);
    if (!record) {
      this.log("Conversation index has an unexpected shape; rebuilding it from the saved conversations.");
      await this.moveAside(this.indexFile);
      return { status: "invalid", record: null };
    }
    return { status: "ok", record };
  }

  async readJson(file, maxBytes) {
    const stat = await this.fs.stat(file);
    if (stat.size > maxBytes) {
      const error = new Error("too large");
      error.code = "ETOOLARGE";
      throw error;
    }
    const text = await this.fs.readFile(file, "utf8");
    try {
      return JSON.parse(text);
    } catch {
      const error = new Error("not JSON");
      error.code = "EJSON";
      throw error;
    }
  }

  /** Read one conversation file. Damaged files are moved aside, never deleted. */
  async readFile(id) {
    const file = this.fileFor(id);
    let parsed;
    try {
      parsed = await this.readJson(file, MAX_CONVERSATION_BYTES);
    } catch (error) {
      if (error?.code === "ENOENT") {
        this.forget(id);
        return null;
      }
      if (error?.code === "ETOOLARGE") {
        this.log("A saved conversation is too large to open; it was left on disk and left out of History.");
        this.forget(id);
        this.skipped += 1;
        return null;
      }
      this.log(`A saved conversation is unusable (${error?.code ?? "error"}); it was left out of History.`);
      if (error?.code === "EJSON") await this.moveAside(file);
      this.forget(id);
      this.skipped += 1;
      return null;
    }
    if (typeof parsed?.version === "number" && parsed.version > CONVERSATION_VERSION) {
      this.log("A saved conversation comes from a newer DeskPet; it was left untouched and out of History.");
      this.forget(id);
      this.skipped += 1;
      return null;
    }
    const record = normalizeConversation(migrateConversation(parsed));
    if (!record || record.id !== id) {
      this.log("A saved conversation has an unexpected shape; it was left out of History.");
      await this.moveAside(file);
      this.forget(id);
      this.skipped += 1;
      return null;
    }
    this.transcripts.set(id, record);
    this.noteDisk(record);
    return record;
  }

  forget(id) {
    this.transcripts.delete(id);
    this.diskUnread.delete(id);
    if (this.summaries.delete(id)) this.indexDirty = true;
    if (this.selectedId === id) {
      this.selectedId = null;
      this.indexDirty = true;
    }
  }

  async moveAside(file) {
    try {
      await this.fs.rename(file, `${file}.corrupt`);
    } catch {
      // Leaving the damaged file in place is fine; it is skipped again next time.
    }
  }

  /** The newest saved copy of one conversation, revived for display. */
  async read(id) {
    if (!isConversationId(id) || !this.summaries.has(id)) return null;
    const waiting = this.pending.get(id);
    const record = waiting ? normalizeConversation(waiting, { redact: true }) : await this.readFile(id);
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
   */
  save(record, { immediate = false } = {}) {
    if (this.closed) return Promise.resolve();
    // Only the list entry is needed now; messages are checked and redacted when written.
    const head = normalizeConversation({ ...record, messages: [] });
    if (!head) return Promise.resolve();
    const previous = this.pending.get(head.id) ?? this.transcripts.get(head.id);
    const merged = mergeTranscript(previous, record);
    const incomingCount = Array.isArray(record.messages) ? record.messages.length : 0;
    const mergedCount = Array.isArray(merged.messages) ? merged.messages.length : incomingCount;
    const knownCount = this.summaries.get(head.id)?.messageCount ?? 0;
    // The list entry says right away how many replies are unread (Issue #26), so the marker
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
   * `save` that says whether the disk has it (Issue #26). It resolves only once this copy, or a
   * newer copy of the same conversation, is in the conversation file, and rejects when that write
   * failed. `flush` cannot tell its callers this: it reports failures through `onWriteError` and
   * keeps the copy for a later attempt. Used where a change must not be reported as done while it
   * exists only in memory, such as a reply being read. A failure is also reported through
   * `onWriteError`, and the copy is kept for the next attempt, as with any other save.
   */
  saveConfirmed(record) {
    if (this.closed) return Promise.reject(new Error("DeskPet is shutting down."));
    const id = record?.id;
    if (!isConversationId(id)) return Promise.reject(new Error("Unknown conversation."));
    void this.save(record);
    return this.enqueue(async () => {
      // A copy that arrives while one is being written makes that write skip, so write again
      // until a copy at least as new as this one is on disk. Each pass takes the newest copy.
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const waiting = this.pending.get(id);
        // Nothing waiting: an earlier write already took this copy and succeeded (a failed one
        // puts it back), or the conversation was removed, which leaves nothing to confirm.
        if (!waiting) {
          if (!this.summaries.has(id)) throw new Error("That conversation is no longer in History.");
          return;
        }
        this.pending.delete(id);
        let wrote;
        try {
          wrote = await this.writeConversation(waiting);
        } catch (error) {
          if (this.summaries.has(id) && !this.pending.has(id)) this.pending.set(id, waiting);
          this.onWriteError(error);
          throw error;
        }
        if (wrote) {
          this.indexDirty = true;
          this.arm();
          this.onWriteOk();
          return;
        }
      }
      throw new Error("Conversation history is changing too quickly to confirm the save.");
    });
  }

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
    this.timer?.unref?.();
  }

  /** Write everything that is waiting. Resolves after the write, even when it failed. */
  flush() {
    if (this.timer) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    return this.enqueue(() => this.drain()).catch(() => {});
  }

  enqueue(task) {
    const run = this.chain.then(task);
    this.chain = run.catch(() => {});
    return run;
  }

  async drain() {
    const records = [...this.pending.values()];
    this.pending.clear();
    let failure = null;
    let wrote = false;
    for (const record of records) {
      try {
        await this.writeConversation(record);
        wrote = true;
      } catch (error) {
        failure = error;
        const id = record?.id;
        // Keep the newest copy for the next attempt unless a newer one already arrived.
        if (isConversationId(id) && this.summaries.has(id) && !this.pending.has(id)) this.pending.set(id, record);
      }
    }
    if (this.indexDirty) {
      this.indexDirty = false;
      try {
        await this.writeIndex();
        wrote = true;
      } catch (error) {
        this.indexDirty = true;
        failure = failure ?? error;
      }
    }
    if (failure) {
      this.log(`Conversation history could not be saved (${failure?.code ?? "error"}).`);
      this.onWriteError(failure);
    } else if (wrote) {
      this.onWriteOk();
    }
  }

  /** Resolves true when this copy was written, false when it was skipped (a newer copy is waiting, or the conversation is gone). */
  async writeConversation(record) {
    if (!record?.id || !this.summaries.has(record.id)) return false;
    // A later save already queued a newer copy; do not write or index this snapshot.
    if (this.pending.has(record.id)) return false;
    const previous = this.transcripts.get(record.id) ?? await this.readForMerge(record.id);
    const combined = mergeTranscript(previous, record);
    const normalized = normalizeConversation(combined, { redact: true });
    if (!normalized || !this.summaries.has(normalized.id)) return false;
    if (this.pending.has(normalized.id)) return false;
    const text = JSON.stringify(normalized);
    if (Buffer.byteLength(`${text}\n`, "utf8") > MAX_CONVERSATION_BYTES) {
      const error = new Error("Conversation is too large to save.");
      error.code = "ETOOLARGE";
      throw error;
    }
    await this.atomicWrite(this.fileFor(normalized.id), text);
    this.noteDisk(normalized);
    // Written. A newer copy that arrived meanwhile owns the list entry and is written next.
    if (this.pending.has(normalized.id)) return true;
    this.transcripts.set(normalized.id, normalized);
    this.summaries.set(normalized.id, summarize(normalized));
    return true;
  }

  /**
   * Read the file so a later window can merge into it. Missing is empty
   * history for this id. A newer or unreadable file is not overwritten.
   */
  async readForMerge(id) {
    const file = this.fileFor(id);
    let parsed;
    try {
      parsed = await this.readJson(file, MAX_CONVERSATION_BYTES);
    } catch (error) {
      if (error?.code === "ENOENT") return null;
      throw error;
    }
    if (typeof parsed?.version === "number" && parsed.version > CONVERSATION_VERSION) {
      const error = new Error("A saved conversation comes from a newer DeskPet.");
      error.code = "ENEWER";
      throw error;
    }
    const record = normalizeConversation(migrateConversation(parsed));
    if (!record || record.id !== id) {
      const error = new Error("A saved conversation has an unexpected shape.");
      error.code = "EINVALID";
      throw error;
    }
    this.transcripts.set(id, record);
    this.noteDisk(record);
    return record;
  }

  async writeIndex() {
    // Unread counts describe the files on disk, not copies still waiting to be written.
    const conversations = this.list().map((summary) => {
      if (!this.diskUnread.has(summary.id)) return summary;
      const { unreadCount: _cached, ...rest } = summary;
      const onDisk = this.diskUnread.get(summary.id);
      return onDisk > 0 ? { ...rest, unreadCount: onDisk } : rest;
    });
    const record = {
      version: INDEX_VERSION,
      selectedId: this.selectedId,
      conversations,
    };
    await this.atomicWrite(this.indexFile, JSON.stringify(record));
  }

  async atomicWrite(file, text) {
    await this.fs.mkdir(this.directory, { recursive: true });
    const temp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      await this.fs.writeFile(temp, `${text}\n`, { encoding: "utf8", flush: true });
      await this.renameWithRetry(temp, file);
    } catch (error) {
      await this.fs.unlink(temp).catch(() => {});
      throw error;
    }
  }

  async renameWithRetry(from, to) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.fs.rename(from, to);
        return;
      } catch (error) {
        if (!RETRY_CODES.has(error?.code) || attempt >= RENAME_RETRY_MS.length) throw error;
        await this.retryDelay(RENAME_RETRY_MS[attempt]);
      }
    }
  }

  /** Rename a saved conversation that is not the one DeskPet is writing to. */
  rename(id, title) {
    if (!isConversationId(id) || !this.summaries.has(id)) return Promise.reject(new Error("That conversation is no longer in History."));
    return this.enqueue(async () => {
      const waiting = this.pending.get(id);
      this.pending.delete(id);
      const current = waiting ? normalizeConversation(waiting) : await this.readFile(id);
      if (!current) {
        this.indexDirty = true;
        await this.writeIndex().catch(() => {});
        throw new Error("DeskPet could not read that saved conversation.");
      }
      const next = { ...current, title, titleSource: "user" };
      try {
        await this.writeConversation(next);
        this.summaries.set(id, summarize(normalizeConversation(next)));
        await this.writeIndex();
      } catch (error) {
        this.onWriteError(error);
        throw new Error("DeskPet could not save the new name.");
      }
      this.onWriteOk();
      return this.summary(id);
    });
  }

  /**
   * Mark replies of a saved conversation as read (Issue #26); `messageIds` null marks all of
   * them. The newest copy (a waiting save, else the file) is the base, and the write runs in
   * the same queue as every other write, so an older copy can never bring a read reply back.
   * Nothing is written when nothing was unread. A failed write leaves the replies unread, keeps
   * any waiting transcript for the next attempt, and rejects.
   */
  markRead(id, messageIds = null) {
    if (!isConversationId(id) || !this.summaries.has(id)) return Promise.reject(new Error("That conversation is no longer in History."));
    const drop = Array.isArray(messageIds) ? new Set(messageIds) : null;
    return this.enqueue(async () => {
      const waiting = this.pending.get(id);
      const current = waiting ? normalizeConversation(waiting) : await this.readFile(id);
      if (!current) {
        this.indexDirty = true;
        await this.writeIndex().catch(() => {});
        throw new Error("DeskPet could not read that saved conversation.");
      }
      const before = current.unreadMessageIds ?? [];
      const remaining = drop ? before.filter((messageId) => !drop.has(messageId)) : [];
      if (remaining.length === before.length) {
        // Nothing to write in the file, but the cached count may disagree with it (an index
        // write that failed earlier). The file is the source of truth: repair the cache, so a
        // marker the file does not support always clears on "Mark as read".
        const cached = this.summaries.get(id)?.unreadCount ?? 0;
        if (cached !== before.length) {
          const { unreadCount: _stale, ...rest } = this.summaries.get(id);
          this.summaries.set(id, before.length > 0 ? { ...rest, unreadCount: before.length } : rest);
          try {
            await this.writeIndex();
            this.indexDirty = false;
          } catch (error) {
            this.indexDirty = true;
            this.arm();
            this.onWriteError(error);
          }
        }
        return this.summary(id);
      }
      this.pending.delete(id);
      const next = { ...current, unreadMessageIds: remaining };
      try {
        await this.writeConversation(next);
      } catch (error) {
        // Still unread on disk: keep the waiting transcript for the next attempt.
        if (waiting && !this.pending.has(id)) this.pending.set(id, waiting);
        this.onWriteError(error);
        throw new Error("DeskPet could not save that the reply was read.");
      }
      this.summaries.set(id, summarize(normalizeConversation(next)));
      try {
        await this.writeIndex();
      } catch (error) {
        // The conversation file, the source of truth, already says read. The index is a cache
        // and is rewritten with the next save.
        this.indexDirty = true;
        this.arm();
        this.onWriteError(error);
        return this.summary(id);
      }
      this.onWriteOk();
      return this.summary(id);
    });
  }

  /** Remove DeskPet's local copy only. Nothing outside this folder is touched. */
  remove(id) {
    if (!isConversationId(id) || !this.summaries.has(id)) return Promise.reject(new Error("That conversation is no longer in History."));
    this.pending.delete(id);
    return this.enqueue(async () => {
      try {
        await this.fs.unlink(this.fileFor(id));
      } catch (error) {
        if (error?.code !== "ENOENT") {
          this.onWriteError(error);
          throw new Error("DeskPet could not remove that conversation.");
        }
      }
      this.forget(id);
      this.pending.delete(id);
      try {
        await this.writeIndex();
        this.indexDirty = false;
      } catch (error) {
        this.indexDirty = true;
        this.onWriteError(error);
      }
      return true;
    });
  }

  async close() {
    await this.flush();
    await this.chain;
    this.closed = true;
  }
}
