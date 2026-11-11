import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { processGone } from "../../app/session-manager.mjs";
import { AcpConnection } from "./connection.mjs";
import { GuardedProcess } from "./guarded-process.mjs";

/**
 * Issue #52: DeskPet's side of a guarded agent, against an in-process fake guard, so every
 * outcome (a guard that ignores requests, one that dies mid-turn, a fallback that cannot confirm)
 * is deterministic. `world.agentAlive` is the fake agent; only the guard or the fallback ends it.
 */

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function until(predicate, label, ms = 2_000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > ms) throw new Error(`timed out waiting for ${label}`);
    await sleep(2);
  }
}

/**
 * A fake guard process. `mode` decides what it does with a kill request: "obey" ends the agent and
 * reports, "ignore" does nothing (hung guard). Killing the guard itself is recorded with whether
 * the agent was still alive at that moment, which must never be true.
 */
function fakeWorld({ mode = "obey", fallback = "gone", agentPid = 7_001, autoSpawn = true, stdinEof = "ignore", authorize = true } = {}) {
  /** `sent` holds kill requests; `control` the handshake (`start`, `open`). */
  const world = { agentAlive: false, guardKills: [], unsafeGuardKills: 0, sent: [], control: [], fallbackCalls: [], contexts: [], fallback };
  const guard = new EventEmitter();
  guard.pid = 6_001;
  guard.connected = true;
  guard.stdin = new PassThrough();
  guard.stdout = new PassThrough();
  guard.stderr = new PassThrough();
  guard.exited = false;
  guard.exitNow = (code = 0, signal = null) => {
    if (guard.exited) return;
    guard.exited = true;
    guard.connected = false;
    guard.emit("exit", code, signal);
  };
  guard.reportExit = (code = null, signal = "SIGTERM") => {
    world.agentAlive = false;
    guard.emit("message", { t: "exit", code, signal });
  };
  guard.send = (message, callback) => {
    if (!guard.connected) throw new Error("channel closed");
    if (message.t === "start" || message.t === "open") {
      world.control.push(message);
      callback?.(null);
      return;
    }
    world.sent.push(message);
    callback?.(null);
    if (message.t === "kill" && mode === "obey") {
      queueMicrotask(() => {
        guard.reportExit(null, message.signal);
        guard.exitNow(0);
      });
    }
  };
  guard.kill = (signal = "SIGTERM") => {
    world.guardKills.push(signal);
    if (world.agentAlive) world.unsafeGuardKills += 1;
    queueMicrotask(() => guard.exitNow(null, signal));
    return true;
  };
  guard.stdin.on("finish", () => {
    if (stdinEof === "obey") {
      guard.reportExit(0, null);
      guard.exitNow(0);
    }
  });
  world.guard = guard;
  world.spawnAgent = () => {
    world.agentAlive = true;
    guard.emit("message", { t: "spawned", pid: agentPid, rss: 1234 });
  };
  world.hooks = { agent: [], settled: 0, unresolved: 0 };
  world.make = (options = {}) => {
    const proc = new GuardedProcess({
      guard,
      controlMs: 20,
      lingerMs: 20,
      terminateAgent: async (agent, context) => {
        world.fallbackCalls.push(agent);
        world.contexts.push(context);
        await sleep(5);
        const outcome = typeof world.fallback === "function" ? world.fallback(agent) : world.fallback;
        if (outcome === "gone") world.agentAlive = false;
        return outcome;
      },
      hooks: {
        agent: (agent) => world.hooks.agent.push(agent),
        settled: () => {
          world.hooks.settled += 1;
        },
        unresolved: () => {
          world.hooks.unresolved += 1;
        },
      },
      ...options,
    });
    world.proc = proc;
    if (authorize) proc.start("0123456789abcdef0123456789abcdef");
    if (autoSpawn) world.spawnAgent();
    return proc;
  };
  return world;
}

function exitOf(proc) {
  return new Promise((resolveExit) => proc.once("exit", (code, signal) => resolveExit({ code, signal })));
}

test("exit is reported only after the guard reported its agent's exit and the guard itself exited", async () => {
  const world = fakeWorld();
  const proc = world.make();
  const exits = [];
  proc.on("exit", (...args) => exits.push(args));
  assert.deepEqual(proc.agent, { pid: 7_001, at: proc.agent.at });
  assert.equal(world.hooks.agent.length, 1, "the agent PID is handed to the owner for its record");
  world.guard.reportExit(3, null);
  assert.equal(exits.length, 0, "the guard has not exited yet");
  world.guard.exitNow(0);
  assert.deepEqual(exits, [[3, null]]);
  assert.equal(proc.exitCode, 3);
  assert.equal(world.hooks.settled, 1);
});

