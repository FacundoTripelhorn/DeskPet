import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CursorAdapter } from "../providers/cursor/adapter.mjs";
import { pidExists, readStartKey } from "../providers/cursor/process-identity.mjs";
import { timedProcesses } from "../providers/cursor/test-fixtures/timed-processes.mjs";
import {
  PROCESS_LEDGER_FILE,
  ProcessOwnership,
  RECOVERY_PENDING,
  RECOVERY_UNCONFIRMED,
  endUnrecordedAgents,
  readLedger,
  sweepEntries,
  writeLedger,
} from "./process-ownership.mjs";

const GUARD = fileURLToPath(new URL("../providers/cursor/agent-guard.mjs", import.meta.url));
const AGENT = fileURLToPath(new URL("../providers/cursor/test-fixtures/stubborn-agent.mjs", import.meta.url));
const T = 1_800_000_000_000;
const TOKEN = "0123456789abcdef0123456789abcdef";
const LIMIT = { timeout: 30_000 };

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "deskpet-ownership-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function until(predicate, label, ms = 10_000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > ms) throw new Error(`timed out waiting for ${label}`);
    await sleep(10);
  }
}

/** A fake process table. Only `kill` changes it; every call is recorded. */
function processTable(rows, { survivors = [], failQuery = false } = {}) {
  const procs = new Map(rows.map((row) => [row.pid, row]));
  let clock = 0;
  const table = {
    procs,
    kills: [],
    queries: [],
    exists: (pid) => procs.has(pid),
    query: async ({ pids = [], parentPids = [] }) => {
      table.queries.push({ pids, parentPids });
      if (failQuery) throw new Error("query failed");
      // The real per-query limit (process-identity.mjs MAX_QUERY_PIDS).
      if (new Set(pids).size + new Set(parentPids).size > 64) throw new Error("Too many processes to query at once.");
      return {
        processes: new Map(pids.filter((pid) => procs.has(pid)).map((pid) => [pid, procs.get(pid)])),
        children: new Map(parentPids.map((parent) => [parent, [...procs.values()].filter((row) => row.ppid === parent)])),
      };
    },
    kill: (pid) => {
      table.kills.push(pid);
      if (!survivors.includes(pid)) procs.delete(pid);
    },
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
    /** Wall clock comparable with the rows' creation times: well after every fixture row. */
    clock: () => T + 600_000,
    confirmMs: 300,
    platform: "win32",
  };
  return table;
}

const OWNER = { pid: 100, at: T, start: null };
const GUARD_RECORD = { pid: 200, at: T + 10, start: null, token: TOKEN };
const AGENT_RECORD = { pid: 300, at: T + 20, start: null };
const GUARD_ROW = { pid: 200, ppid: 100, createdAt: T + 5, startKey: null, commandLine: `electron.exe agent-guard.cjs --deskpet-guard=${TOKEN} --parent=100` };
const AGENT_ROW = { pid: 300, ppid: 200, createdAt: T + 15, startKey: null, commandLine: '"C:\\cursor\\node.exe" "C:\\cursor\\index.js" acp' };

function entry(fields = {}) {
  return { id: "e1", run: "earlier-run", owner: OWNER, guard: GUARD_RECORD, agent: AGENT_RECORD, ...fields };
}

test("sweep: a surviving guard and agent with the recorded identity are ended, agent first", async () => {
  const table = processTable([GUARD_ROW, AGENT_ROW]);
  const results = await sweepEntries([entry()], table);
  assert.equal(results.get("e1"), "gone");
  assert.deepEqual(table.kills, [300, 200]);
});

test("sweep (PID reuse): processes now holding the recorded PIDs are someone else's and are left alone", async () => {
  const table = processTable([
    { ...GUARD_ROW, commandLine: "C:\\Windows\\System32\\svchost.exe -k netsvcs" },
    { ...AGENT_ROW, createdAt: T + 3_600_000, commandLine: "C:\\Program Files\\Cursor\\Cursor.exe" },
  ]);
  const results = await sweepEntries([entry()], table);
  assert.equal(results.get("e1"), "gone", "the recorded processes no longer exist");
  assert.deepEqual(table.kills, []);
  assert.equal(table.procs.size, 2);
});

test("sweep: an unverifiable identity terminates nothing (not even the guard) and keeps the record", async () => {
  const table = processTable([GUARD_ROW, { ...AGENT_ROW, commandLine: null }]);
  const results = await sweepEntries([entry()], table);
  assert.equal(results.get("e1"), "unresolved");
  assert.deepEqual(table.kills, []);
});

test("sweep: a failed query terminates nothing and keeps the record", async () => {
  const table = processTable([GUARD_ROW, AGENT_ROW], { failQuery: true });
  const results = await sweepEntries([entry()], table);
  assert.equal(results.get("e1"), "unresolved");
  assert.deepEqual(table.kills, []);
});

test("sweep: a process that survives termination keeps its record (never reported gone)", async () => {
  const table = processTable([GUARD_ROW, AGENT_ROW], { survivors: [300] });
  const results = await sweepEntries([entry()], table);
  assert.equal(results.get("e1"), "unresolved");
  assert.deepEqual(table.kills, [300], "the guard is not ended while its agent may live");
});

test("sweep: entries whose DeskPet is still running are never touched", async () => {
  const table = processTable([{ pid: 100, ppid: 1, createdAt: T - 60_000, startKey: null, commandLine: "electron.exe ." }, GUARD_ROW, AGENT_ROW]);
  const results = await sweepEntries([entry()], table);
  assert.equal(results.get("e1"), "unresolved");
  assert.deepEqual(table.kills, []);
});

test("sweep: when every recorded PID is gone (the guard did its job), no system query runs", async () => {
  const table = processTable([]);
  const results = await sweepEntries([entry()], table);
  assert.equal(results.get("e1"), "gone");
  assert.equal(table.queries.length, 0);
});

