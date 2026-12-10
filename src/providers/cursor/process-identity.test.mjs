import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  IDENTITY_SLACK_MS,
  classify,
  discoverAgents,
  parseProcStat,
  parseWindowsQuery,
  pidExists,
  queryProcesses,
  readStartKey,
  terminateVerified,
  windowsQueryScript,
} from "./process-identity.mjs";

const AGENT = fileURLToPath(new URL("./test-fixtures/stubborn-agent.mjs", import.meta.url));
const T = 1_800_000_000_000;
const TOKEN = "0123456789abcdef0123456789abcdef";

function info(fields = {}) {
  return { pid: 10, ppid: 5, createdAt: T - 10, startKey: null, commandLine: '"C:\\node.exe" "C:\\index.js" acp', ...fields };
}

test("classify: no process at that PID means the recorded process is gone", () => {
  assert.equal(classify({ pid: 10, at: T }, undefined, { kind: "agent", platform: "win32" }), "gone");
});

test("classify (PID reuse): a process created after DeskPet recorded the PID is a different process", () => {
  const record = { pid: 10, at: T };
  assert.equal(classify(record, info({ createdAt: T + IDENTITY_SLACK_MS + 1 }), { kind: "agent", platform: "win32", parentPid: 5 }), "gone");
  assert.equal(classify(record, info({ createdAt: T + 5 }), { kind: "agent", platform: "win32", parentPid: 5 }), "ours");
});

test("classify (PID reuse): an exact start token that differs is a different process", () => {
  assert.equal(classify({ pid: 10, at: T, start: "100" }, info({ startKey: "101" }), { kind: "agent", platform: "linux" }), "gone");
  assert.equal(classify({ pid: 10, at: T, start: "100" }, info({ startKey: "100" }), { kind: "agent", platform: "linux" }), "ours");
});

test("classify: Windows never re-parents, so a different parent PID is a different process", () => {
  assert.equal(classify({ pid: 10, at: T }, info({ ppid: 6 }), { kind: "agent", platform: "win32", parentPid: 5 }), "gone");
});

test("classify: an agent created before its own guard cannot be it", () => {
  const expect = { kind: "agent", platform: "win32", parentPid: 5, notBefore: T };
  assert.equal(classify({ pid: 10, at: T + 100 }, info({ createdAt: T - IDENTITY_SLACK_MS - 1 }), expect), "gone");
});

test("classify: a guard is ours only with its exact random token on its command line", () => {
  const record = { pid: 10, at: T };
  const expect = { kind: "guard", token: TOKEN, platform: "win32" };
  assert.equal(classify(record, info({ commandLine: `node guard.cjs --deskpet-guard=${TOKEN} --parent=1` }), expect), "ours");
  assert.equal(classify(record, info({ commandLine: "node guard.cjs --deskpet-guard=ffffffffffffffffffffffffffffffff" }), expect), "gone");
  assert.equal(classify(record, info({ commandLine: "C:\\Windows\\explorer.exe" }), expect), "gone");
});

test("classify: on Windows an agent must be running `... acp`; anything else at that PID is someone else's", () => {
  const expect = { kind: "agent", platform: "win32", parentPid: 5 };
  assert.equal(classify({ pid: 10, at: T }, info({ commandLine: "notepad.exe" }), expect), "gone");
  assert.equal(classify({ pid: 10, at: T }, info({ commandLine: "node index.js acp " }), expect), "ours");
  assert.equal(classify({ pid: 10, at: T }, info({ commandLine: "node index.js acp --other" }), expect), "gone");
});

