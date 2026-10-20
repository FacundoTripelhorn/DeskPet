import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { FIRST_RUN_FILE, FirstRunStore, parseFirstRunRecord } from "./first-run-store.mjs";

function userData() {
  return mkdtempSync(join(tmpdir(), "deskpet-first-run-"));
}

test("a missing file means the optional help is still offered", async () => {
  const store = new FirstRunStore({ file: join(userData(), FIRST_RUN_FILE) });
  assert.deepEqual(await store.load(), { status: "missing", record: null });
});

test("the dismissed preference survives a restart", async () => {
  const dir = userData();
  const file = join(dir, FIRST_RUN_FILE);
  assert.equal(await new FirstRunStore({ file }).save({ version: 1, helpDismissed: true }), true);
  const restarted = await new FirstRunStore({ file }).load();
  assert.equal(restarted.status, "ok");
  assert.equal(restarted.record.helpDismissed, true);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { version: 1, helpDismissed: true });
  assert.deepEqual(readdirSync(dir), [FIRST_RUN_FILE], "no temporary file is left behind");
});

test("the store creates a missing userData folder", async () => {
  const file = join(userData(), "nested", "deeper", FIRST_RUN_FILE);
  const store = new FirstRunStore({ file });
  assert.equal(await store.save({ version: 1, helpDismissed: true }), true);
  assert.equal((await store.load()).record.helpDismissed, true);
});

test("a hand-edited file cannot add settings", () => {
  assert.deepEqual(parseFirstRunRecord({ version: 1, helpDismissed: true, openUrl: "https://example.com", token: "x" }), {
    version: 1,
    helpDismissed: true,
  });
  assert.deepEqual(parseFirstRunRecord({ version: 1, helpDismissed: "yes" }), { version: 1, helpDismissed: false });
  for (const bad of [null, undefined, 7, "x", [], { helpDismissed: true }, { version: 2, helpDismissed: true }]) {
    assert.equal(parseFirstRunRecord(bad), null);
  }
});

test("corrupt, wrong-shape and oversize files fall back to showing the help", async () => {
  const dir = userData();
  const file = join(dir, FIRST_RUN_FILE);
  const logs = [];
  const store = new FirstRunStore({ file, log: (line) => logs.push(line) });
  writeFileSync(file, "{ not json");
  assert.deepEqual(await store.load(), { status: "corrupt", record: null });
  writeFileSync(file, JSON.stringify({ version: 9, helpDismissed: true }));
  assert.deepEqual(await store.load(), { status: "invalid", record: null });
  writeFileSync(file, JSON.stringify({ version: 1, helpDismissed: true, pad: "x".repeat(5000) }));
  assert.deepEqual(await store.load(), { status: "invalid", record: null });
  assert.equal(logs.length, 3);
  assert.ok(logs.every((line) => !line.includes(dir)), "logs never name the user folder");
});

test("an unreadable file reports a code only and never throws", async () => {
  const file = join(userData(), "C:\\Users\\private-name", FIRST_RUN_FILE);
  const logs = [];
  const fs = {
    stat: async () => ({ size: 20 }),
    readFile: async () => {
      const error = new Error(`EACCES: permission denied, open '${file}'`);
      error.code = "EACCES";
      throw error;
    },
  };
  const loaded = await new FirstRunStore({ file, fs, log: (line) => logs.push(line) }).load();
  assert.deepEqual(loaded, { status: "unreadable", record: null });
  assert.equal(logs.length, 1);
  assert.match(logs[0], /EACCES/);
  assert.ok(!logs[0].includes("private-name"));
});

test("a folder where the file should be is treated as no saved preference", async () => {
  const file = join(userData(), FIRST_RUN_FILE);
  mkdirSync(file);
  const loaded = await new FirstRunStore({ file }).load();
  assert.equal(loaded.record, null);
});

test("a failed write resolves false, logs a code only, and does not throw", async () => {
  const dir = userData();
  const file = join(dir, "C:\\Users\\private-name", FIRST_RUN_FILE);
  const logs = [];
  const fs = {
    mkdir: async () => {},
    writeFile: async () => {
      const error = new Error(`EACCES: permission denied, open '${file}'`);
      error.code = "EACCES";
      throw error;
    },
    rename: async () => {},
  };
  const store = new FirstRunStore({ file, fs, log: (line) => logs.push(line) });
  assert.equal(await store.save({ version: 1, helpDismissed: true }), false);
  assert.deepEqual(logs, ["First-run state could not be saved (EACCES)."]);
});

test("an invalid record is never written", async () => {
  const dir = userData();
  const file = join(dir, FIRST_RUN_FILE);
  const store = new FirstRunStore({ file });
  assert.equal(await store.save({ helpDismissed: true }), false);
  assert.deepEqual(readdirSync(dir), []);
});

test("overlapping saves finish in order", async () => {
  const file = join(userData(), FIRST_RUN_FILE);
  const store = new FirstRunStore({ file });
  const results = await Promise.all([
    store.save({ version: 1, helpDismissed: false }),
    store.save({ version: 1, helpDismissed: true }),
  ]);
  assert.deepEqual(results, [true, true]);
  assert.equal((await store.load()).record.helpDismissed, true);
});