test("sweep (Finding A): with the guard gone, a child of its PID is never terminated on time alone", async () => {
  // This used to end 300 because it was created right after the guard's record. With the guard gone,
  // its PID may have been reused, and a reused PID's `acp` child looks exactly the same. 301 was
  // created before the guard: someone else's for certain, and ignored.
  const table = processTable([AGENT_ROW, { ...AGENT_ROW, pid: 301, createdAt: T - 3_600_000 }]);
  const results = await sweepEntries([entry({ agent: null })], table);
  assert.equal(results.get("e1"), "unresolved", "a record from before the handshake keeps Continue refused");
  assert.deepEqual(table.kills, []);
  assert.deepEqual(table.queries[0].parentPids, [200]);
});

test("sweep (Codex P1): an unrecorded agent whose identity cannot be read keeps the record and terminates nothing", async () => {
  const table = processTable([{ ...AGENT_ROW, commandLine: null }]);
  const results = await sweepEntries([entry({ agent: null })], table);
  assert.equal(results.get("e1"), "unresolved");
  assert.deepEqual(table.kills, []);
});

test("sweep (Codex P1): an agent started late by a slow guard is not proven, so it is kept, not reported gone", async () => {
  const table = processTable([{ ...AGENT_ROW, createdAt: GUARD_RECORD.at + 30_000 }]);
  const results = await sweepEntries([entry({ agent: null })], table);
  assert.equal(results.get("e1"), "unresolved");
  assert.deepEqual(table.kills, []);
});

test("sweep: while the verified guard still runs, its late `acp` child is its agent; agent first, then guard", async () => {
  const table = processTable([GUARD_ROW, { ...AGENT_ROW, createdAt: GUARD_RECORD.at + 30_000 }]);
  const results = await sweepEntries([entry({ agent: null })], table);
  assert.equal(results.get("e1"), "gone");
  assert.deepEqual(table.kills, [300, 200]);
});

/** A still-starting guard that spawns its agent at the moment it is terminated (Codex P2). */
function startingGuardTable(lateAgent = {}) {
  const table = processTable([GUARD_ROW]);
  table.clock = () => GUARD_RECORD.at + 60_000;
  const kill = table.kill;
  table.kill = (pid) => {
    if (pid === GUARD_RECORD.pid) table.procs.set(301, { ...AGENT_ROW, pid: 301, createdAt: GUARD_RECORD.at + 50_000, ...lateAgent });
    kill(pid);
  };
  return table;
}

test("sweep (Codex P2): a guard that starts its agent while being stopped: the agent is found afterwards and ended", async () => {
  const table = startingGuardTable();
  const results = await sweepEntries([entry({ agent: null })], table);
  assert.equal(results.get("e1"), "gone");
  assert.deepEqual(table.kills, [200, 301], "the guard is stopped, then its late agent");
  assert.equal(table.procs.size, 0);
});

test("sweep (Codex P2): if that late agent cannot be proven, the record stays and nothing more is terminated", async () => {
  const table = startingGuardTable({ commandLine: null });
  const results = await sweepEntries([entry({ agent: null })], table);
  assert.equal(results.get("e1"), "unresolved");
  assert.deepEqual(table.kills, [200]);
  assert.ok(table.procs.has(301));
});

test("sweep (Codex P1, round 3): a reused guard PID's later `acp` child is never treated as ours", async () => {
  // The recorded guard is gone; an unrelated process now holds its PID and starts an `acp` child
  // while recovery runs.
  const replacement = { pid: 200, ppid: 1, createdAt: GUARD_RECORD.at + 100_000, startKey: null, commandLine: "C:\\Other\\tool.exe" };
  const table = processTable([replacement]);
  const query = table.query;
  table.query = async (request) => {
    if (table.queries.length >= 1) table.procs.set(401, { ...AGENT_ROW, pid: 401, ppid: 200, createdAt: GUARD_RECORD.at + 200_000 });
    return query(request);
  };
  const results = await sweepEntries([entry({ agent: null })], table);
  assert.deepEqual(table.kills, [], "neither the replacement nor its child is touched");
  assert.ok(table.procs.has(401));
  assert.equal(results.get("e1"), "unresolved", "an `acp` child it cannot prove keeps the record");
});

test("endUnrecordedAgents (Codex P1, round 3): a guard replaced right after it stopped: later children are not ours", async () => {
  // Ours is verified and stopped; by the second listing its PID belongs to a new process, whose
  // `acp` child is newer than that process and so is not ours: unprovable, kept, never killed.
  const table = processTable([GUARD_ROW]);
  const kill = table.kill;
  table.kill = (pid) => {
    kill(pid);
    if (pid === GUARD_RECORD.pid) {
      table.procs.set(200, { pid: 200, ppid: 1, createdAt: GUARD_RECORD.at + 100_000, startKey: null, commandLine: "C:\\Other\\tool.exe" });
      table.procs.set(402, { ...AGENT_ROW, pid: 402, ppid: 200, createdAt: GUARD_RECORD.at + 150_000 });
    }
  };
  const outcome = await endUnrecordedAgents(GUARD_RECORD, table);
  assert.equal(outcome, "unconfirmed");
  assert.deepEqual(table.kills, [200], "only our verified guard was terminated");
  assert.ok(table.procs.has(402));
});

test("terminateAgent (Codex P2): the live-guard fallback also re-checks after stopping the guard", async (t) => {
  const table = startingGuardTable();
  const { ownership } = ownershipWith(t, table);
  assert.equal(await ownership.terminateAgent({ guard: GUARD_RECORD, agent: null }, null), "gone");
  assert.deepEqual(table.kills, [200, 301]);
});