test("a guard that exits without reporting is not an agent exit: it is a lost connection, then DeskPet ends the agent", async () => {
  const world = fakeWorld({ fallback: "gone" });
  const proc = world.make();
  const errors = [];
  proc.on("error", (error) => errors.push(error));
  const exited = exitOf(proc);
  // The guard crashes or is killed by someone else while its agent keeps running.
  world.guard.exitNow(1);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].transportError, true);
  assert.equal(proc.exitCode, null, "no exit yet: the agent may still be running");
  await exited;
  assert.deepEqual(world.fallbackCalls.map((agent) => agent.pid), [7_001]);
  assert.equal(world.agentAlive, false);
  assert.equal(world.unsafeGuardKills, 0);
});

test("if DeskPet cannot confirm the agent stopped, no exit is reported and the process stays unresolved", async () => {
  const world = fakeWorld({ fallback: "unconfirmed" });
  const proc = world.make();
  proc.on("error", () => {});
  let exited = false;
  proc.on("exit", () => {
    exited = true;
  });
  world.guard.exitNow(1);
  await until(() => proc.unresolved, "unresolved");
  assert.equal(exited, false);
  assert.equal(world.hooks.unresolved, 1);
  assert.equal(world.hooks.settled, 0, "the owner keeps its record");
  // A later stop request (retryUnresolved, quit) tries again.
  world.fallback = "gone";
  proc.kill();
  await until(() => exited, "exit after retry");
  assert.equal(proc.unresolved, false);
  assert.equal(world.fallbackCalls.length, 2);
});

test("kill() asks the guard to end its agent and never terminates the guard while the agent may be alive", async () => {
  const world = fakeWorld({ mode: "obey" });
  const proc = world.make();
  const exited = exitOf(proc);
  assert.equal(proc.kill("SIGTERM"), true);
  assert.deepEqual(world.sent, [{ t: "kill", signal: "SIGTERM" }]);
  await exited;
  assert.deepEqual(world.guardKills, [], "the guard exited on its own after its agent");
  assert.equal(world.fallbackCalls.length, 0);
});

test("a guard that ignores the kill request: DeskPet ends the agent itself, then (and only then) the guard", async () => {
  const world = fakeWorld({ mode: "ignore", fallback: "gone" });
  const proc = world.make();
  const exited = exitOf(proc);
  proc.kill("SIGKILL");
  await exited;
  assert.equal(world.fallbackCalls.length, 1);
  assert.deepEqual(world.guardKills, ["SIGKILL"]);
  assert.equal(world.unsafeGuardKills, 0);
});

test("a hung guard whose agent cannot be confirmed stopped is left running (it still holds the agent), never killed", async () => {
  const world = fakeWorld({ mode: "ignore", fallback: "unconfirmed" });
  const proc = world.make();
  proc.kill();
  await until(() => proc.unresolved, "unresolved");
  await sleep(40);
  assert.deepEqual(world.guardKills, []);
  assert.equal(proc.exitCode, null);
});

test("repeated and concurrent kill() calls share one fallback", async () => {
  const world = fakeWorld({ mode: "ignore", fallback: "gone" });
  const proc = world.make();
  const exited = exitOf(proc);
  proc.kill();
  proc.kill("SIGKILL");
  proc.kill();
  await exited;
  assert.equal(world.fallbackCalls.length, 1);
  assert.equal(proc.kill(), false, "a settled process ignores further kills");
});

test("a closed control channel goes straight to the fallback", async () => {
  const world = fakeWorld({ mode: "obey", fallback: "gone" });
  const proc = world.make();
  world.guard.connected = false;
  const exited = exitOf(proc);
  proc.kill();
  await exited;
  assert.equal(world.sent.length, 0);
  assert.equal(world.fallbackCalls.length, 1);
});

test("a guard that dies before reporting its agent asks the owner to find the agent (no PID to trust)", async () => {
  const world = fakeWorld({ autoSpawn: false, fallback: "gone" });
  const proc = world.make();
  proc.on("error", () => {});
  const exited = exitOf(proc);
  world.guard.exitNow(1);
  await exited;
  assert.deepEqual(world.fallbackCalls, [null]);
});

test("an agent spawn error is reported as a launch failure, then as an exit", async () => {
  const world = fakeWorld({ autoSpawn: false });
  const proc = world.make();
  const errors = [];
  proc.on("error", (error) => errors.push(error));
  const exited = exitOf(proc);
  world.guard.emit("message", { t: "spawn-error", code: "ENOENT" });
  world.guard.exitNow(0);
  await exited;
  assert.equal(errors[0].code, "ENOENT");
  assert.equal(errors[0].transportError, true);
  assert.equal(world.fallbackCalls.length, 0);
});

