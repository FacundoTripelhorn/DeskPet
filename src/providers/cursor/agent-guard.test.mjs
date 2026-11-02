import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ProcessOwnership, readLedger } from "../../app/process-ownership.mjs";
import { pidExists } from "./process-identity.mjs";

/**
 * Issue #52: the guard, as real OS processes. Only processes these tests start are ever signalled,
 * always through their own handles (or the guard's), never by name. On the Windows CI runner the
 * same tests exercise real Windows pipe and IPC semantics.
 */

const GUARD = fileURLToPath(new URL("./agent-guard.mjs", import.meta.url));
const AGENT = fileURLToPath(new URL("./test-fixtures/stubborn-agent.mjs", import.meta.url));
const FAKE_DESKPET = fileURLToPath(new URL("./test-fixtures/fake-deskpet.mjs", import.meta.url));
const LIMIT = { timeout: 30_000 };

function electronBinary() {
  try {
    const path = createRequire(import.meta.url)("electron");
    return typeof path === "string" && existsSync(path) ? path : null;
  } catch {
    return null;
  }
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function until(predicate, ms, label) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > ms) throw new Error(`timed out waiting for ${label}`);
    await sleep(10);
  }
  return Date.now() - started;
}

/**
 * Start a guard as DeskPet does: `authorize` sends the phase-1 `start` (with its token) at once,
 * `autoOpen` sends the phase-2 `open` as soon as the agent is reported.
 */
function startGuard({
  graceMs = 200,
  parent = process.pid,
  command = process.execPath,
  args = [AGENT, "acp"],
  runtime = process.execPath,
  env = {},
  argv = null,
  authorize = true,
  autoOpen = true,
  startTimeoutMs = 10_000,
  openTimeoutMs = 10_000,
} = {}) {
  const token = randomBytes(16).toString("hex");
  const spec = Buffer.from(JSON.stringify({ command, args, graceMs, stripRunAsNode: Boolean(env.ELECTRON_RUN_AS_NODE), startTimeoutMs, openTimeoutMs })).toString("base64");
  const child = spawn(runtime, argv ?? [GUARD, `--deskpet-guard=${token}`, `--parent=${parent}`, `--spec=${spec}`], {
    stdio: ["pipe", "pipe", "pipe", "ipc"],
    env: { ...process.env, STUBBORN_IGNORE_TERM: "1", ...env },
    windowsHide: true,
  });
  const state = { child, token, messages: [], stdout: "", stderr: "", exit: null, events: [] };
  child.on("message", (message) => {
    state.messages.push(message);
    state.events.push(`message:${message.t}`);
    if (message.t === "spawned" && autoOpen) state.open();
  });
  state.authorize = (value = token) => child.send({ t: "start", token: value });
  state.open = () => child.send({ t: "open" });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (text) => {
    state.stdout += text;
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (text) => {
    state.stderr += text;
  });
  child.stdin.on("error", () => {});
  child.on("error", () => {});
  state.exited = new Promise((resolveExit) => {
    child.once("exit", (code, signal) => {
      state.exit = { code, signal };
      state.events.push("exit");
      resolveExit(state.exit);
    });
  });
  state.message = (type) => state.messages.find((message) => message.t === type);
  state.agentPid = async () => {
    await until(() => state.message("spawned") || state.message("spawn-error"), 10_000, "spawned report");
    return state.message("spawned")?.pid ?? null;
  };
  state.send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  // Complete lines only: a response may still be arriving in pieces.
  state.responses = () => state.stdout.split("\n").slice(0, -1).filter(Boolean).map((line) => JSON.parse(line));
  if (authorize && !argv) state.authorize();
  return state;
}

async function stopGuard(state) {
  if (state.exit) return;
  try {
    if (state.child.connected) state.child.send({ t: "kill", signal: "SIGKILL" });
  } catch {
    // Already disconnected.
  }
  await Promise.race([state.exited, sleep(5_000)]);
  if (!state.exit) state.child.kill("SIGKILL");
}