test("sweep (POSIX): an unrecorded agent cannot be found once re-parented, so the record stays", async () => {
  const table = processTable([], {});
  table.platform = "linux";
  const results = await sweepEntries([entry({ agent: null })], table);
  assert.equal(results.get("e1"), "unresolved");
});

test("sweep (Codex P2): many unresolved entries are queried in bounded batches, never one oversized query", async () => {
  // 40 guard-only entries sharing one owner: 41 PIDs plus 40 parent PIDs, over the 64-name limit.
  // Every recorded process has exited, so all of them must resolve.
  const entries = Array.from({ length: 40 }, (_, index) => entry({
    id: `e${index}`,
    guard: { ...GUARD_RECORD, pid: 1_000 + index },
    agent: null,
  }));
  const table = processTable([]);
  const results = await sweepEntries(entries, table);
  assert.equal([...results.values()].filter((result) => result === "gone").length, 40);
  assert.ok(table.queries.every((query) => new Set(query.pids).size + new Set(query.parentPids).size <= 64));
  assert.ok(table.queries.length > 1, "the snapshot was split");
});

test("writeLedger is atomic and private, and writes only the allowed fields", (t) => {
  const dir = tempDir(t);
  const file = join(dir, "nested", PROCESS_LEDGER_FILE);
  writeLedger(file, [{ ...entry(), cwd: "C:\\Users\\someone\\project", prompt: "secret", sessionId: "abc" }]);
  const text = readFileSync(file, "utf8");
  assert.equal(text.includes("someone"), false);
  assert.equal(text.includes("secret"), false);
  assert.equal(text.includes("sessionId"), false);
  assert.deepEqual(readdirSync(join(dir, "nested")), [PROCESS_LEDGER_FILE], "no temporary file left behind");
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readLedger(file).entries, [{ ...entry(), gated: false }]);
});

test("writeLedger retries a briefly locked file (Windows scanners) and gives up on other errors", () => {
  let renames = 0;
  const fs = {
    mkdirSync: () => {},
    openSync: () => 1,
    writeSync: () => {},
    fsyncSync: () => {},
    closeSync: () => {},
    rmSync: () => {},
    renameSync: () => {
      renames += 1;
      if (renames < 3) throw Object.assign(new Error("busy"), { code: "EPERM" });
    },
  };
  writeLedger("/virtual/ledger.json", [], fs);
  assert.equal(renames, 3);
  let attempts = 0;
  assert.throws(() => writeLedger("/virtual/ledger.json", [], {
    ...fs,
    renameSync: () => {
      attempts += 1;
      throw Object.assign(new Error("nope"), { code: "ENOSPC" });
    },
  }), /nope/);
  assert.equal(attempts, 1);
});

test("readLedger: missing, corrupt and invalid ledgers are told apart", (t) => {
  const dir = tempDir(t);
  const file = join(dir, PROCESS_LEDGER_FILE);
  assert.deepEqual(readLedger(file), { entries: [], missing: true });
  writeFileSync(file, "{not json");
  assert.deepEqual(readLedger(file), { corrupt: true });
  writeFileSync(file, JSON.stringify({ version: 1, entries: [{ ...entry(), guard: { ...GUARD_RECORD, token: "short" } }] }));
  assert.deepEqual(readLedger(file), { corrupt: true });
  writeFileSync(file, JSON.stringify({ version: 2, entries: [] }));
  assert.deepEqual(readLedger(file), { corrupt: true });
});

function ownershipWith(t, table, options = {}) {
  const dir = tempDir(t);
  const file = join(dir, PROCESS_LEDGER_FILE);
  return { file, ownership: new ProcessOwnership({ file, processes: table, platform: "win32", ...options }) };
}

test("recover(): earlier runs' survivors are ended, the ledger rewritten, and Continue unblocked", async (t) => {
  const table = processTable([GUARD_ROW, AGENT_ROW]);
  const { file, ownership } = ownershipWith(t, table);
  writeLedger(file, [entry()]);
  assert.equal(ownership.blockedReason(), RECOVERY_PENDING);
  const [first, second] = await Promise.all([ownership.recover(), ownership.recover()]);
  assert.deepEqual(first, { unresolved: 0, unreadable: false });
  assert.equal(first, second, "concurrent callers share one sweep");
  // One batch query, then each PID is verified again immediately before it is terminated.
  assert.deepEqual(table.queries.map((query) => query.pids), [[100, 200, 300], [300], [200]]);
  assert.deepEqual(table.kills, [300, 200], "each survivor terminated once");
  assert.deepEqual(readLedger(file).entries, []);
  assert.equal(ownership.blockedReason(), null);
});

test("recover(): an unverifiable survivor keeps its record and blocks Continue; a later retry can clear it", async (t) => {
  const table = processTable([GUARD_ROW, { ...AGENT_ROW, commandLine: null }]);
  const { file, ownership } = ownershipWith(t, table);
  writeLedger(file, [entry()]);
  assert.deepEqual(await ownership.recover(), { unresolved: 1, unreadable: false });
  assert.equal(ownership.blockedReason(), RECOVERY_UNCONFIRMED);
  assert.equal(readLedger(file).entries.length, 1, "the record is kept on disk too");
  assert.deepEqual(table.kills, []);
  // The process exits on its own; the retry confirms it (cheap check, no query needed).
  table.procs.clear();
  await ownership.retry();
  assert.equal(ownership.blockedReason(), null);
  assert.deepEqual(readLedger(file).entries, []);
});

test("recover(): a corrupt ledger is moved aside and Continue stays refused for this run", async (t) => {
  const table = processTable([]);
  const { file, ownership } = ownershipWith(t, table);
  writeFileSync(file, "{broken");
  assert.deepEqual(await ownership.recover(), { unresolved: 0, unreadable: true });
  assert.ok(readdirSync(dirname(file)).some((name) => name.startsWith(`${PROCESS_LEDGER_FILE}.corrupt-`)), "the evidence is kept");
  await ownership.retry();
  assert.equal(ownership.blockedReason(), RECOVERY_UNCONFIRMED);
});