test("a guard that never started (no PID) reports an error and counts as gone", async () => {
  const world = fakeWorld({ autoSpawn: false });
  world.guard.pid = undefined;
  const proc = world.make();
  const errors = [];
  proc.on("error", (error) => errors.push(error));
  world.guard.emit("error", Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }));
  assert.equal(errors[0].code, "ENOENT");
  assert.equal(proc.pid, null);
  assert.equal(processGone({ connection: { child: proc, exitSettled: false } }), true);
  proc.kill();
  assert.deepEqual(world.guardKills, []);
});

test("a guard that lingers after reporting its agent's exit is ended (safe: the agent is gone)", async () => {
  const world = fakeWorld();
  const proc = world.make();
  const exited = exitOf(proc);
  world.guard.reportExit(0, null);
  await exited;
  assert.deepEqual(world.guardKills, ["SIGKILL"]);
  assert.equal(world.unsafeGuardKills, 0);
});

test("malformed control messages are ignored", async () => {
  const world = fakeWorld({ autoSpawn: false });
  const proc = world.make();
  for (const message of [null, "x", { t: "spawned", pid: -1 }, { t: "spawned", pid: 1.5 }, { t: "unknown" }]) {
    world.guard.emit("message", message);
  }
  assert.equal(proc.agent, null);
  assert.equal(proc.exitCode, null);
});

// ---- Two-phase startup (Finding C) ----

test("before authorization no agent can exist: kill() ends the waiting guard itself, with no fallback", async () => {
  const world = fakeWorld({ authorize: false, autoSpawn: false });
  const proc = world.make();
  const exited = exitOf(proc);
  proc.kill();
  await exited;
  assert.deepEqual(world.guardKills, ["SIGKILL"]);
  assert.equal(world.unsafeGuardKills, 0);
  assert.equal(world.fallbackCalls.length, 0);
  assert.equal(proc.start("0123456789abcdef0123456789abcdef"), false, "a stopped guard is never authorized");
  assert.deepEqual(world.control, []);
});

test("a guard that exits before authorization is a confirmed end, not a lost agent", async () => {
  const world = fakeWorld({ authorize: false, autoSpawn: false });
  const proc = world.make();
  const errors = [];
  proc.on("error", (error) => errors.push(error));
  const exited = exitOf(proc);
  world.guard.exitNow(65);
  await exited;
  assert.deepEqual(errors, []);
  assert.equal(world.fallbackCalls.length, 0);
});

test("authorization and open are sent once each, open only after authorization", async () => {
  const world = fakeWorld({ authorize: false, autoSpawn: false });
  const proc = world.make();
  assert.equal(proc.open(), false, "nothing is relayed before the guard was authorized");
  assert.equal(proc.start("0123456789abcdef0123456789abcdef"), true);
  assert.equal(proc.start("0123456789abcdef0123456789abcdef"), false);
  assert.equal(proc.open(), true);
  assert.equal(proc.open(), false);
  assert.deepEqual(world.control.map((message) => message.t), ["start", "open"]);
  assert.ok(Number.isFinite(proc.authorizedAt));
});

test("a guard lost after authorization but before its report gives the fallback its proven window", async () => {
  const world = fakeWorld({ autoSpawn: false, fallback: "gone" });
  const proc = world.make();
  proc.on("error", () => {});
  const exited = exitOf(proc);
  world.guard.exitNow(1);
  await exited;
  assert.deepEqual(world.fallbackCalls, [null]);
  const [context] = world.contexts;
  assert.ok(Number.isFinite(context.authorizedAt) && Number.isFinite(context.guardExitAt));
  assert.ok(context.guardExitAt >= context.authorizedAt);
});

// ---- Every AcpConnection termination path, with a guarded child ----

const FAST = { graceMs: 30, killMs: 30, forceMs: 30 };

function guardedConnection(world, extra = {}) {
  let lost = 0;
  const connection = new AcpConnection({
    cwd: process.cwd(),
    spawnImpl: () => world.make(),
    timeoutMs: 1_000,
    stopTimings: FAST,
    onUnexpectedExit: () => {
      lost += 1;
    },
    ...extra,
  });
  connection.start();
  return { connection, lost: () => lost };
}

test("dispose(): stdin EOF, then a kill request; the agent's exit is confirmed before the guard ends", async () => {
  const world = fakeWorld({ mode: "obey" });
  const { connection } = guardedConnection(world);
  const pending = connection.request("session/prompt", {}).catch((error) => error);
  await connection.dispose();
  const error = await pending;
  assert.match(error.message, /disposed/);
  assert.equal(connection.allExited, true);
  assert.equal(world.agentAlive, false);
  assert.equal(world.unsafeGuardKills, 0);
  assert.ok(world.sent.some((message) => message.t === "kill"));
});

