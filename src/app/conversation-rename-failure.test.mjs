import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, promises as fsPromises, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import test from "node:test";
import { ContextKind } from "./context-kind.mjs";
import { CONVERSATION_VERSION } from "./conversation-record.mjs";
import { ConversationStore } from "./conversation-store.mjs";

/*
 * Rename takes the conversation's waiting copy to write it with the new name. When that write
 * fails, the copy goes back to wait for the next write, as with Mark as read: nothing that was
 * only in memory is lost. Each test makes the write fail deterministically through the store's
 * `fs` option, by refusing the rename that would put the conversation file in place.
 */

/**
 * @typedef {{ id: string, role: string, createdAt: number, content: string, status: string }} SavedMessage
 * @typedef {Record<string, unknown> & { id: string, title: string, updatedAt: number, messages: SavedMessage[] }} SavedRecord
 * @typedef {{ fs: typeof fsPromises, refuse: (on: boolean) => void, onRefusal: (hook: () => void) => void }} RefusingDisk
 */

/** The error code the refused write fails with: one the store does not retry. */
const DISK_FULL = "ENOSPC";
/** The error the person sees when a rename cannot be saved. */
const RENAME_NOT_SAVED = /DeskPet could not save the new name\./;

/** @returns {string} a conversations folder that does not exist yet */
function conversationsFolder() {
  return join(mkdtempSync(join(tmpdir(), "deskpet-rename-failure-")), "conversations");
}

/**
 * A finished conversation, as the runtime hands it to the store.
 * @param {string} title
 * @returns {SavedRecord}
 */
function finished(title) {
  const createdAt = 1_000;
  return {
    version: CONVERSATION_VERSION,
    id: randomUUID(),
    title,
    titleSource: "auto",
    provider: "cursor",
    providerSessionId: `sess-${title}`,
    context: { kind: ContextKind.PROJECT, cwd: resolve("/work/site"), label: "site" },
    createdAt,
    updatedAt: createdAt + 10,
    status: "ended",
    messages: [
      { id: "m1", role: "user", createdAt, content: `Ask about ${title}`, status: "complete" },
      { id: "m2", role: "assistant", createdAt: createdAt + 5, content: `Answer about ${title}`, status: "complete" },
    ],
  };
}

/**
 * The same conversation with one more exchange, as a later save hands it to the store.
 * @param {SavedRecord} saved
 * @returns {SavedRecord}
 */
function withFollowUp(saved) {
  const at = saved.updatedAt + 100;
  return {
    ...saved,
    updatedAt: at + 5,
    messages: [
      ...saved.messages,
      { id: "m3", role: "user", createdAt: at, content: "And the follow-up?", status: "complete" },
      { id: "m4", role: "assistant", createdAt: at + 5, content: "Here is the follow-up.", status: "complete" },
    ],
  };
}

/**
 * The real file system, except that while `refuse(true)` is on, renaming a temporary file into
 * `<id>.json` fails with a full disk. `onRefusal` runs a hook just before the refusal.
 * @param {string} id
 * @returns {RefusingDisk}
 */
function refusingDisk(id) {
  let refusing = false;
  /** @type {() => void} */
  let hook = () => {};
  const fs = {
    ...fsPromises,
    /**
     * @param {string} from
     * @param {string} to
     */
    async rename(from, to) {
      if (refusing && basename(to) === `${id}.json`) {
        hook();
        throw Object.assign(new Error("disk full"), { code: DISK_FULL });
      }
      return fsPromises.rename(from, to);
    },
  };
  return {
    fs: /** @type {typeof fsPromises} */ (fs),
    refuse: (on) => {
      refusing = on;
    },
    onRefusal: (next) => {
      hook = next;
    },
  };
}

/**
 * A store whose timers never fire on their own: only `flush` writes. Write errors are collected.
 * @param {string} directory
 * @param {typeof fsPromises} fs
 * @param {unknown[]} errors
 * @returns {ConversationStore}
 */
function storeWith(directory, fs, errors) {
  return new ConversationStore({
    directory,
    fs,
    setTimer: () => ({}),
    clearTimer: () => {},
    onWriteError: (error) => errors.push(error),
  });
}

/**
 * The conversation file on disk.
 * @param {string} directory
 * @param {string} id
 * @returns {SavedRecord}
 */
function fileOf(directory, id) {
  return JSON.parse(readFileSync(join(directory, `${id}.json`), "utf8"));
}

