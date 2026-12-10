import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { CursorAdapter } from "../providers/cursor/adapter.mjs";
import { pidExists, readStartKey } from "../providers/cursor/process-identity.mjs";
import {
  FORCE_SIGNAL,
  ProcessEvent,
  WARM_UP_HOOK,
  stopIfRunning,
  timedProcesses,
  warmUpProcessQuery,
} from "../providers/cursor/test-fixtures/real-process-query.mjs";
import { tempDir, until } from "./process-ownership-fixture.mjs";
import { PROCESS_LEDGER_FILE, ProcessOwnership, readLedger, writeLedger } from "./process-ownership.mjs";

/*
 * Process ownership against real processes (Linux in the cloud, Windows on the Windows runner):
 * the startup sweep and the guard, end to end. The tests with fake process tables are in
 * `process-ownership.test.mjs`.
 */

const GUARD = fileURLToPath(new URL("../providers/cursor/agent-guard.mjs", import.meta.url));
const AGENT = fileURLToPath(new URL("../providers/cursor/test-fixtures/stubborn-agent.mjs", import.meta.url));
const TOKEN = "0123456789abcdef0123456789abcdef";
const LIMIT = { timeout: 30_000 };

// The first process query on a freshly booted Windows runner is a cold start; take it before the tests.
before((t) => warmUpProcessQuery(t), WARM_UP_HOOK);

/**
 * @param {import("node:test").TestContext} t
 * @returns {boolean} whether this platform has a process identity provider (otherwise the test is skipped)
 */
function realPlatform(t) {
  if (process.platform === "linux" || process.platform === "win32") return true;
  t.skip(`no identity provider on ${process.platform}`);
  return false;
}

/** @returns {Promise<number>} the PID of a process that has already exited */
async function deadPid() {
  const short = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  const pid = short.pid;
  await new Promise((resolveExit) => short.once(ProcessEvent.EXIT, resolveExit));
  await until(() => !pidExists(pid), "short process gone");
  return pid;
}

/**
 * A stubborn agent stand-in that ignores stdin EOF (and SIGTERM on POSIX), killed after the test.
 * @param {import("node:test").TestContext} t
 * @param {string[]} [extraArgs]
 * @returns {import("node:child_process").ChildProcessWithoutNullStreams}
 */
function startStubborn(t, extraArgs = []) {
  const child = spawn(process.execPath, [AGENT, ...extraArgs, "acp"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, STUBBORN_IGNORE_TERM: "1" },
    windowsHide: true,
  });
  child.stdout.resume();
  child.stderr.resume();
  child.stdin.end();
  t.after(() => stopIfRunning(child));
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
  const timing = timedProcesses();
  const ownership = new ProcessOwnership({ file, processes: timing.ops });
  const status = await ownership.recover();
  t.diagnostic(`startup sweep: ${timing.summary()}`);
  // A sweep that misses the survivor fails here, saying where its time went, rather than as a
  // test timeout while waiting for an exit that never comes.
  assert.deepEqual(status, { unresolved: 0, unreadable: false }, `every earlier record resolved (${timing.summary()})`);
  await until(() => survivor.exitCode !== null || survivor.signalCode !== null, "the survivor's exit");
  assert.equal(pidExists(survivor.pid), false, "the survivor was ended");
  assert.equal(pidExists(bystander.pid), true, "the unrelated process holding a recorded PID is untouched");
  assert.equal(pidExists(process.pid), true);
  assert.deepEqual(readLedger(file).entries, []);
});

/**
 * @param {import("node:test").TestContext} t
 * @param {object} [options] more `ProcessOwnership` options
 * @returns {{ dir: string, file: string, ownership: ProcessOwnership }}
 */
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

/**
 * @param {ProcessOwnership} ownership
 * @param {string} dir
 * @returns {{ adapter: CursorAdapter, child: () => ReturnType<ProcessOwnership["spawn"]> | null }}
 */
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
  guarded.guard.kill(FORCE_SIGNAL);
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