test("dispose() when the guard is hung and the agent cannot be confirmed stopped: bounded, and not reported gone", async () => {
  const world = fakeWorld({ mode: "ignore", fallback: "unconfirmed" });
  const { connection } = guardedConnection(world);
  const started = Date.now();
  await connection.dispose();
  assert.ok(Date.now() - started < 2_000, "dispose stays bounded");
  assert.equal(connection.allExited, false);
  assert.equal(processGone({ connection }), false, "the SessionManager keeps it tracked");
  assert.equal(world.unsafeGuardKills, 0);
  assert.deepEqual(world.guardKills, []);
});

test("releaseIdleProcess(): the idle agent is ended through its guard and the connection can start again", async () => {
  const world = fakeWorld({ mode: "obey" });
  const { connection, lost } = guardedConnection(world);
  await connection.releaseIdleProcess();
  assert.equal(connection.child, null);
  assert.equal(lost(), 0, "an intentional stop is not a disconnect");
  assert.equal(world.unsafeGuardKills, 0);
});

test("releaseIdleProcess() refuses to drop a process whose agent could not be confirmed stopped", async () => {
  const world = fakeWorld({ mode: "ignore", fallback: "unconfirmed" });
  const { connection } = guardedConnection(world);
  await assert.rejects(() => connection.releaseIdleProcess(), /still running/);
  assert.ok(connection.child, "the process is still referenced, not forgotten");
  assert.deepEqual(world.guardKills, []);
});

test("the child error path (guard lost mid-turn) fails the turn, reports the disconnect, and ends the agent", async () => {
  const world = fakeWorld({ mode: "ignore", fallback: "gone" });
  const { connection, lost } = guardedConnection(world);
  const turn = connection.request("session/prompt", {}).catch((error) => error);
  world.guard.exitNow(1);
  const error = await turn;
  assert.equal(error.transportError, true);
  assert.equal(lost(), 1);
  await until(() => connection.exitSettled, "confirmed exit");
  assert.equal(world.agentAlive, false);
});

test("a request timeout (terminateOnTimeout) sends a kill request to the guard, never a kill of the guard", async () => {
  const world = fakeWorld({ mode: "obey" });
  const { connection } = guardedConnection(world);
  const error = await connection.request("initialize", {}, 20).catch((failure) => failure);
  assert.match(error.message, /Timeout/);
  await until(() => connection.exitSettled, "exit");
  assert.deepEqual(world.sent, [{ t: "kill", signal: "SIGTERM" }]);
  assert.equal(world.unsafeGuardKills, 0);
});

test("a soft-timeout request (session/list) stops nothing", async () => {
  const world = fakeWorld({ mode: "obey" });
  const { connection } = guardedConnection(world);
  await connection.request("session/list", {}, 20, { terminateOnTimeout: false }).catch(() => {});
  await sleep(30);
  assert.deepEqual(world.sent, []);
  assert.equal(world.agentAlive, true);
  await connection.dispose();
});

test("reset() after a loss keeps an unconfirmed agent tracked as abandoned until its exit is confirmed", async () => {
  const world = fakeWorld({ mode: "ignore", fallback: "unconfirmed" });
  // The final dispose waits up to forceMs for the abandoned child; the retry below needs the
  // 20 ms control timeout plus the fallback, so leave room for coarse (~15.6 ms) Windows timers.
  const { connection } = guardedConnection(world, { stopTimings: { ...FAST, forceMs: 2_000 } });
  // stdout fails on DeskPet's side: the connection is lost, nothing is killed by that path itself.
  world.guard.stdout.emit("error", new Error("EPIPE"));
  assert.equal(connection.dead, true);
  assert.deepEqual(world.sent, []);
  const proc = world.proc;
  connection.reset();
  assert.equal(connection.child, null);
  assert.equal(connection.abandoned.size, 1);
  assert.equal(connection.allExited, false);
  assert.equal(processGone({ connection }), false);
  await until(() => proc.unresolved, "fallback ran and could not confirm");
  // A later dispose retries; this time the agent is confirmed gone.
  world.fallback = "gone";
  await connection.dispose();
  assert.equal(connection.abandoned.size, 0);
  assert.equal(connection.allExited, true);
  assert.equal(world.unsafeGuardKills, 0);
});

test("whenAllExited() waits for abandoned children too", async () => {
  const world = fakeWorld({ mode: "ignore", fallback: "unconfirmed" });
  const { connection } = guardedConnection(world);
  world.guard.stdout.emit("error", new Error("EPIPE"));
  connection.reset();
  let done = false;
  void connection.whenAllExited().then(() => {
    done = true;
  });
  await sleep(30);
  assert.equal(done, false);
  world.fallback = "gone";
  world.proc.kill();
  await until(() => done, "all exited");
});