test("the guard relays stdin, stdout and stderr byte for byte without parsing ACP", LIMIT, async () => {
  const guard = startGuard();
  try {
    await guard.agentPid();
    // One request written in three pieces, with pauses, including non-ASCII text.
    const line = `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "test/echo", params: { text: "ñandú 🦖  " } })}\n`;
    guard.child.stdin.write(line.slice(0, 5));
    await sleep(20);
    guard.child.stdin.write(line.slice(5, 30));
    await sleep(20);
    guard.child.stdin.write(line.slice(30));
    // A large line (1 MiB) and a response the agent itself writes in split chunks.
    const big = "x".repeat(1024 * 1024);
    guard.send({ id: 2, method: "test/echo", params: { big } });
    guard.send({ id: 3, method: "test/split", params: { split: true } });
    await until(() => guard.responses().length >= 3, 10_000, "three responses");
    guard.send({ id: 4, method: "test/stderr", params: { text: "only-on-stderr" } });
    await until(() => guard.responses().length >= 4, 10_000, "four responses");
    const expected = [
      { jsonrpc: "2.0", id: 1, result: { text: "ñandú 🦖  " } },
      { jsonrpc: "2.0", id: 2, result: { big } },
      { jsonrpc: "2.0", id: 3, result: { split: true } },
      { jsonrpc: "2.0", id: 4, result: { written: true } },
    ];
    // Exactly the bytes the agent wrote: one JSON text per line, nothing added or re-encoded.
    assert.equal(guard.stdout, expected.map((message) => `${JSON.stringify(message)}\n`).join(""));
    await until(() => guard.stderr.includes("only-on-stderr"), 5_000, "stderr text");
    assert.equal(guard.stdout.includes("only-on-stderr"), false, "stderr stays separate");
  } finally {
    await stopGuard(guard);
  }
});

test("stdin EOF ends an agent that ignores EOF, after the grace period, and reports the exit first", LIMIT, async () => {
  const guard = startGuard({ graceMs: 300 });
  const agentPid = await guard.agentPid();
  assert.ok(pidExists(agentPid));
  guard.child.stdin.end();
  await sleep(150);
  assert.ok(pidExists(agentPid), "the agent keeps running during the grace period (it ignores EOF)");
  await guard.exited;
  assert.ok(guard.message("exit"), "the guard reported its agent's exit");
  assert.ok(guard.events.indexOf("message:exit") < guard.events.indexOf("exit"), "report before the guard's own exit");
  assert.equal(pidExists(agentPid), false);
});

test("a kill request on the control channel ends the agent; the guard exits only after it", LIMIT, async () => {
  const guard = startGuard();
  const agentPid = await guard.agentPid();
  guard.child.send({ t: "kill", signal: "SIGKILL" });
  await guard.exited;
  assert.ok(guard.message("exit"));
  assert.ok(guard.events.indexOf("message:exit") < guard.events.indexOf("exit"));
  assert.equal(pidExists(agentPid), false);
});

test("a SIGTERM request that the agent ignores is escalated by the guard", LIMIT, async () => {
  const guard = startGuard();
  const agentPid = await guard.agentPid();
  guard.child.send({ t: "kill", signal: "SIGTERM" });
  await guard.exited;
  assert.ok(guard.message("exit"));
  assert.equal(pidExists(agentPid), false);
});

test("losing the control channel (DeskPet gone) ends the agent at once, without waiting for a grace period", LIMIT, async () => {
  const guard = startGuard({ graceMs: 60_000 });
  const agentPid = await guard.agentPid();
  guard.child.disconnect();
  const ms = await until(() => !pidExists(agentPid), 5_000, "agent exit");
  await guard.exited;
  assert.ok(ms < 5_000);
});

test("the parent-alive backstop ends the agent while its pipes stay open", LIMIT, async () => {
  // A parent PID that is no longer running: a process this test started and already collected.
  const short = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  const deadPid = short.pid;
  await new Promise((resolveExit) => short.once("exit", resolveExit));
  await until(() => !pidExists(deadPid), 5_000, "short process gone");
  const guard = startGuard({ graceMs: 60_000, parent: deadPid });
  const agentPid = await guard.agentPid();
  // stdin and the control channel are both still open here.
  await until(() => !pidExists(agentPid), 10_000, "backstop");
  await guard.exited;
  assert.ok(guard.message("exit"));
});

