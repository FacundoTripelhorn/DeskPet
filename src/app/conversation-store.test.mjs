import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, promises as fsPromises, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { MAX_STORED_CONTENT } from "./conversation-record.mjs";
import { ConversationStore, INDEX_FILE } from "./conversation-store.mjs";

const GENERAL_CWD = resolve("/data/deskpet/general-chat");
const PROJECT_CWD = resolve("/work/site");

function tempDir() {
  return join(mkdtempSync(join(tmpdir(), "deskpet-history-")), "conversations");
}

function record(overrides = {}) {
  const createdAt = overrides.createdAt ?? 1_000;
  return {
    version: 1,
    id: randomUUID(),
    title: "Plan the week",
    titleSource: "auto",
    provider: "cursor",
    providerSessionId: "sess-1",
    context: { kind: "general", cwd: GENERAL_CWD, label: "General chat" },
    createdAt,
    updatedAt: createdAt + 10,
    status: "ended",
    messages: [
      { id: "m1", role: "user", createdAt, content: "Plan the week", status: "complete" },
      { id: "m2", role: "assistant", createdAt: createdAt + 5, content: "Sure.", status: "complete" },
    ],
    ...overrides,
  };
}

function manualTimers() {
  const armed = [];
  return {
    armed,
    setTimer: (fn) => {
      const timer = { fn, cleared: false };
      armed.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      if (timer) timer.cleared = true;
    },
    fire() {
      const live = armed.filter((timer) => !timer.cleared);
      armed.length = 0;
      for (const timer of live) timer.fn();
    },
  };
}

