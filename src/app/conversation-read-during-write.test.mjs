import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, promises as fsPromises, readFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import test from "node:test";
import { controllerFor } from "./concurrent-fixture.mjs";
import { ContextKind } from "./context-kind.mjs";
import { CONVERSATION_VERSION } from "./conversation-record.mjs";
import { ConversationStore } from "./conversation-store.mjs";
import { createFakeAgent } from "./fake-cursor-agent.mjs";
import { dispatchIpc } from "./ipc.mjs";

/*
 * A conversation's first write goes to a temporary file and is then renamed into place. Between
 * the store taking the waiting copy for that write and the rename, the file does not exist yet.
 * Reading the conversation in that window must return it, and must not drop it from History.
 * Each test holds one file system call deterministically, through the store's `fs` option.
 */

/**
 * @typedef {Record<string, unknown> & { id: string, title: string, messages: Array<{ id: string, content: string }> }} SavedRecord
 * @typedef {{ fs: typeof fsPromises, held: Promise<void>, open: () => void }} HeldWrite
 * @typedef {typeof HeldCall[keyof typeof HeldCall]} HeldCallName
 */

/** The file system call a test holds on the conversation's file. */
const HeldCall = Object.freeze({ RENAME: "rename", STAT: "stat" });

/** @returns {string} a conversations folder that does not exist yet */
function conversationsFolder() {
  return join(mkdtempSync(join(tmpdir(), "deskpet-read-during-write-")), "conversations");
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
 * The real file system, except that one call on `<id>.json` (`rename` into it, or `stat` of it)
 * waits until `open()`. `held` resolves once that call has been reached. Holding `rename` holds a
 * write after its copy left the store's waiting list and before the conversation file exists.
 * @param {string} id
 * @param {HeldCallName} [method]
 * @returns {HeldWrite}
 */
function holdWriteOf(id, method = HeldCall.RENAME) {
  /** @type {() => void} */
  let open = () => {};
  /** @type {Promise<void>} */
  const opened = new Promise((resolveOpen) => {
    open = () => resolveOpen();
  });
  /** @type {() => void} */
  let reached = () => {};
  /** @type {Promise<void>} */
  const held = new Promise((resolveHeld) => {
    reached = () => resolveHeld();
  });
  /**
   * @param {string} file
   * @returns {Promise<void>}
   */
  const gate = async (file) => {
    if (basename(file) !== `${id}.json`) return;
    reached();
    await opened;
  };
  const fs = {
    ...fsPromises,
    /**
     * @param {string} from
     * @param {string} to
     */
    async rename(from, to) {
      if (method === HeldCall.RENAME) await gate(to);
      return fsPromises.rename(from, to);
    },
    /** @param {string} file */
    async stat(file) {
      if (method === HeldCall.STAT) await gate(file);
      return fsPromises.stat(file);
    },
  };
  return { fs: /** @type {typeof fsPromises} */ (fs), held, open };
}

/**
 * A store whose timers never fire on their own: only `flush` writes.
 * @param {string} directory
 * @param {typeof fsPromises} fs
 */
function storeWith(directory, fs) {
  return new ConversationStore({ directory, fs, setTimer: () => ({}), clearTimer: () => {} });
}

/** @param {string} directory @param {string} id */
function fileOf(directory, id) {
  return join(directory, `${id}.json`);
}

test("a conversation read during its first write is returned and stays in History", async () => {
  const directory = conversationsFolder();
  const saved = finished("Tide tables");
  const write = holdWriteOf(saved.id);
  const store = storeWith(directory, write.fs);
  await store.load();
  void store.save(saved);
  const flushing = store.flush();
  await write.held;
  assert.equal(existsSync(fileOf(directory, saved.id)), false, "the write is held before its rename");

  const shown = await store.read(saved.id);
  assert.equal(shown?.id, saved.id, "the copy being written is returned");
  assert.deepEqual(shown?.messages.map((message) => message.content), ["Ask about Tide tables", "Answer about Tide tables"]);
  assert.equal(store.has(saved.id), true, "the conversation is not forgotten");
  assert.deepEqual(store.list().map((summary) => summary.id), [saved.id]);
  assert.equal(store.skipped, 0);

  write.open();
  await flushing;
  assert.equal(JSON.parse(readFileSync(fileOf(directory, saved.id), "utf8")).id, saved.id);
  assert.equal((await store.read(saved.id))?.id, saved.id, "read from the file once it is written");
  await store.close();
});

test("a missing file is not forgotten while its first write is in progress", async () => {
  const directory = conversationsFolder();
  const saved = finished("Harbour lights");
  const write = holdWriteOf(saved.id);
  const store = storeWith(directory, write.fs);
  await store.load();
  void store.save(saved);
  const flushing = store.flush();
  await write.held;

  // The file is missing on disk only because it is being written: it is not dropped from History.
  assert.equal(await store.readFile(saved.id), null);
  assert.equal(store.has(saved.id), true);

  write.open();
  await flushing;
  assert.equal((await store.read(saved.id))?.id, saved.id);
  await store.close();
});

test("a conversation waiting behind another one's write in the same batch is returned and kept", async () => {
  const directory = conversationsFolder();
  const first = finished("Ferry times");
  const second = finished("Lighthouse");
  const write = holdWriteOf(first.id);
  const store = storeWith(directory, write.fs);
  await store.load();
  void store.save(first);
  void store.save(second);
  const flushing = store.flush();
  await write.held;
  assert.equal(existsSync(fileOf(directory, second.id)), false, "the second write has not started");

  assert.equal((await store.read(second.id))?.id, second.id);
  assert.equal(store.has(second.id), true);

  write.open();
  await flushing;
  assert.equal(JSON.parse(readFileSync(fileOf(directory, second.id), "utf8")).id, second.id);
  await store.close();
});

test("a file that is really missing is still reported and left out of History", async () => {
  const directory = conversationsFolder();
  const saved = finished("Old notes");
  const store = storeWith(directory, fsPromises);
  await store.load();
  await store.save(saved, { immediate: true });
  unlinkSync(fileOf(directory, saved.id));

  assert.equal(await store.read(saved.id), null);
  assert.equal(store.has(saved.id), false);
  await store.close();
});

test("a copy saved while a missing file is being read is returned, and the conversation is kept", async () => {
  const directory = conversationsFolder();
  const saved = finished("Tide tables");
  const store = storeWith(directory, fsPromises);
  await store.load();
  await store.save(saved, { immediate: true });
  unlinkSync(fileOf(directory, saved.id));
  const read = holdWriteOf(saved.id, HeldCall.STAT);
  store.fs = read.fs;

  const reading = store.read(saved.id);
  await read.held;
  void store.save({ ...saved, title: "Tide tables, again" });
  read.open();
  assert.equal((await reading)?.title, "Tide tables, again", "the copy waiting to be written is the newest");
  assert.equal(store.has(saved.id), true);
  await store.flush();
  assert.equal(JSON.parse(readFileSync(fileOf(directory, saved.id), "utf8")).title, "Tide tables, again");
  await store.close();
});

test("History opens a saved conversation while its first write is in progress", async () => {
  const directory = conversationsFolder();
  const saved = finished("Tide tables");
  const write = holdWriteOf(saved.id);
  const store = storeWith(directory, write.fs);
  const controller = controllerFor(createFakeAgent(), { conversationStore: store });
  try {
    await controller.loadHistory();
    controller.setPanelOpen(true);
    void store.save(saved);
    const flushing = store.flush();
    await write.held;

    const shown = await dispatchIpc(controller, "select-conversation", { id: saved.id });
    assert.equal(shown.viewing?.id, saved.id);
    assert.match(shown.viewing?.messages.map((/** @type {{ content: string }} */ message) => message.content).join("\n") ?? "", /Answer about Tide tables/);
    assert.ok(shown.history.items.some((/** @type {{ id: string }} */ item) => item.id === saved.id), "still listed in History");

    write.open();
    await flushing;
    assert.equal(existsSync(fileOf(directory, saved.id)), true);
  } finally {
    write.open();
    await controller.shutdown();
  }
});