test("recover() (Codex P1): an unreadable ledger is never overwritten, so earlier records are not lost", async (t) => {
  const table = processTable([GUARD_ROW, AGENT_ROW]);
  const child = fakeChild();
  const { file, ownership } = ownershipWith(t, table, { spec: SPEC, spawnImpl: () => child });
  writeLedger(file, [entry()]);
  const original = readFileSync(file, "utf8");
  // The first read fails (a scanner holding the file, say); later reads work.
  let failures = 1;
  const real = ownership.loadPrevious.bind(ownership);
  ownership.loadPrevious = () => {
    if (failures > 0) {
      failures -= 1;
      ownership.unreadable = true;
      return false;
    }
    return real();
  };
  await ownership.recover();
  assert.equal(ownership.blockedReason(), RECOVERY_UNCONFIRMED);
  // A new session's record is written only after the earlier records were read and merged.
  ownership.spawn(process.cwd());
  const written = readLedger(file).entries.map((row) => row.id);
  assert.ok(written.includes("e1"), "the earlier run's record survives");
  assert.equal(written.length, 2);
  assert.notEqual(readFileSync(file, "utf8"), original);
  // Continue stays refused until that earlier record is swept.
  assert.equal(ownership.blockedReason(), RECOVERY_UNCONFIRMED);
  await ownership.retry();
  assert.deepEqual(table.kills, [300, 200]);
  assert.equal(ownership.blockedReason(), null);
  child.emit("exit", 0, null);
});

test("an unreadable ledger that stays unreadable refuses new records, so the start fails instead", async (t) => {
  const table = processTable([]);
  const child = fakeChild();
  const { file, ownership } = ownershipWith(t, table, { spec: SPEC, spawnImpl: () => child });
  mkdirSync(file);
  await ownership.recover();
  const spawned = ownership.spawn(process.cwd());
  const errors = [];
  spawned.on("error", (error) => errors.push(error));
  await until(() => child.kills.length > 0, "stopped");
  assert.match(errors[0].message, /could not record/);
  assert.ok(statSync(file).isDirectory(), "nothing replaced what could not be read");
});

test("an invalid ledger that cannot be moved aside is never overwritten this run", async (t) => {
  const table = processTable([]);
  const child = fakeChild();
  const { file, ownership } = ownershipWith(t, table, { spec: SPEC, spawnImpl: () => child });
  writeFileSync(file, "{broken");
  ownership.corruptKept = false;
  const realRename = ownership.loadPrevious.bind(ownership);
  ownership.loadPrevious = () => {
    // Simulate the move-aside failing: the corrupt file stays where it is.
    const result = realRename();
    const moved = readdirSync(dirname(file)).find((name) => name.startsWith(`${PROCESS_LEDGER_FILE}.corrupt-`));
    if (moved) {
      writeFileSync(file, readFileSync(join(dirname(file), moved)));
      rmSync(join(dirname(file), moved));
      ownership.corruptKept = true;
    }
    return result;
  };
  await ownership.recover();
  const spawned = ownership.spawn(process.cwd());
  spawned.on("error", () => {});
  await until(() => child.kills.length > 0, "stopped");
  assert.equal(readFileSync(file, "utf8"), "{broken");
});

test("recover(): an unreadable ledger blocks Continue until a retry can read it", async (t) => {
  const table = processTable([]);
  const { file, ownership } = ownershipWith(t, table);
  mkdirSync(file);
  await ownership.recover();
  assert.equal(ownership.blockedReason(), RECOVERY_UNCONFIRMED);
  rmSync(file, { recursive: true });
  await ownership.retry();
  assert.equal(ownership.blockedReason(), null);
});

function fakeChild(pid = 4242) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kills = [];
  child.kill = (signal) => {
    child.kills.push(signal ?? "SIGTERM");
    queueMicrotask(() => child.emit("exit", null, signal ?? "SIGTERM"));
    return true;
  };
  return child;
}

const SPEC = () => ({ command: "agent", args: ["acp"], env: {}, launch: { note: "test" } });

test("spawn(): nothing starts before the startup sweep, and this run's records are never swept", async (t) => {
  const table = processTable([]);
  const child = fakeChild();
  const { file, ownership } = ownershipWith(t, table, { spec: SPEC, spawnImpl: () => child });
  assert.throws(() => ownership.spawn(process.cwd()), new RegExp(RECOVERY_PENDING.slice(0, 30)));
  await ownership.recover();
  ownership.spawn(process.cwd());
  assert.equal(readLedger(file).entries.length, 1, "recorded before it is used");
  table.procs.set(4242, { pid: 4242, ppid: process.pid, createdAt: Date.now(), startKey: null, commandLine: "agent acp" });
  ownership.previous.clear();
  await ownership.retry();
  assert.deepEqual(table.kills, [], "the running DeskPet's own process is untouched");
  child.emit("exit", 0, null);
  assert.deepEqual(readLedger(file).entries, [], "a confirmed exit removes the record");
});

test("spawn(): if the process cannot be recorded, it is stopped and the start fails", async (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, "not-a-directory"), "");
  const child = fakeChild();
  const ownership = new ProcessOwnership({
    file: join(dir, "not-a-directory", PROCESS_LEDGER_FILE),
    spec: SPEC,
    spawnImpl: () => child,
    processes: processTable([]),
  });
  await ownership.recover();
  const spawned = ownership.spawn(dir);
  const errors = [];
  spawned.on("error", (error) => errors.push(error));
  await until(() => child.kills.length > 0, "stopped");
  assert.equal(errors[0].transportError, true);
  assert.match(errors[0].message, /could not record/);
});