test("classify: anything that cannot be decided is unverifiable, never ours", () => {
  const record = { pid: 10, at: T };
  assert.equal(classify(record, info({ createdAt: null }), { kind: "agent", platform: "win32", parentPid: 5 }), "unverifiable");
  assert.equal(classify(record, info({ commandLine: null }), { kind: "agent", platform: "win32", parentPid: 5 }), "unverifiable");
  assert.equal(classify(record, info({ commandLine: null }), { kind: "guard", token: TOKEN, platform: "win32" }), "unverifiable");
  // POSIX re-parents orphans and lets argv be rewritten: without an exact start token, undecidable.
  assert.equal(classify(record, info(), { kind: "agent", platform: "linux" }), "unverifiable");
  assert.equal(classify({ pid: 10, at: Number.NaN }, info(), { kind: "agent", platform: "win32", parentPid: 5 }), "unverifiable");
  assert.equal(classify(record, info(), { kind: "mystery", platform: "win32" }), "unverifiable");
});

test("discoverAgents (Windows): only `acp` children of the guard PID inside the proven window are agents", () => {
  const guard = { pid: 5, at: T };
  const found = discoverAgents(guard, [
    info({ pid: 11, createdAt: T + 50 }),
    info({ pid: 13, createdAt: T + 50, commandLine: "cmd.exe /c ping" }),
    info({ pid: 14, createdAt: T + 50, ppid: 9 }),
    info({ pid: 15, createdAt: T - 60_000 }),
  ], { platform: "win32", skipBefore: T, from: T, until: T + 1_000 });
  assert.deepEqual(found, { agents: [{ pid: 11, at: T + 50, start: null }], uncertain: 0 });
  assert.equal(discoverAgents(guard, [], { platform: "linux" }), null, "POSIX cannot find a re-parented orphan this way");
});

test("discoverAgents: anything that might be the agent but is not proven is uncertain, never dropped or accepted", () => {
  const guard = { pid: 5, at: T };
  const window = { platform: "win32", skipBefore: T - 100, from: T, until: T + 1_000 };
  // Unreadable command line or creation time.
  assert.deepEqual(discoverAgents(guard, [info({ pid: 11, commandLine: null, createdAt: T + 50 })], window), { agents: [], uncertain: 1 });
  assert.deepEqual(discoverAgents(guard, [info({ pid: 11, createdAt: null })], window), { agents: [], uncertain: 1 });
  // After the proven window (the PID may have been reused), or in the band before it.
  assert.deepEqual(discoverAgents(guard, [info({ pid: 12, createdAt: T + 60_000 })], window), { agents: [], uncertain: 1 });
  assert.deepEqual(discoverAgents(guard, [info({ pid: 12, createdAt: T - 50 })], window), { agents: [], uncertain: 1 });
  assert.deepEqual(discoverAgents(guard, [info({ pid: 12, createdAt: T })], window), { agents: [], uncertain: 1 }, "the window's start is exclusive");
  // With no proven window at all (the guard is gone), every candidate is uncertain.
  assert.deepEqual(discoverAgents(guard, [info({ pid: 12, createdAt: T + 50 })], { platform: "win32", skipBefore: T - 100 }), { agents: [], uncertain: 1 });
});