/** Real fs, with counters and switches for failure and crash simulation. */
function trackedFs({ failWrites = () => false } = {}) {
  const stats = { writes: [], renames: [], concurrent: 0, maxConcurrent: 0 };
  const fs = {
    ...fsPromises,
    readdir: (...args) => fsPromises.readdir(...args),
    readFile: (...args) => fsPromises.readFile(...args),
    stat: (...args) => fsPromises.stat(...args),
    mkdir: (...args) => fsPromises.mkdir(...args),
    unlink: (...args) => fsPromises.unlink(...args),
    async writeFile(file, text, options) {
      stats.concurrent += 1;
      stats.maxConcurrent = Math.max(stats.maxConcurrent, stats.concurrent);
      try {
        await new Promise((resolveLater) => setImmediate(resolveLater));
        if (failWrites(file)) {
          const error = new Error("denied");
          error.code = "EACCES";
          throw error;
        }
        stats.writes.push(file);
        return await fsPromises.writeFile(file, text, options);
      } finally {
        stats.concurrent -= 1;
      }
    },
    async rename(from, to) {
      stats.renames.push(to);
      return fsPromises.rename(from, to);
    },
  };
  return { fs, stats };
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

test("saved conversations survive a restart in last-updated order with their metadata", async () => {
  const directory = tempDir();
  const first = new ConversationStore({ directory });
  assert.deepEqual(await first.load(), { status: "empty", selectedId: null, conversations: [] });
  const older = record({ createdAt: 1_000, title: "Older" });
  const newer = record({
    createdAt: 5_000,
    title: "Newer",
    providerSessionId: "sess-2",
    context: { kind: "project", cwd: PROJECT_CWD, label: "site" },
  });
  await first.save(older, { immediate: true });
  await first.save(newer, { immediate: true });
  first.setSelected(older.id);
  await first.close();

  const second = new ConversationStore({ directory });
  const loaded = await second.load();
  assert.equal(loaded.status, "ok");
  assert.equal(loaded.selectedId, older.id);
  assert.deepEqual(loaded.conversations.map((item) => item.title), ["Newer", "Older"]);
  assert.deepEqual(loaded.conversations[0].context, { kind: "project", label: "site" });
  assert.equal("cwd" in loaded.conversations[0].context, false);
  const reread = await second.read(newer.id);
  assert.equal(reread.providerSessionId, "sess-2");
  assert.deepEqual(reread.context, { kind: "project", cwd: PROJECT_CWD, label: "site" });
  assert.deepEqual(reread.messages.map((message) => [message.role, message.content, message.status]), [
    ["user", "Plan the week", "complete"],
    ["assistant", "Sure.", "complete"],
  ]);
  assert.equal(reread.messages[1].createdAt, 5_005);
  const index = readJson(join(directory, INDEX_FILE));
  assert.equal(index.version, 1);
  assert.equal(index.conversations.length, 2);
});

test("writes run one at a time and every write goes through a temporary file", async () => {
  const directory = tempDir();
  const { fs, stats } = trackedFs();
  const store = new ConversationStore({ directory, fs });
  await store.load();
  const items = [record(), record(), record()];
  await Promise.all([
    ...items.map((item) => store.save(item, { immediate: true })),
    store.flush(),
  ]);
  await store.rename(items[0].id, "Renamed");
  assert.equal(stats.maxConcurrent, 1);
  assert.equal(stats.writes.every((file) => file.endsWith(".tmp")), true);
  assert.equal(readdirSync(directory).some((name) => name.endsWith(".tmp")), false);
  assert.equal(readJson(join(directory, `${items[0].id}.json`)).title, "Renamed");
});

test("streaming saves are batched into one write per timer and flush writes the latest copy", async () => {
  const directory = tempDir();
  const timers = manualTimers();
  const { fs, stats } = trackedFs();
  const store = new ConversationStore({ directory, fs, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  await store.load();
  const base = record({ status: "active" });
  for (let index = 1; index <= 100; index += 1) {
    store.save({
      ...base,
      messages: [base.messages[0], { ...base.messages[1], content: "x".repeat(index), status: "streaming" }],
    });
  }
  assert.equal(timers.armed.length, 1);
  assert.equal(stats.writes.length, 0);
  assert.equal(store.list()[0].status, "active");
  timers.fire();
  await store.flush();
  const file = join(directory, `${base.id}.json`);
  assert.equal(stats.renames.filter((name) => name === file).length, 1);
  assert.equal(readJson(file).messages[1].content, "x".repeat(100));

  store.save({ ...base, status: "ended", messages: [base.messages[0], { ...base.messages[1], content: "done", status: "complete" }] });
  await store.close();
  assert.equal(readJson(file).messages[1].content, "done");
  assert.equal(readJson(file).status, "ended");
  store.save(record());
  assert.equal(store.list().length, 1, "a closed store ignores saves");
});

test("a damaged index is rebuilt from the conversation files", async () => {
  const directory = tempDir();
  const store = new ConversationStore({ directory });
  await store.load();
  const kept = record();
  await store.save(kept, { immediate: true });
  await store.close();
  writeFileSync(join(directory, INDEX_FILE), "{\"version\":1,\"conversations\":[{\"id\":");
  const logs = [];
  const reopened = new ConversationStore({ directory, log: (line) => logs.push(line) });
  const loaded = await reopened.load();
  assert.equal(loaded.status, "recovered");
  assert.deepEqual(loaded.conversations.map((item) => item.id), [kept.id]);
  assert.equal(existsSync(join(directory, `${INDEX_FILE}.corrupt`)), true);
  assert.equal(readJson(join(directory, INDEX_FILE)).conversations[0].id, kept.id);
  assert.equal(logs.some((line) => line.includes("Plan the week")), false, "logs never include transcript text");

  writeFileSync(join(directory, INDEX_FILE), JSON.stringify({ version: 1, conversations: [{ id: "../../etc/passwd", provider: "cursor" }, "junk"] }));
  const again = new ConversationStore({ directory });
  assert.deepEqual((await again.load()).conversations.map((item) => item.id), [kept.id]);
});

test("a partial, invalid, or newer conversation file is left out without breaking the rest", async () => {
  const directory = tempDir();
  const store = new ConversationStore({ directory });
  await store.load();
  const good = record({ title: "Good" });
  const partial = record({ title: "Partial" });
  const wrongShape = record({ title: "Wrong" });
  const newer = record({ title: "Newer" });
  for (const item of [good, partial, wrongShape, newer]) await store.save(item, { immediate: true });
  await store.close();
  const partialFile = join(directory, `${partial.id}.json`);
  writeFileSync(partialFile, readFileSync(partialFile, "utf8").slice(0, 40));
  writeFileSync(join(directory, `${wrongShape.id}.json`), JSON.stringify({ version: 1, id: randomUUID(), provider: "cursor" }));
  const newerText = JSON.stringify({ ...newer, version: 2, extra: "future" });
  writeFileSync(join(directory, `${newer.id}.json`), newerText);
  writeFileSync(join(directory, `${good.id}.json.1234abcd.tmp`), "{");
  // The index still lists all four, so each is read when opened.
  const reopened = new ConversationStore({ directory });
  const loaded = await reopened.load();
  assert.equal(loaded.conversations.length, 4);
  assert.equal(readdirSync(directory).some((name) => name.endsWith(".tmp")), false);
  assert.equal((await reopened.read(good.id)).title, "Good");
  assert.equal(await reopened.read(partial.id), null);
  assert.equal(await reopened.read(wrongShape.id), null);
  assert.equal(await reopened.read(newer.id), null);
  assert.equal(reopened.skipped, 3);
  assert.deepEqual(reopened.list().map((item) => item.title), ["Good"]);
  assert.equal(existsSync(`${partialFile}.corrupt`), true);
  assert.equal(readFileSync(join(directory, `${newer.id}.json`), "utf8"), newerText, "a newer file is never rewritten");
  await reopened.close();

  // Without an index, a scan finds files and skips the unusable ones.
  await fsPromises.unlink(join(directory, INDEX_FILE));
  const scanned = new ConversationStore({ directory });
  const rescanned = await scanned.load();
  assert.equal(rescanned.status, "recovered");
  assert.deepEqual(rescanned.conversations.map((item) => item.title), ["Good"]);
  assert.equal(readFileSync(join(directory, `${newer.id}.json`), "utf8"), newerText);
});

test("a conversation that was active when DeskPet stopped is revived as ended or interrupted", async () => {
  const directory = tempDir();
  const store = new ConversationStore({ directory });
  await store.load();
  const idle = record({ status: "active", title: "Idle" });
  const midTurn = record({
    status: "active",
    title: "Mid turn",
    messages: [
      { id: "u1", role: "user", createdAt: 1, content: "Long job", status: "complete" },
      { id: "a1", role: "assistant", createdAt: 2, content: "Partial", status: "streaming" },
      { id: "u2", role: "user", createdAt: 3, content: "Then this", status: "queued" },
    ],
  });
  await store.save(idle, { immediate: true });
  await store.save(midTurn, { immediate: true });
  await store.close();

  const reopened = new ConversationStore({ directory });
  const loaded = await reopened.load();
  const byTitle = Object.fromEntries(loaded.conversations.map((item) => [item.title, item.status]));
  assert.deepEqual(byTitle, { Idle: "ended", "Mid turn": "interrupted" });
  const onDisk = readJson(join(directory, `${midTurn.id}.json`));
  assert.equal(onDisk.status, "interrupted");
  assert.deepEqual(onDisk.messages.map((message) => message.status), ["complete", "interrupted", "unsent"]);
  assert.equal(onDisk.messages[1].content, "Partial");
  assert.equal(readJson(join(directory, `${idle.id}.json`)).status, "ended");
});

test("only documented fields are written, and known secret shapes are redacted on disk", async () => {
  const directory = tempDir();
  const store = new ConversationStore({ directory });
  await store.load();
  const item = record({
    tools: [{ rawInput: { command: "cat ~/.ssh/id_rsa" } }],
    permissions: [{ title: "Shell" }],
    authToken: "should-not-exist",
    messages: [
      {
        id: "u1",
        role: "user",
        createdAt: 1,
        content: "auth_token=abc123 Bearer abcdef.ghijk sk-proj-ABCDEFGHIJKLMNOPQRSTUV ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456 me@example.com",
        status: "complete",
        rawInput: { secret: 1 },
      },
      {
        id: "a1",
        role: "assistant",
        createdAt: 2,
        content: "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----\npassword: hunter2",
        status: "complete",
      },
    ],
  });
  await store.save(item, { immediate: true });
  const text = readFileSync(join(directory, `${item.id}.json`), "utf8");
  for (const leaked of ["abc123", "abcdef.ghijk", "sk-proj-", "ghp_", "me@example.com", "AAAA", "hunter2", "rawInput", "tools", "permissions", "authToken", "id_rsa"]) {
    assert.equal(text.includes(leaked), false, `${leaked} must not be stored`);
  }
  const saved = JSON.parse(text);
  assert.deepEqual(Object.keys(saved).sort(), [
    "context", "createdAt", "id", "messages", "provider", "providerSessionId", "status", "title", "titleSource", "updatedAt", "version",
  ]);
  assert.deepEqual(Object.keys(saved.messages[0]).sort(), ["content", "createdAt", "id", "role", "status"]);
});

function manyMessages(count, start = 0) {
  return Array.from({ length: count }, (_, offset) => {
    const index = start + offset;
    return {
      id: `m${index}`,
      role: index % 2 ? "assistant" : "user",
      createdAt: index,
      content: `message ${index}`,
      status: "complete",
    };
  });
}

test("a later live window appends and never replaces earlier messages", async () => {
  const directory = tempDir();
  const store = new ConversationStore({ directory });
  await store.load();
  const item = record({ messages: manyMessages(80), createdAt: 1 });
  await store.save(item, { immediate: true });
  for (let total = 90; total <= 220; total += 10) {
    await store.save({
      ...item,
      updatedAt: total,
      messages: manyMessages(80, total - 80),
    }, { immediate: true });
  }
  const saved = readJson(join(directory, `${item.id}.json`));
  assert.equal(saved.messages.length, 220);
  assert.equal(saved.messages[0].id, "m0");
  assert.equal(saved.messages[0].content, "message 0");
  assert.equal(saved.messages[119].id, "m119");
  assert.equal(saved.messages.at(-1).id, "m219");
  assert.equal(store.list()[0].messageCount, 220);

  await store.close();
  const reopened = new ConversationStore({ directory });
  await reopened.load();
  const reread = await reopened.read(item.id);
  assert.equal(reread.messages.length, 220);
  assert.equal(reread.messages[0].id, "m0");
  await reopened.save({
    ...item,
    updatedAt: 300,
    messages: manyMessages(80, 140),
  }, { immediate: true });
  const after = readJson(join(directory, `${item.id}.json`));
  assert.equal(after.messages.length, 220, "another windowed save does not erase earlier messages");
  assert.equal(after.messages[0].id, "m0");
  assert.equal(after.messages.at(-1).id, "m219");
});

test("title and per-message content stay bounded without dropping messages", async () => {
  const directory = tempDir();
  const store = new ConversationStore({ directory });
  await store.load();
  const messages = manyMessages(205);
  messages[204] = { ...messages[204], content: "y".repeat(MAX_STORED_CONTENT + 50) };
  const big = record({ title: "t".repeat(300), messages, createdAt: 50_000 });
  await store.save(big, { immediate: true });
  const saved = readJson(join(directory, `${big.id}.json`));
  assert.equal(saved.messages.length, 205);
  assert.equal(saved.messages[0].id, "m0");
  assert.equal(saved.messages.at(-1).content.length, MAX_STORED_CONTENT);
  assert.ok(saved.title.length <= 80);
});

test("120 conversations survive restart, another save, rename, delete, and index recovery", async () => {
  const directory = tempDir();
  const first = new ConversationStore({ directory });
  await first.load();
  const ids = [];
  for (let index = 0; index < 120; index += 1) {
    const item = record({ createdAt: 1_000 + index, title: `Chat ${index}` });
    ids.push(item.id);
    await first.save(item, { immediate: true });
  }
  await first.close();

  const second = new ConversationStore({ directory });
  const loaded = await second.load();
  assert.equal(loaded.conversations.length, 120);
  for (const id of ids) {
    assert.equal(second.has(id), true);
    assert.equal(existsSync(join(directory, `${id}.json`)), true);
  }

  const extra = record({ createdAt: 10_000, title: "Extra" });
  await second.save(extra, { immediate: true });
  assert.equal(second.list().length, 121);
  for (const id of ids) assert.equal(second.has(id), true, "saving another conversation does not delete any of the 120");

  await second.rename(ids[50], "Renamed fifty");
  await second.remove(ids[10]);
  assert.equal(second.has(ids[10]), false);
  assert.equal(second.has(ids[50]), true);
  assert.equal(readJson(join(directory, `${ids[50]}.json`)).title, "Renamed fifty");
  assert.equal(existsSync(join(directory, `${ids[10]}.json`)), false);
  assert.equal(existsSync(join(directory, `${ids[0]}.json`)), true);
  assert.equal(second.list().length, 120);
  await second.close();

  writeFileSync(join(directory, INDEX_FILE), "{\"version\":1,\"conversations\":[{\"id\":");
  const recovered = new ConversationStore({ directory });
  const again = await recovered.load();
  assert.equal(again.status, "recovered");
  assert.equal(again.conversations.length, 120);
  assert.equal(recovered.has(ids[10]), false);
  assert.equal(existsSync(join(directory, `${ids[0]}.json`)), true);
  assert.equal(existsSync(join(directory, `${ids[10]}.json`)), false);
  assert.equal(readJson(join(directory, `${ids[50]}.json`)).title, "Renamed fifty");
});

test("a later save during a write keeps the newest status in the file and index", async () => {
  const directory = tempDir();
  let releaseFirst;
  let signalStart;
  const started = new Promise((resolve) => {
    signalStart = resolve;
  });
  const held = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let heldOnce = false;
  const fs = {
    ...fsPromises,
    async writeFile(file, text, options) {
      if (!heldOnce && String(file).includes(".tmp")) {
        heldOnce = true;
        signalStart();
        await held;
      }
      return fsPromises.writeFile(file, text, options);
    },
  };
  const store = new ConversationStore({ directory, fs });
  await store.load();
  const item = record({ status: "active", title: "Long job" });
  const first = store.save(item, { immediate: true });
  await started;
  const second = store.save({
    ...item,
    status: "interrupted",
    updatedAt: item.updatedAt + 50,
    messages: [
      ...item.messages,
      { id: "a-int", role: "assistant", createdAt: item.createdAt + 20, content: "Partial", status: "interrupted" },
    ],
  }, { immediate: true });
  releaseFirst();
  await Promise.all([first, second]);
  await store.close();
  const saved = readJson(join(directory, `${item.id}.json`));
  assert.equal(saved.status, "interrupted");
  assert.equal(saved.messages.at(-1).status, "interrupted");
  assert.equal(readJson(join(directory, INDEX_FILE)).conversations[0].status, "interrupted");
});

test("a failed write is reported, keeps the list, and is retried on the next save", async () => {
  const directory = tempDir();
  let failing = true;
  const { fs } = trackedFs({ failWrites: () => failing });
  const errors = [];
  let ok = 0;
  const store = new ConversationStore({
    directory,
    fs,
    onWriteError: (error) => errors.push(error.code),
    onWriteOk: () => {
      ok += 1;
    },
  });
  await store.load();
  const item = record();
  await store.save(item, { immediate: true });
  assert.deepEqual(errors, ["EACCES"]);
  assert.equal(store.has(item.id), true);
  assert.equal(existsSync(join(directory, `${item.id}.json`)), false);
  failing = false;
  const other = record({ title: "Other" });
  await store.save(other, { immediate: true });
  assert.equal(ok, 1);
  assert.equal(readJson(join(directory, `${item.id}.json`)).id, item.id, "the failed copy was retried");
  assert.equal(readJson(join(directory, `${other.id}.json`)).title, "Other");
});

test("rename persists, remove deletes only DeskPet's copy, and ids cannot name other files", async () => {
  const directory = tempDir();
  const store = new ConversationStore({ directory });
  await store.load();
  const one = record({ title: "One" });
  const two = record({ title: "Two" });
  await store.save(one, { immediate: true });
  await store.save(two, { immediate: true });
  const neighbour = join(directory, "..", "pet-position.json");
  writeFileSync(neighbour, "{}");
  assert.equal((await store.rename(one.id, "First")).title, "First");
  assert.equal(await store.remove(two.id), true);
  await assert.rejects(store.remove(two.id), /no longer in History/);
  await assert.rejects(store.rename(randomUUID(), "x"), /no longer in History/);
  assert.throws(() => store.fileFor("../pet-position"), /Unknown conversation/);
  assert.equal(existsSync(neighbour), true);
  await store.close();

  const reopened = new ConversationStore({ directory });
  const loaded = await reopened.load();
  assert.deepEqual(loaded.conversations.map((item) => [item.title, item.titleSource]), [["First", "user"]]);
  assert.equal(existsSync(join(directory, `${two.id}.json`)), false);
});

test("a briefly locked file is renamed after a retry", async () => {
  const directory = tempDir();
  let locked = 2;
  const fs = {
    ...fsPromises,
    async rename(from, to) {
      if (locked > 0 && to.endsWith(".json")) {
        locked -= 1;
        const error = new Error("busy");
        error.code = "EPERM";
        throw error;
      }
      return fsPromises.rename(from, to);
    },
  };
  const errors = [];
  const store = new ConversationStore({ directory, fs, retryDelay: async () => {}, onWriteError: (error) => errors.push(error) });
  await store.load();
  const item = record();
  await store.save(item, { immediate: true });
  assert.deepEqual(errors, []);
  assert.equal(readJson(join(directory, `${item.id}.json`)).id, item.id);
});


test("removed queued message stays deleted after flush, reopen and subsequent saves", async () => {
  const directory = tempDir();
  const store = new ConversationStore({ directory, delayMs: 10 });
  const before = record({ messages: [
    { id: "first", role: "user", createdAt: 1000, content: "First", status: "complete" },
    { id: "queued", role: "user", createdAt: 1001, content: "Don't send", status: "queued" },
  ] });
  // Use real UUIDs for the queue removal capability.
  before.messages[1].id = randomUUID();
  const removed = before.messages[1].id;
  await store.save(before, { immediate: true });
  await store.save({ ...before, messages: [before.messages[0]], removedMessageIds: [removed] }, { immediate: true });
  await store.save({ ...before, messages: [before.messages[0]], removedMessageIds: [removed] }, { immediate: true });
  await store.flush();
  await store.close();
  const written = JSON.parse(readFileSync(join(directory, `${before.id}.json`), "utf8"));
  assert.deepEqual(written.messages.map((m) => m.content), ["First"]);
  assert.equal("removedMessageIds" in written, false, "merge tombstones never appear in the saved JSON");
  const fresh = new ConversationStore({ directory });
  await fresh.load();
  const loaded = await fresh.read(before.id);
  assert.deepEqual(loaded.messages.map((m) => m.content), ["First"]);
  await fresh.close();
});

test("a write whose rename is briefly locked (Windows EPERM) completes, even with nothing else pending", async () => {
  // Regression: the retry wait used an unref'd timer, so a process with nothing else to do exited
  // mid-write ("Promise resolution is still pending but the event loop has already resolved"), as
  // Windows CI showed in controller-history.test.mjs.
  let locked = 1;
  const fs = {
    ...fsPromises,
    rename: (...args) => {
      if (locked > 0) {
        locked -= 1;
        return Promise.reject(Object.assign(new Error("locked by a scanner"), { code: "EPERM" }));
      }
      return fsPromises.rename(...args);
    },
  };
  const directory = join(mkdtempSync(join(tmpdir(), "deskpet-store-locked-")), "conversations");
  const store = new ConversationStore({ directory, fs, delayMs: 20 });
  await store.load();
  const saved = record();
  store.save(saved);
  await store.flush();
  assert.equal(locked, 0, "the rename was retried");
  assert.ok((await fsPromises.readdir(directory)).includes(`${saved.id}.json`));
});