test("terminateAgent (Codex P1): a guard that died before reporting, with an unprovable child, is never confirmed gone", async (t) => {
  const table = processTable([{ ...AGENT_ROW, commandLine: null }]);
  const { ownership } = ownershipWith(t, table);
  const outcome = await ownership.terminateAgent({ guard: GUARD_RECORD, agent: null }, null);
  assert.equal(outcome, "unconfirmed");
  assert.deepEqual(table.kills, []);
  table.procs.clear();
  assert.equal(await ownership.terminateAgent({ guard: GUARD_RECORD, agent: null }, null), "gone", "no child at all is gone");
});

// ---- Real processes (Linux in the cloud, Windows on the Windows runner) ----

function realPlatform(t) {
  if (process.platform === "linux" || process.platform === "win32") return true;
  t.skip(`no identity provider on ${process.platform}`);
  return false;
}

async function deadPid() {
  const short = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  const pid = short.pid;
  await new Promise((resolveExit) => short.once("exit", resolveExit));
  await until(() => !pidExists(pid), "short process gone");
  return pid;
}

function startStubborn(t, extraArgs = []) {
  const child = spawn(process.execPath, [AGENT, ...extraArgs, "acp"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, STUBBORN_IGNORE_TERM: "1" },
    windowsHide: true,
  });
  child.stdout.resume();
  child.stderr.resume();
  child.stdin.end();
  t.after(() => {
    if (child.exitCode == null && child.signalCode == null) child.kill("SIGKILL");
  });
  return child;
}

test("real sweep: a surviving agent recorded by an earlier run is ended; a reused PID and this test runner are untouched", LIMIT, async (t) => {
  if (!realPlatform(t)) return;
  const dir = tempDir(t);
  const file = join(dir, PROCESS_LEDGER_FILE);
  const survivor = startStubborn(t);
  const bystander = startStubborn(t, ["--bystander"]);
  await until(() => pidExists(survivor.pid) && pidExists(bystander.pid), "children running");
  const now = Date.now();
  const owner = { pid: await deadPid(), at: now - 1_000, start: null };
  // The "guard" PID is this test runner: alive, but without the token, so it is not ours.
  const guard = { pid: process.pid, at: now - 500, start: null, token: TOKEN };
  writeLedger(file, [
    { id: "survivor", run: "earlier", owner, guard, agent: { pid: survivor.pid, at: now, start: readStartKey(survivor.pid) } },
    // A PID that an unrelated process holds now: recorded long before that process existed.
    { id: "reused", run: "earlier", owner, guard, agent: { pid: bystander.pid, at: now - 3_600_000, start: process.platform === "linux" ? "1" : null } },
  ]);
  const cacheDir = join(process.env.LOCALAPPDATA ?? "", "Microsoft", "Windows", "PowerShell");
  t.diagnostic(`DIAG before sweep: ${existsSync(cacheDir) ? readdirSync(cacheDir).map((name) => `${name} ${statSync(join(cacheDir, name)).mtime.toISOString()}`).join(", ") : "no Windows PowerShell cache folder"}`);
  const timing = timedProcesses();
  const ownership = new ProcessOwnership({ file, processes: timing.ops });
  const started = Date.now();
  const status = await ownership.recover();
  t.diagnostic(`DIAG sweep recover ${Date.now() - started} ms, test ${Date.now() - now} ms since children ran; ${timing.summary()}`);
  assert.deepEqual(status, { unresolved: 0, unreadable: false }, timing.summary());
  await until(() => !pidExists(survivor.pid), "survivor exit");
  assert.equal(pidExists(survivor.pid), false, "the survivor was ended");
  assert.equal(pidExists(bystander.pid), true, "the unrelated process holding a recorded PID is untouched");
  assert.equal(pidExists(process.pid), true);
  assert.deepEqual(readLedger(file).entries, []);
});

function guardedOwnership(t, options = {}) {
  const dir = tempDir(t);
  const file = join(dir, PROCESS_LEDGER_FILE);
  const ownership = new ProcessOwnership({
    file,
    guard: { runtime: process.execPath, script: GUARD },
    spec: () => ({ command: process.execPath, args: [AGENT, "acp"], env: { ...process.env, STUBBORN_IGNORE_TERM: "1" }, launch: { note: "test" } }),
    graceMs: 100,
    ...options,
  });
  return { dir, file, ownership };
}

function guardedAdapter(ownership, dir) {
  let child = null;
  const adapter = new CursorAdapter({
    cwd: dir,
    timeoutMs: 10_000,
    stopTimings: { graceMs: 200, killMs: 1_000, forceMs: 1_000 },
    spawnImpl: (cwd) => {
      child = ownership.spawn(cwd);
      return child;
    },
  });
  return { adapter, child: () => child };
}

test("real end to end: normal startup, a turn, and shutdown through the guard leave nothing running and no record", LIMIT, async (t) => {
  const { dir, file, ownership } = guardedOwnership(t);
  await ownership.recover();
  const { adapter, child } = guardedAdapter(ownership, dir);
  const events = [];
  adapter.subscribe((event) => events.push(event.type));
  const { sessionId } = await adapter.createSession({ cwd: dir });
  assert.equal(sessionId, "stubborn-session");
  const guarded = child();
  await until(() => guarded.agent, "agent pid");
  const { pid: agentPid } = guarded.agent;
  assert.equal(readLedger(file).entries.length, 1);
  assert.deepEqual(await adapter.send({ sessionId, text: "hello" }), { stopReason: "end_turn" });
  assert.ok(events.includes("assistant_delta"));
  await adapter.dispose();
  assert.equal(guarded.exitCode !== null || guarded.signalCode !== null || guarded.settled, true, "exit confirmed");
  assert.equal(pidExists(agentPid), false);
  await until(() => !pidExists(guarded.pid), "guard exit");
  assert.deepEqual(readLedger(file).entries, []);
});