test("the Windows query is one fixed CIM call built from integers, with no double quotes to mis-escape", () => {
  const script = windowsQueryScript({ pids: [10, 20], parentPids: [30] });
  assert.match(script, /Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId = 10 OR ProcessId = 20 OR ParentProcessId = 30'/);
  assert.equal(script.includes('"'), false);
  assert.equal(script.includes("\n"), false);
  assert.match(script, /'END'$/);
});

test("parseWindowsQuery: decodes rows and requires the END marker", () => {
  const command = Buffer.from('"C:\\node.exe" "C:\\index.js" acp', "utf8").toString("base64");
  // 2026-01-01T00:00:00Z as FILETIME.
  const filetime = (BigInt(Date.UTC(2026, 0, 1)) * 10000n + 116444736000000000n).toString();
  const parsed = parseWindowsQuery(`P|10|5|${filetime}|${command}\r\nP|11|10|-|-\r\nEND\r\n`, { pids: [10], parentPids: [10] });
  assert.deepEqual(parsed.processes.get(10), { pid: 10, ppid: 5, createdAt: Date.UTC(2026, 0, 1), startKey: null, commandLine: '"C:\\node.exe" "C:\\index.js" acp' });
  assert.deepEqual(parsed.children.get(10).map((row) => [row.pid, row.createdAt, row.commandLine]), [[11, null, null]]);
  assert.throws(() => parseWindowsQuery("P|10|5|1|-\r\n", { pids: [10], parentPids: [] }), /incomplete/);
  assert.throws(() => parseWindowsQuery("P|x|5|1|-\r\nEND\r\n", { pids: [10], parentPids: [] }), /malformed/);
});

test("parseProcStat survives spaces and parentheses in the command name", () => {
  const fields = ["S", "42", ...Array.from({ length: 17 }, (_, index) => String(index)), "987654", "0"];
  assert.deepEqual(parseProcStat(`123 (my (odd) name) ${fields.join(" ")}`), { state: "S", ppid: 42, startKey: "987654" });
  assert.equal(parseProcStat("garbage"), null);
});

test("queryProcesses refuses unsupported platforms and huge requests instead of guessing", async () => {
  await assert.rejects(() => queryProcesses({ pids: [1] }, { platform: "darwin" }), /not supported/);
  await assert.rejects(() => queryProcesses({ pids: Array.from({ length: 65 }, (_, index) => index + 1) }, { platform: "linux" }), /Too many/);
  assert.equal((await queryProcesses({ pids: [] }, { platform: "darwin" })).processes.size, 0);
});

function fakeOps({ alive = true, snapshot = null, failQuery = false, survivesKill = false } = {}) {
  const ops = { kills: [], queries: 0, alive };
  let clock = 0;
  ops.exists = () => ops.alive;
  ops.query = async ({ pids }) => {
    ops.queries += 1;
    if (failQuery) throw new Error("query failed");
    return { processes: new Map(ops.alive && snapshot ? pids.map((pid) => [pid, snapshot]) : []), children: new Map() };
  };
  ops.kill = (pid) => {
    ops.kills.push(pid);
    if (!survivesKill) ops.alive = false;
  };
  ops.sleep = async (ms) => {
    clock += ms;
  };
  ops.now = () => clock;
  ops.confirmMs = 300;
  return ops;
}

const AGENT_EXPECT = { kind: "agent", platform: "win32", parentPid: 5 };

test("terminateVerified: a PID with no process is gone without a query or a kill", async () => {
  const ops = fakeOps({ alive: false });
  assert.equal(await terminateVerified({ pid: 10, at: T }, AGENT_EXPECT, ops), "gone");
  assert.equal(ops.queries, 0);
  assert.deepEqual(ops.kills, []);
});

test("terminateVerified: our process is terminated by that one PID and its exit confirmed", async () => {
  const ops = fakeOps({ snapshot: info() });
  assert.equal(await terminateVerified({ pid: 10, at: T }, AGENT_EXPECT, ops), "gone");
  assert.deepEqual(ops.kills, [10]);
});

test("terminateVerified: a reused PID is left alone and reported gone", async () => {
  const ops = fakeOps({ snapshot: info({ createdAt: T + 60_000, commandLine: "C:\\Program Files\\Other\\other.exe" }) });
  assert.equal(await terminateVerified({ pid: 10, at: T }, AGENT_EXPECT, ops), "gone");
  assert.deepEqual(ops.kills, []);
  assert.equal(ops.alive, true, "the unrelated process is untouched");
});

test("terminateVerified: an unverifiable identity terminates nothing", async () => {
  const ops = fakeOps({ snapshot: info({ commandLine: null }) });
  assert.equal(await terminateVerified({ pid: 10, at: T }, AGENT_EXPECT, ops), "unconfirmed");
  assert.deepEqual(ops.kills, []);
});

test("terminateVerified: a failed query terminates nothing", async () => {
  const ops = fakeOps({ snapshot: info(), failQuery: true });
  assert.equal(await terminateVerified({ pid: 10, at: T }, AGENT_EXPECT, ops), "unconfirmed");
  assert.deepEqual(ops.kills, []);
});

test("terminateVerified: a process that survives termination is reported unconfirmed, bounded", async () => {
  const ops = fakeOps({ snapshot: info(), survivesKill: true });
  assert.equal(await terminateVerified({ pid: 10, at: T }, AGENT_EXPECT, ops), "unconfirmed");
  assert.deepEqual(ops.kills, [10]);
});

test("real platform: identity of a process this test started, and of a PID that is not running", async (t) => {
  if (process.platform !== "linux" && process.platform !== "win32") {
    t.skip(`no identity provider on ${process.platform}`);
    return;
  }
  const before = Date.now();
  const child = spawn(process.execPath, [AGENT, "acp"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  child.stdout.resume();
  child.stderr.resume();
  try {
    const record = { pid: child.pid, at: Date.now(), start: readStartKey(child.pid) };
    const started = Date.now();
    const snapshot = await queryProcesses({ pids: [child.pid] });
    t.diagnostic(`${process.platform} identity query: ${Date.now() - started} ms`);
    const row = snapshot.processes.get(child.pid);
    assert.ok(row, "the running child is listed");
    assert.equal(row.ppid, process.pid);
    assert.match(row.commandLine, /acp\s*$/);
    assert.ok(row.createdAt >= before - IDENTITY_SLACK_MS && row.createdAt <= record.at + IDENTITY_SLACK_MS, "creation time is consistent with the wall clock");
    assert.equal(classify(record, row, { kind: "agent", platform: process.platform, parentPid: process.pid }), "ours");
    // This test runner is not a guard: its command line lacks any guard token.
    const selfStarted = Date.now();
    const self = (await queryProcesses({ pids: [process.pid] })).processes.get(process.pid);
    t.diagnostic(`DIAG second identity query: ${Date.now() - selfStarted} ms`);
    assert.equal(classify({ pid: process.pid, at: Date.now() }, self, { kind: "guard", token: TOKEN, platform: process.platform }), "gone");
  } finally {
    const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
    child.kill();
    await exited;
  }
  assert.equal(pidExists(child.pid), false);
  const lastStarted = Date.now();
  assert.equal((await queryProcesses({ pids: [child.pid] })).processes.has(child.pid), false);
  t.diagnostic(`DIAG third identity query: ${Date.now() - lastStarted} ms`);
});

test("real platform: terminateVerified ends a stubborn process this test started, by its verified PID", async (t) => {
  if (process.platform !== "linux" && process.platform !== "win32") {
    t.skip(`no identity provider on ${process.platform}`);
    return;
  }
  const child = spawn(process.execPath, [AGENT, "acp"], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, STUBBORN_IGNORE_TERM: "1" }, windowsHide: true });
  child.stdout.resume();
  child.stderr.resume();
  child.stdin.end();
  const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
  const record = { pid: child.pid, at: Date.now(), start: readStartKey(child.pid) };
  // The real system operations: one verified PID, terminated forcefully.
  const outcome = await terminateVerified(record, { kind: "agent", platform: process.platform, parentPid: process.pid });
  await exited;
  assert.equal(outcome, "gone");
});

test("pidExists: on Linux an exited process its parent has not collected yet (a zombie) is not running", () => {
  const fields = (state) => `${process.pid} (node) ${state} 1 ${Array.from({ length: 17 }, () => "0").join(" ")} 123 0`;
  assert.equal(pidExists(process.pid, { platform: "linux", readFile: () => fields("Z") }), false);
  assert.equal(pidExists(process.pid, { platform: "linux", readFile: () => fields("S") }), true);
  assert.equal(pidExists(process.pid, { platform: "win32", readFile: () => fields("Z") }), true, "Windows already reports an exited process as gone");
});
