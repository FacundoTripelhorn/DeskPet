import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { pidExists, readStartKey } from "./process-facts.mjs";
import { IDENTITY_SLACK_MS, classify, terminateVerified } from "./process-identity.mjs";
import { queryProcesses } from "./process-query.mjs";
import { ProcessEvent, WARM_UP_HOOK, stopIfRunning, warmUpProcessQuery } from "./test-fixtures/real-process-query.mjs";

/*
 * Process identity against real processes (Linux in the cloud, Windows on the Windows runner). The
 * tests of the parsing, classification and termination rules are in `process-identity.test.mjs`.
 */

const AGENT = fileURLToPath(new URL("./test-fixtures/stubborn-agent.mjs", import.meta.url));
const TOKEN = "0123456789abcdef0123456789abcdef";

// The first process query on a freshly booted Windows runner is a cold start; take it before the tests.
before((t) => warmUpProcessQuery(t), WARM_UP_HOOK);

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
    const self = (await queryProcesses({ pids: [process.pid] })).processes.get(process.pid);
    assert.equal(classify({ pid: process.pid, at: Date.now() }, self, { kind: "guard", token: TOKEN, platform: process.platform }), "gone");
  } finally {
    const exited = new Promise((resolveExit) => child.once(ProcessEvent.EXIT, resolveExit));
    child.kill();
    await exited;
  }
  assert.equal(pidExists(child.pid), false);
  assert.equal((await queryProcesses({ pids: [child.pid] })).processes.has(child.pid), false);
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
  const exited = new Promise((resolveExit) => child.once(ProcessEvent.EXIT, resolveExit));
  t.after(() => stopIfRunning(child));
  const record = { pid: child.pid, at: Date.now(), start: readStartKey(child.pid) };
  // The real system operations: one verified PID, terminated forcefully.
  const outcome = await terminateVerified(record, { kind: "agent", platform: process.platform, parentPid: process.pid });
  // Checked before waiting for the exit, so a process that was not ended fails here, not as a timeout.
  assert.equal(outcome, "gone");
  await exited;
});