test("real guard failure during a working turn: the turn fails, the agent is ended by DeskPet, the record cleared", LIMIT, async (t) => {
  if (!realPlatform(t)) return;
  const { dir, file, ownership } = guardedOwnership(t);
  await ownership.recover();
  const { adapter, child } = guardedAdapter(ownership, dir);
  const events = [];
  adapter.subscribe((event) => events.push(event.type));
  const { sessionId } = await adapter.createSession({ cwd: dir });
  const guarded = child();
  await until(() => guarded.agent, "agent pid");
  const { pid: agentPid } = guarded.agent;
  const turn = adapter.send({ sessionId, text: "hang" }).catch((error) => error);
  await until(() => events.includes("assistant_delta"), "turn working");
  // Someone ends the guard process alone (End Task on it). Through its own handle, test-only.
  guarded.guard.kill("SIGKILL");
  const error = await turn;
  assert.equal(error.transportError, true);
  assert.ok(events.includes("provider_disconnected"));
  await until(() => guarded.settled, "agent exit confirmed by DeskPet's fallback");
  assert.equal(pidExists(agentPid), false);
  assert.deepEqual(readLedger(file).entries, []);
  await adapter.dispose();
});

test("real shutdown during setup: a guard whose handshake is still pending is stopped and its record cleared", LIMIT, async (t) => {
  const { dir, file, ownership } = guardedOwnership(t);
  await ownership.recover();
  const { adapter, child } = guardedAdapter(ownership, dir);
  const creating = adapter.createSession({ cwd: dir }).catch((error) => error);
  await until(() => child()?.agent, "agent started");
  const { pid: agentPid } = child().agent;
  await adapter.dispose();
  assert.ok((await creating) instanceof Error);
  assert.equal(pidExists(agentPid), false);
  assert.deepEqual(readLedger(file).entries, []);
});

// ---- Finding A: rapid PID reuse never terminates an unrelated process ----

const GATED = { gated: true };
const REPLACEMENT = { pid: 200, ppid: 1, createdAt: GUARD_RECORD.at + 400, startKey: null, commandLine: "C:\\Other\\launcher.exe" };
const FOREIGN_ACP = { pid: 900, ppid: 200, createdAt: GUARD_RECORD.at + 1_000, startKey: null, commandLine: '"C:\\Users\\x\\cursor-agent\\node.exe" index.js acp' };

test("Finding A: a reused guard PID's `acp` child inside the old 2 s window is never terminated", async () => {
  const table = processTable([REPLACEMENT, FOREIGN_ACP]);
  const results = await sweepEntries([entry({ agent: null, ...GATED })], table);
  assert.deepEqual(table.kills, []);
  assert.ok(table.procs.has(900) && table.procs.has(200));
  assert.equal(results.get("e1"), "sessionless", "kept, not terminated, and it never held a session");
});

test("Finding A: with the guard PID now free, a child created right after the record is still not proven ours", async () => {
  const table = processTable([{ ...FOREIGN_ACP, createdAt: GUARD_RECORD.at + 300 }]);
  const results = await sweepEntries([entry({ agent: null, ...GATED })], table);
  assert.deepEqual(table.kills, []);
  assert.equal(results.get("e1"), "sessionless");
});

test("Finding A: a positively verified live guard's own agent is still found and ended, then the guard", async () => {
  const table = processTable([GUARD_ROW, { ...AGENT_ROW, createdAt: GUARD_ROW.createdAt + 40 }]);
  const results = await sweepEntries([entry({ agent: null, ...GATED })], table);
  assert.equal(results.get("e1"), "gone");
  assert.deepEqual(table.kills, [300, 200]);
});

test("Finding A: a child of the guard PID created before the verified guard existed belongs to a previous holder", async () => {
  // Inside the old 2 s window, but older than the guard itself.
  const table = processTable([GUARD_ROW, { ...AGENT_ROW, createdAt: GUARD_ROW.createdAt - 3 }]);
  const results = await sweepEntries([entry({ agent: null, ...GATED })], table);
  assert.deepEqual(table.kills, [200], "only our verified guard");
  assert.ok(table.procs.has(300));
  assert.equal(results.get("e1"), "gone");
});

test("Finding A: an unverifiable child stays untouched, and a record from before the handshake keeps Continue refused", async (t) => {
  const table = processTable([{ ...AGENT_ROW, commandLine: null }]);
  const { file, ownership } = ownershipWith(t, table);
  writeLedger(file, [entry({ agent: null })]);
  await ownership.recover();
  assert.deepEqual(table.kills, []);
  assert.equal(ownership.blockedReason(), RECOVERY_UNCONFIRMED);
  assert.equal(readLedger(file).entries.length, 1, "the record is preserved");
});

test("Finding A: a handshake record whose agent cannot be proven gone is kept but does not block Continue", async (t) => {
  // Its agent's PID was never recorded, so it never received a request (agent-guard.mjs phase 2).
  const table = processTable([REPLACEMENT, FOREIGN_ACP]);
  const { file, ownership } = ownershipWith(t, table);
  writeLedger(file, [entry({ agent: null, ...GATED })]);
  await ownership.recover();
  assert.deepEqual(table.kills, []);
  assert.equal(ownership.blockedReason(), null);
  assert.equal(readLedger(file).entries.length, 1, "kept, and checked again at the next start");
  // Once nothing that could be it is left, the next start clears it.
  table.procs.delete(900);
  const next = new ProcessOwnership({ file, processes: table, platform: "win32" });
  await next.recover();
  assert.deepEqual(readLedger(file).entries, []);
});