/**
 * @param {{ messages: SavedMessage[] } | null | undefined} record
 * @returns {string[] | undefined} the text of each message, in order
 */
function contents(record) {
  return record?.messages.map((message) => message.content);
}

test("a failed rename keeps a conversation that was never written, and the next flush writes it", async () => {
  const directory = conversationsFolder();
  const saved = finished("Tide tables");
  const disk = refusingDisk(saved.id);
  /** @type {unknown[]} */
  const errors = [];
  const store = storeWith(directory, disk.fs, errors);
  await store.load();
  void store.save(saved);
  disk.refuse(true);

  await assert.rejects(store.rename(saved.id, "Renamed tides"), RENAME_NOT_SAVED);
  assert.equal(errors.length, 1, "the failure is reported once");
  assert.equal(existsSync(join(directory, `${saved.id}.json`)), false, "nothing was written");

  const shown = await store.read(saved.id);
  assert.equal(shown?.id, saved.id, "the waiting copy is still returned");
  assert.deepEqual(contents(shown), contents(saved));
  assert.equal(store.has(saved.id), true, "the conversation stays in History");
  assert.equal(store.summary(saved.id)?.title, "Tide tables", "the name that was not saved is not shown");

  disk.refuse(false);
  await store.flush();
  const written = fileOf(directory, saved.id);
  assert.deepEqual(contents(written), contents(saved), "the next flush writes the waiting copy");
  assert.equal(written.title, "Tide tables", "the failed rename is not retried");
  await store.close();
});

test("a failed rename keeps an older conversation's waiting change, and the next flush writes it", async () => {
  const directory = conversationsFolder();
  const saved = finished("Harbour lights");
  const disk = refusingDisk(saved.id);
  /** @type {unknown[]} */
  const errors = [];
  const store = storeWith(directory, disk.fs, errors);
  await store.load();
  await store.save(saved, { immediate: true });
  const later = withFollowUp(saved);
  void store.save(later);
  disk.refuse(true);

  await assert.rejects(store.rename(saved.id, "Renamed lights"), RENAME_NOT_SAVED);
  assert.equal(errors.length, 1, "the failure is reported once");
  assert.deepEqual(contents(fileOf(directory, saved.id)), contents(saved), "the file is as it was");

  const shown = await store.read(saved.id);
  assert.deepEqual(contents(shown), contents(later), "the waiting change is still returned");
  assert.equal(store.summary(saved.id)?.title, "Harbour lights");

  disk.refuse(false);
  await store.flush();
  const written = fileOf(directory, saved.id);
  assert.deepEqual(contents(written), contents(later), "the next flush writes the waiting change");
  assert.equal(written.title, "Harbour lights", "the failed rename is not retried");
  await store.close();
});

test("a newer copy saved while a rename's write fails is the one kept and written", async () => {
  const directory = conversationsFolder();
  const saved = finished("Ferry times");
  const disk = refusingDisk(saved.id);
  /** @type {unknown[]} */
  const errors = [];
  const store = storeWith(directory, disk.fs, errors);
  await store.load();
  void store.save(saved);
  const newer = withFollowUp(saved);
  disk.onRefusal(() => {
    void store.save(newer);
  });
  disk.refuse(true);

  await assert.rejects(store.rename(saved.id, "Renamed ferries"), RENAME_NOT_SAVED);
  assert.deepEqual(contents(await store.read(saved.id)), contents(newer), "the newer copy is not replaced by the older one");

  disk.refuse(false);
  await store.flush();
  assert.deepEqual(contents(fileOf(directory, saved.id)), contents(newer));
  await store.close();
});

test("a rename that is saved writes the waiting copy with the new name", async () => {
  const directory = conversationsFolder();
  const saved = finished("Lighthouse");
  const disk = refusingDisk(saved.id);
  /** @type {unknown[]} */
  const errors = [];
  const store = storeWith(directory, disk.fs, errors);
  await store.load();
  void store.save(saved);

  assert.equal((await store.rename(saved.id, "Renamed lighthouse"))?.title, "Renamed lighthouse");
  await store.flush();
  const written = fileOf(directory, saved.id);
  assert.equal(written.title, "Renamed lighthouse");
  assert.deepEqual(contents(written), contents(saved));
  assert.deepEqual(errors, []);
  await store.close();
});
