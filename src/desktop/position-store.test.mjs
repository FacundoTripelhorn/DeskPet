import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { promises as fsPromises } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PositionStore, parsePositionRecord } from "./position-store.mjs";

const RECORD = { version: 1, cat: { x: -1200, y: 640 }, displayId: 2779098405, relative: { x: 0.25, y: 1 } };

function manualTimers() {
  const timers = new Set();
  return {
    setTimer: (fn) => {
      const timer = { fn };
      timers.add(timer);
      return timer;
    },
    clearTimer: (timer) => timers.delete(timer),
    pending: () => timers.size,
    fire() {
      for (const timer of [...timers]) {
        timers.delete(timer);
        timer.fn();
      }
    },
  };
}

function tempFile() {
  return join(mkdtempSync(join(tmpdir(), "deskpet-position-")), "nested", "pet-position.json");
}

test("records are validated strictly", () => {
  assert.deepEqual(parsePositionRecord(RECORD), { ...RECORD, hidden: false });
  assert.deepEqual(parsePositionRecord({ ...RECORD, cat: { x: 1.6, y: 2.2 } }).cat, { x: 2, y: 2 });
  assert.deepEqual(parsePositionRecord({ ...RECORD, displayId: null }).displayId, null);
  for (const bad of [
    null,
    [],
    "x",
    { ...RECORD, version: 2 },
    { ...RECORD, cat: { x: "1", y: 2 } },
    { ...RECORD, cat: { x: Number.NaN, y: 2 } },
    { ...RECORD, cat: { x: 1, y: Number.POSITIVE_INFINITY } },
    { ...RECORD, cat: { x: 200_000, y: 0 } },
    { ...RECORD, relative: { x: 1.5, y: 0 } },
    { ...RECORD, relative: { x: -0.1, y: 0 } },
    { ...RECORD, relative: null },
    { ...RECORD, displayId: "primary" },
  ]) {
    assert.equal(parsePositionRecord(bad), null, JSON.stringify(bad));
  }
});

test("the hidden flag is optional and only an explicit true hides him", () => {
  assert.equal(parsePositionRecord({ ...RECORD, hidden: true }).hidden, true);
  assert.equal(parsePositionRecord({ ...RECORD, hidden: false }).hidden, false);
  for (const value of [undefined, null, "true", 1, {}]) {
    const record = parsePositionRecord({ ...RECORD, hidden: value });
    assert.equal(record.hidden, false, String(value));
    assert.deepEqual(record.cat, RECORD.cat, "a bad flag does not discard the position");
  }
});

test("hidden state round-trips through the file", async () => {
  const file = tempFile();
  const store = new PositionStore({ file });
  store.save({ ...RECORD, hidden: true });
  await store.flush();
  assert.equal((await new PositionStore({ file }).load()).record.hidden, true);
  store.save({ ...RECORD, hidden: false });
  await store.flush();
  assert.equal((await new PositionStore({ file }).load()).record.hidden, false);
});

test("a missing file is a normal first run", async () => {
  const logs = [];
  const store = new PositionStore({ file: tempFile(), log: (line) => logs.push(line) });
  assert.deepEqual(await store.load(), { status: "missing", record: null });
  assert.deepEqual(logs, []);
});

test("corrupt, invalid, oversized, or unreadable files fall back without throwing", async () => {
  const file = tempFile();
  await fsPromises.mkdir(join(file, ".."), { recursive: true });
  const logs = [];
  const store = new PositionStore({ file, log: (line) => logs.push(line) });

  writeFileSync(file, "{ not json");
  assert.deepEqual(await store.load(), { status: "corrupt", record: null });

  writeFileSync(file, JSON.stringify({ ...RECORD, cat: { x: "left", y: 0 } }));
  assert.deepEqual(await store.load(), { status: "invalid", record: null });

  writeFileSync(file, " ".repeat(5000));
  assert.deepEqual(await store.load(), { status: "invalid", record: null });

  const denied = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
  const locked = new PositionStore({
    file,
    fs: { stat: async () => ({ size: 10 }), readFile: async () => { throw denied; } },
    log: (line) => logs.push(line),
  });
  assert.deepEqual(await locked.load(), { status: "unreadable", record: null });
  assert.equal(logs.length, 4);
  assert.ok(logs.every((line) => !line.includes(file)), "logs do not echo the user's profile path");
});

test("a drag writes once after it settles, through a temp file", async () => {
  const file = tempFile();
  const timers = manualTimers();
  const store = new PositionStore({ file, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  for (let index = 0; index < 50; index++) {
    store.save({ ...RECORD, cat: { x: index, y: index } });
  }
  assert.equal(timers.pending(), 1);
  assert.equal(existsSync(file), false, "nothing is written while the pointer is moving");
  timers.fire();
  await store.flush();
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(saved.cat, { x: 49, y: 49 });
  assert.equal(existsSync(`${file}.tmp`), false);

  const reloaded = await new PositionStore({ file }).load();
  assert.equal(reloaded.status, "ok");
  assert.deepEqual(reloaded.record.cat, { x: 49, y: 49 });
});

test("unchanged records and invalid saves are not written", async () => {
  const writes = [];
  const fs = {
    mkdir: async () => {},
    writeFile: async (path, text) => writes.push([path, text]),
    rename: async () => {},
  };
  const timers = manualTimers();
  const store = new PositionStore({ file: "/virtual/pet-position.json", fs, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  store.save(RECORD);
  await store.flush();
  store.save(RECORD);
  await store.flush();
  store.save({ ...RECORD, cat: { x: Number.NaN, y: 0 } });
  await store.flush();
  assert.equal(writes.length, 1);
});

test("a failed write is logged and does not throw; saves after close are ignored", async () => {
  const logs = [];
  const fs = {
    mkdir: async () => {},
    writeFile: async () => {
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    },
    rename: async () => {},
  };
  const timers = manualTimers();
  const store = new PositionStore({ file: "/virtual/pet-position.json", fs, setTimer: timers.setTimer, clearTimer: timers.clearTimer, log: (line) => logs.push(line) });
  store.save(RECORD);
  await store.close();
  assert.match(logs[0], /could not be saved \(ENOSPC\)/);
  store.save({ ...RECORD, cat: { x: 1, y: 1 } });
  assert.equal(timers.pending(), 0);
});