test("Finding A (in this run): an exited guard's child is ours only inside the window its held handle proves", async (t) => {
  const authorizedAt = GUARD_RECORD.at + 20;
  const guardExitAt = GUARD_RECORD.at + 5_000;
  const ours = { ...AGENT_ROW, pid: 301, createdAt: authorizedAt + 30 };
  const later = { ...AGENT_ROW, pid: 302, createdAt: guardExitAt + 2_000 };
  const table = processTable([ours, later]);
  const { ownership } = ownershipWith(t, table);
  const outcome = await ownership.terminateAgent({ guard: GUARD_RECORD, agent: null }, null, { authorizedAt, guardExitAt });
  assert.deepEqual(table.kills, [301], "the replacement's later child is never touched");
  assert.equal(outcome, "unconfirmed", "and, being unprovable, it keeps the stop unconfirmed");
  table.procs.delete(302);
  table.procs.set(303, { ...AGENT_ROW, pid: 303, createdAt: authorizedAt + 40 });
  assert.equal(await ownership.terminateAgent({ guard: GUARD_RECORD, agent: null }, null, { authorizedAt, guardExitAt }), "gone");
});

// ---- Finding B: a corrupt ledger stays unresolved across restarts ----

function launch(file, table, bootId, options = {}) {
  return new ProcessOwnership({ file, processes: { ...table, bootId: async () => bootId }, platform: "win32", ...options });
}

function evidenceFiles(file) {
  return readdirSync(dirname(file)).filter((name) => name.startsWith(`${PROCESS_LEDGER_FILE}.`) && name !== PROCESS_LEDGER_FILE).sort();
}

test("Finding B: a corrupt ledger keeps Continue refused on every later launch, and new records never erase it", async (t) => {
  const table = processTable([]);
  const dir = tempDir(t);
  const file = join(dir, PROCESS_LEDGER_FILE);
  writeFileSync(file, "{broken");
  const first = launch(file, table, "win-a");
  await first.recover();
  assert.equal(first.blockedReason(), RECOVERY_UNCONFIRMED, "first launch: detected and refused");
  const [evidence] = evidenceFiles(file);
  assert.match(evidence, /\.corrupt-\d+-win-a$/);
  assert.equal(readFileSync(join(dir, evidence), "utf8"), "{broken", "the evidence is preserved as it was");
  for (const run of [2, 3, 4]) {
    const child = fakeChild(5_000 + run);
    const next = launch(file, table, "win-a", { spec: SPEC, spawnImpl: () => child });
    await next.recover();
    assert.equal(next.blockedReason(), RECOVERY_UNCONFIRMED, `launch ${run} still refuses Continue`);
    // A new conversation still records its process in a fresh ledger...
    next.spawn(dir);
    assert.equal(readLedger(file).entries.length, 1);
    child.emit("exit", 0, null);
    // ...and the evidence is untouched.
    assert.deepEqual(evidenceFiles(file).filter((name) => name.includes(".corrupt-")), [evidence]);
  }
});

test("Finding B: after a restart of the machine (a different boot id) the evidence is resolved, kept, and stays resolved", async (t) => {
  const table = processTable([]);
  const dir = tempDir(t);
  const file = join(dir, PROCESS_LEDGER_FILE);
  writeFileSync(file, "{broken");
  await launch(file, table, "win-a").recover();
  const rebooted = launch(file, table, "win-b");
  await rebooted.recover();
  assert.equal(rebooted.blockedReason(), null, "no process of the earlier boot can still be running");
  const files = evidenceFiles(file);
  assert.ok(files.some((name) => /\.resolved-corrupt-\d+-win-a$/.test(name)), `kept as resolved: ${files}`);
  assert.ok(!files.some((name) => name.includes(".corrupt-") && !name.includes("resolved")));
  const again = launch(file, table, "win-b");
  await again.recover();
  assert.equal(again.blockedReason(), null);
});

test("Finding B: evidence from an unknown boot is never resolved automatically; the documented manual step resolves it", async (t) => {
  const table = processTable([]);
  const dir = tempDir(t);
  const file = join(dir, PROCESS_LEDGER_FILE);
  writeFileSync(file, "{broken");
  await launch(file, table, null).recover();
  const [evidence] = evidenceFiles(file);
  assert.match(evidence, /-unknown$/);
  for (const bootId of ["win-a", "win-b", null]) {
    const next = launch(file, table, bootId);
    await next.recover();
    assert.equal(next.blockedReason(), RECOVERY_UNCONFIRMED);
  }
  // The owner checked that no DeskPet process is left (docs/design.md, "Agent processes") and renamed it.
  renameSync(join(dir, evidence), join(dir, evidence.replace(".corrupt-", ".resolved-corrupt-")));
  const resolved = launch(file, table, "win-b");
  await resolved.recover();
  assert.equal(resolved.blockedReason(), null);
});

test("Finding B: a bare `.corrupt` file from an earlier build counts as unresolved evidence", async (t) => {
  const table = processTable([]);
  const dir = tempDir(t);
  const file = join(dir, PROCESS_LEDGER_FILE);
  writeFileSync(`${file}.corrupt`, "{broken");
  const next = launch(file, table, "win-b");
  await next.recover();
  assert.equal(next.blockedReason(), RECOVERY_UNCONFIRMED);
});

test("Finding B: ordinary launches with a valid (empty or missing) ledger are never blocked", async (t) => {
  const table = processTable([]);
  const dir = tempDir(t);
  const file = join(dir, PROCESS_LEDGER_FILE);
  const missing = launch(file, table, "win-a");
  await missing.recover();
  assert.equal(missing.blockedReason(), null);
  writeLedger(file, []);
  for (let run = 0; run < 3; run += 1) {
    const next = launch(file, table, "win-a");
    await next.recover();
    assert.equal(next.blockedReason(), null);
  }
  assert.deepEqual(evidenceFiles(file), []);
});