test("an agent that cannot be launched is reported as a spawn error, and nothing keeps running", LIMIT, async () => {
  const guard = startGuard({ command: join(tmpdir(), `deskpet-missing-${randomBytes(4).toString("hex")}`), args: ["acp"] });
  await guard.exited;
  assert.equal(guard.message("spawned"), undefined);
  assert.equal(guard.message("spawn-error")?.code, "ENOENT");
});

test("a guard started with invalid arguments starts nothing and exits with a usage error", LIMIT, async () => {
  const guard = startGuard({ argv: [GUARD, "--deskpet-guard=not-a-token", "--parent=1", "--spec=e30="] });
  const exit = await guard.exited;
  assert.equal(exit.code, 64);
  assert.equal(guard.messages.length, 0);
});

async function crashScenario(runtime, runAsNode) {
  const dir = mkdtempSync(join(tmpdir(), "deskpet-guard-crash-"));
  const file = join(dir, "cursor-processes.json");
  const fake = spawn(process.execPath, [FAKE_DESKPET, file, runtime, runAsNode ? "1" : "0"], {
    stdio: ["ignore", "pipe", "inherit"],
    windowsHide: true,
  });
  try {
    let out = "";
    fake.stdout.setEncoding("utf8");
    fake.stdout.on("data", (text) => {
      out += text;
    });
    await until(() => out.includes("\n"), 20_000, "fake DeskPet report");
    const info = JSON.parse(out.split("\n")[0]);
    assert.equal(info.error, undefined);
    assert.ok(pidExists(info.guardPid) && pidExists(info.agentPid));
    const recorded = readLedger(file);
    assert.equal(recorded.entries.length, 1, "the pair is recorded before it is used");
    assert.equal(recorded.entries[0].agent.pid, info.agentPid);
    // The crash: terminate only the fake DeskPet, through its own handle (TerminateProcess on Windows).
    fake.kill("SIGKILL");
    const ms = await until(() => !pidExists(info.agentPid), 10_000, "agent exit after parent crash");
    await until(() => !pidExists(info.guardPid), 10_000, "guard exit after its agent");
    // No DeskPet code ran after the crash, so the record is still there for the next start.
    assert.equal(readLedger(file).entries.length, 1);
    const next = new ProcessOwnership({ file });
    const status = await next.recover();
    assert.deepEqual(status, { unresolved: 0, unreadable: false });
    assert.equal(readLedger(file).entries.length, 0, "the next start confirmed both gone and cleared the record");
    assert.equal(next.blockedReason(), null);
    return { ...info, exitMs: ms };
  } finally {
    if (fake.exitCode == null && fake.signalCode == null) fake.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
}

test("when DeskPet's process is killed, its guard ends the agent; the record survives for the next start", LIMIT, async (t) => {
  const result = await crashScenario(process.execPath, false);
  t.diagnostic(`node guard: agent spawned ${result.ms} ms after spawn, guard rss ${Math.round((result.guardRss ?? 0) / 1e6)} MB, agent gone ${result.exitMs} ms after the crash`);
});

test("the same holds with Electron's own executable as the guard runtime (ELECTRON_RUN_AS_NODE)", LIMIT, async (t) => {
  const electron = electronBinary();
  if (!electron) {
    t.skip("Electron binary not installed");
    return;
  }
  const result = await crashScenario(electron, true);
  t.diagnostic(`electron guard: agent spawned ${result.ms} ms after spawn, guard rss ${Math.round((result.guardRss ?? 0) / 1e6)} MB, agent gone ${result.exitMs} ms after the crash`);
});

test("the guard does not pass ELECTRON_RUN_AS_NODE or Node's IPC channel on to the agent", LIMIT, async () => {
  const guard = startGuard({ env: { ELECTRON_RUN_AS_NODE: "1" }, command: process.execPath, args: ["-e", "process.stdout.write(JSON.stringify({ e: process.env.ELECTRON_RUN_AS_NODE ?? null, c: process.env.NODE_CHANNEL_FD ?? null }) + '\\n')", "acp"] });
  await guard.exited;
  assert.deepEqual(JSON.parse(guard.stdout.trim()), { e: null, c: null });
});

test("the ledger file never holds a path, a prompt or a session id", LIMIT, async () => {
  const dir = mkdtempSync(join(tmpdir(), "deskpet-guard-ledger-"));
  const file = join(dir, "cursor-processes.json");
  try {
    const ownership = new ProcessOwnership({
      file,
      guard: { runtime: process.execPath, script: GUARD },
      spec: () => ({ command: process.execPath, args: [AGENT, "acp"], env: { ...process.env } }),
      graceMs: 100,
    });
    await ownership.recover();
    const child = ownership.spawn(dir);
    child.on("error", () => {});
    child.stdout.resume();
    child.stderr.resume();
    await until(() => child.agent, 10_000, "agent");
    const text = readFileSync(file, "utf8");
    assert.equal(text.includes(dir), false);
    assert.equal(text.includes(AGENT), false);
    assert.equal(text.includes("stubborn"), false);
    assert.deepEqual(Object.keys(JSON.parse(text).entries[0]).sort(), ["agent", "gated", "guard", "id", "owner", "run"]);
    const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
    child.stdin.end();
    await exited;
    assert.equal(readLedger(file).entries.length, 0, "a confirmed exit removes the record");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Two-phase startup (Finding C) ----

test("without authorization a guard starts nothing, and leaves when DeskPet disconnects", LIMIT, async () => {
  const guard = startGuard({ authorize: false });
  await sleep(500);
  assert.equal(guard.message("spawned"), undefined, "no agent before the guard is recorded and authorized");
  guard.child.disconnect();
  const exit = await guard.exited;
  assert.equal(exit.code, 65);
  assert.equal(guard.messages.length, 0);
});

test("a waiting guard leaves without starting anything when stdin closes, or when the start never comes", LIMIT, async () => {
  const closed = startGuard({ authorize: false });
  closed.child.stdin.end();
  assert.equal((await closed.exited).code, 65);
  assert.equal(closed.message("spawned"), undefined);
  const late = startGuard({ authorize: false, startTimeoutMs: 300 });
  assert.equal((await late.exited).code, 65);
  assert.equal(late.message("spawned"), undefined);
});

test("a start with the wrong token is refused: nothing started, usage error", LIMIT, async () => {
  const guard = startGuard({ authorize: false });
  guard.authorize("f".repeat(32));
  assert.equal((await guard.exited).code, 64);
  assert.equal(guard.message("spawned"), undefined);
});

test("the parent-gone backstop also releases a waiting guard without starting anything", LIMIT, async () => {
  const short = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  const deadPid = short.pid;
  await new Promise((resolveExit) => short.once("exit", resolveExit));
  await until(() => !pidExists(deadPid), 5_000, "short process gone");
  const guard = startGuard({ authorize: false, parent: deadPid });
  assert.equal((await guard.exited).code, 65);
  assert.equal(guard.message("spawned"), undefined);
});

test("DeskPet's stdin is held until open, then relayed in order with nothing lost", LIMIT, async () => {
  const guard = startGuard({ authorize: false, autoOpen: false });
  try {
    // Written while the guard is still waiting (AcpConnection writes initialize at once).
    guard.send({ id: 1, method: "test/echo", params: { n: 1 } });
    guard.authorize();
    await guard.agentPid();
    guard.send({ id: 2, method: "test/echo", params: { n: 2 } });
    await sleep(300);
    assert.equal(guard.stdout, "", "the agent received nothing before open");
    guard.open();
    await until(() => guard.responses().length >= 2, 10_000, "both responses");
    assert.deepEqual(guard.responses().map((response) => response.id), [1, 2]);
  } finally {
    await stopGuard(guard);
  }
});

test("an agent whose PID DeskPet never acknowledged is ended by the guard (open timeout)", LIMIT, async () => {
  const guard = startGuard({ autoOpen: false, openTimeoutMs: 300 });
  const agentPid = await guard.agentPid();
  await guard.exited;
  assert.ok(guard.message("exit"), "the agent's exit is reported");
  assert.equal(pidExists(agentPid), false);
});
