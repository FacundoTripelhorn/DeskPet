import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { classify } from "./process-identity.mjs";
import {
  PS_PATH,
  darwinQuery,
  darwinQueryArgs,
  parseDarwinQuery,
  parseLstart,
  readDarwinBootId,
  readDarwinStartKey,
} from "./process-identity-darwin.mjs";

const AGENT = fileURLToPath(new URL("./test-fixtures/stubborn-agent.mjs", import.meta.url));
const SELF = 900;
const START = Date.UTC(2026, 11, 1, 9, 5, 7);

/** A fake `spawn` whose child prints `output` and exits with `code`. */
function fakeSpawn(output, code = 0) {
  const calls = [];
  const spawnImpl = (command, args) => {
    calls.push({ command, args });
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.kill = () => true;
    setImmediate(() => {
      child.stdout.end(output);
      child.stdout.on("end", () => child.emit("close", code));
      child.stdout.resume();
    });
    return child;
  };
  return { spawnImpl, calls };
}

test("parseLstart reads ps's fixed English UTC start time, single-digit days included", () => {
  assert.equal(parseLstart("Tue Dec  1 09:05:07 2026"), START);
  assert.equal(parseLstart("Thu Dec 10 22:13:34 2026\n"), Date.UTC(2026, 11, 10, 22, 13, 34));
  assert.equal(parseLstart("Thu Foo 10 22:13:34 2026"), null);
  assert.equal(parseLstart("yesterday"), null);
});

test("the macOS query is one fixed ps argv built from integers, always including DeskPet's own PID", () => {
  const args = darwinQueryArgs([12, 34, 12], SELF);
  assert.deepEqual(args.slice(-2), ["-p", `${SELF},12,34`]);
  assert.ok(args.every((arg) => !/[;&|`$]/.test(arg)));
});

test("parseDarwinQuery keeps the wanted rows, with spaces in the command line and a whole-second start key", () => {
  const output = [
    `  ${SELF}     1 Tue Dec  1 09:05:07 2026     /Applications/DeskPet.app/Contents/MacOS/DeskPet`,
    "   12   900 Tue Dec  1 09:05:07 2026     /Users/me/My Tools/node /Users/me/index.js acp",
    "",
  ].join("\n");
  const { processes, children } = parseDarwinQuery(output, { pids: [12, 34], parentPids: [] }, SELF);
  assert.deepEqual([...processes.keys()], [12]);
  assert.deepEqual(processes.get(12), {
    pid: 12,
    ppid: SELF,
    createdAt: START,
    startKey: String(START / 1000),
    commandLine: "/Users/me/My Tools/node /Users/me/index.js acp",
  });
  assert.equal(children.size, 0);
});

test("parseDarwinQuery: output without DeskPet's own row, or a row it cannot read, decides nothing", () => {
  assert.throws(() => parseDarwinQuery("", { pids: [12], parentPids: [] }, SELF), /incomplete/);
  assert.throws(() => parseDarwinQuery(`  ${SELF} 1 sometime /bin/x`, { pids: [12], parentPids: [] }, SELF), /malformed/);
});

test("darwinQuery: ps exiting 1 for a PID that is not running still answers, from the rows it printed", async () => {
  const { spawnImpl, calls } = fakeSpawn(`  ${process.pid}     1 Tue Dec  1 09:05:07 2026     node\n`, 1);
  const snapshot = await darwinQuery({ pids: [12], parentPids: [] }, { spawnImpl });
  assert.equal(snapshot.processes.has(12), false);
  assert.equal(calls[0].command, PS_PATH);
  await assert.rejects(() => darwinQuery({ pids: [12], parentPids: [5] }, { spawnImpl }), /not supported/);
});

test("readDarwinStartKey reads one PID synchronously, and null when ps cannot say", () => {
  const ok = () => ({ status: 0, stdout: "Tue Dec  1 09:05:07 2026\n" });
  assert.equal(readDarwinStartKey(12, { spawnSyncImpl: ok }), String(START / 1000));
  assert.equal(readDarwinStartKey(12, { spawnSyncImpl: () => ({ status: 1, stdout: "" }) }), null);
  assert.equal(readDarwinStartKey(-1, { spawnSyncImpl: ok }), null);
});

test("readDarwinBootId: the boot session UUID, or null for anything else", async () => {
  const uuid = "0A1B2C3D-4E5F-6071-8293-A4B5C6D7E8F9";
  assert.equal(await readDarwinBootId({ spawnImpl: fakeSpawn(`${uuid}\n`).spawnImpl }), `darwin-${uuid.toLowerCase()}`);
  assert.equal(await readDarwinBootId({ spawnImpl: fakeSpawn("garbage\n").spawnImpl }), null);
  assert.equal(await readDarwinBootId({ spawnImpl: fakeSpawn(`${uuid}\n`, 1).spawnImpl }), null);
});

test("real ps: the macOS query identifies a process this test started, with the same start key read right after spawn", async (t) => {
  if (process.platform === "win32" || !existsSync(PS_PATH)) {
    t.skip(`no ${PS_PATH} here`);
    return;
  }
  const child = spawn(process.execPath, [AGENT, "acp"], { stdio: ["pipe", "pipe", "pipe"] });
  child.stdout.resume();
  child.stderr.resume();
  try {
    const record = { pid: child.pid, at: Date.now(), start: readDarwinStartKey(child.pid) };
    assert.ok(record.start, "the start key is read");
    const row = (await darwinQuery({ pids: [child.pid], parentPids: [] })).processes.get(child.pid);
    assert.ok(row, "the running child is listed");
    assert.equal(row.ppid, process.pid);
    assert.equal(row.startKey, record.start);
    assert.match(row.commandLine, /acp\s*$/);
    assert.equal(classify(record, row, { kind: "agent", platform: "darwin", parentPid: process.pid }), "ours");
    assert.equal(classify({ ...record, start: String(Number(record.start) - 1) }, row, { kind: "agent", platform: "darwin" }), "gone");
  } finally {
    const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
    child.kill();
    await exited;
  }
  assert.equal((await darwinQuery({ pids: [child.pid], parentPids: [] })).processes.has(child.pid), false);
});