test("Finding B: an unreadable ledger blocks every launch while it stays unreadable, and is never overwritten", async (t) => {
  const table = processTable([]);
  const dir = tempDir(t);
  const file = join(dir, PROCESS_LEDGER_FILE);
  mkdirSync(file);
  for (let run = 0; run < 2; run += 1) {
    const child = fakeChild();
    const next = launch(file, table, "win-a", { spec: SPEC, spawnImpl: () => child });
    await next.recover();
    assert.equal(next.blockedReason(), RECOVERY_UNCONFIRMED);
    next.spawn(dir).on("error", () => {});
    await until(() => child.kills.length > 0, "a start that cannot be recorded is stopped");
    assert.ok(statSync(file).isDirectory());
  }
  rmSync(file, { recursive: true });
  const readable = launch(file, table, "win-a");
  await readable.recover();
  assert.equal(readable.blockedReason(), null);
});

test("Finding B (Codex P2): a folder that cannot be listed keeps Continue refused even when the ledger reads fine", async (t) => {
  const table = processTable([]);
  const dir = tempDir(t);
  const file = join(dir, PROCESS_LEDGER_FILE);
  writeLedger(file, []);
  writeFileSync(`${file}.corrupt-1-win-a`, "{broken");
  let listable = false;
  const readDir = (path) => {
    if (!listable) throw Object.assign(new Error("denied"), { code: "EACCES" });
    return readdirSync(path);
  };
  const next = launch(file, table, "win-a", { readDir });
  const status = await next.recover();
  assert.equal(status.unreadable, true);
  assert.equal(next.blockedReason(), RECOVERY_UNCONFIRMED, "unseen evidence is never assumed absent");
  // A retry inspects the folder again; once it can, the same-boot evidence is found and still blocks.
  listable = true;
  await next.retry();
  assert.equal(next.blockedReason(), RECOVERY_UNCONFIRMED);
  assert.deepEqual(next.evidence, [`${PROCESS_LEDGER_FILE}.corrupt-1-win-a`]);
  // Without evidence, a listable folder unblocks.
  rmSync(`${file}.corrupt-1-win-a`);
  await next.retry();
  assert.equal(next.blockedReason(), null);
});

// ---- Finding C: ownership is durable before any agent exists ----

/** A fake guard process that records the control messages DeskPet sends it. */
function fakeGuardChild(pid = 6_100) {
  const child = fakeChild(pid);
  child.connected = true;
  child.control = [];
  child.send = (message, callback) => {
    child.control.push(message);
    callback?.(null);
  };
  return child;
}

const GUARD_CONFIG = { runtime: "deskpet", script: "agent-guard.cjs" };

test("Finding C: the guard is authorized to start its agent only after its record is on disk", async (t) => {
  const dir = tempDir(t);
  const file = join(dir, PROCESS_LEDGER_FILE);
  const guard = fakeGuardChild();
  let recordedAtStart = null;
  guard.send = (message, callback) => {
    guard.control.push(message);
    if (message.t === "start") recordedAtStart = readLedger(file).entries;
    callback?.(null);
  };
  const ownership = new ProcessOwnership({ file, guard: GUARD_CONFIG, spec: SPEC, spawnImpl: () => guard, processes: processTable([]) });
  await ownership.recover();
  const proc = ownership.spawn(dir);
  assert.equal(guard.control[0].t, "start");
  assert.match(guard.control[0].token, /^[a-f0-9]{32}$/);
  assert.equal(recordedAtStart.length, 1, "durably recorded before the start was sent");
  assert.equal(recordedAtStart[0].guard.pid, 6_100);
  assert.equal(recordedAtStart[0].gated, true);
  // Phase 2: the relay opens only once the agent's PID is on disk too.
  guard.emit("message", { t: "spawned", pid: 6_200 });
  assert.deepEqual(guard.control.map((message) => message.t), ["start", "open"]);
  assert.equal(readLedger(file).entries[0].agent.pid, 6_200);
  proc.on("error", () => {});
});

test("Finding C: if the guard cannot be recorded, it is never authorized and is stopped with nothing started", async (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, "not-a-directory"), "");
  const guard = fakeGuardChild();
  const ownership = new ProcessOwnership({
    file: join(dir, "not-a-directory", PROCESS_LEDGER_FILE),
    guard: GUARD_CONFIG,
    spec: SPEC,
    spawnImpl: () => guard,
    processes: processTable([]),
  });
  await ownership.recover();
  const proc = ownership.spawn(dir);
  const errors = [];
  proc.on("error", (error) => errors.push(error));
  await until(() => guard.kills.length > 0, "the waiting guard is stopped");
  assert.deepEqual(guard.control, [], "no start was ever sent");
  assert.match(errors[0].message, /could not record/);
  await until(() => proc.settled, "a guard that was never authorized is a confirmed end");
});

test("Finding C: if the agent's PID cannot be recorded, the relay never opens and the start fails", async (t) => {
  const dir = tempDir(t);
  const file = join(dir, PROCESS_LEDGER_FILE);
  const guard = fakeGuardChild();
  const ownership = new ProcessOwnership({ file, guard: GUARD_CONFIG, spec: SPEC, spawnImpl: () => guard, processes: processTable([]) });
  await ownership.recover();
  const proc = ownership.spawn(dir);
  const errors = [];
  proc.on("error", (error) => errors.push(error));
  // The ledger can no longer be written when the agent is reported.
  rmSync(file);
  mkdirSync(file);
  guard.emit("message", { t: "spawned", pid: 6_200 });
  await until(() => errors.length > 0, "the start fails");
  assert.deepEqual(guard.control.map((message) => message.t), ["start", "kill"], "no open: the agent never received a request");
  assert.match(errors[0].message, /could not record/);
});
