// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
/**
 * Agent lifetime guard. DeskPet starts this script as a small Node process, and the
 * script starts `agent acp`. It never parses ACP: stdin, stdout and stderr are relayed byte for
 * byte. Its only job is that the agent does not outlive DeskPet.
 *
 * Startup is a two-phase handshake on the IPC control channel, so no agent exists before DeskPet
 * owns it durably, and no agent sees ACP traffic before its own PID is durably recorded:
 *
 * 1. Waiting. The guard starts nothing. DeskPet records the guard (PID, time, token) in its ledger
 *    and then sends `{ t: "start", token }`. A wrong token is a usage error. If DeskPet disappears
 *    (IPC disconnect, stdin EOF or error, DeskPet's PID gone), asks it to stop, or does not
 *    authorize within the start timeout, the guard exits without ever starting the agent.
 * 2. Started. The guard starts the agent and reports `{ t: "spawned", pid }`. DeskPet's stdin bytes
 *    are held until DeskPet has recorded that PID and sends `{ t: "open" }`; only then are they
 *    relayed (in order, nothing dropped). An agent whose PID was never recorded has therefore never
 *    received a request, so it cannot hold a Cursor session.
 *
 * Once started, the guard ends its agent, through the handle it holds (never by PID), when:
 * - DeskPet asks on the control channel (`{ t: "kill", signal }`);
 * - the control channel disconnects (DeskPet exited, crashed, or was killed: the OS closes a dead
 *   process's pipe handles);
 * - stdin reaches EOF and the agent has not exited within the grace period (the real agent ignores
 *   stdin EOF; docs/design.md, "What Cursor's ACP does");
 * - DeskPet's PID is no longer running (a backstop; a reused PID can hide a dead parent, so the
 *   pipes are the primary signal);
 * - `open` does not arrive within the open timeout;
 * - the guard itself receives a termination signal or hits an unexpected error.
 *
 * The guard exits only after it saw its agent exit, and reports that exit on the control channel
 * first. DeskPet treats a guard that exits without that report as "agent state unknown", never as
 * a confirmed agent exit. Killing the guard process itself (TerminateProcess, SIGKILL) cannot be
 * intercepted: the agent then survives, which is why DeskPet keeps its own ledger and fallback.
 *
 * argv: --deskpet-guard=<token> --parent=<pid> --spec=<base64 JSON {command, args, graceMs,
 * stripRunAsNode, startTimeoutMs, openTimeoutMs}>. The token makes this process identifiable by its
 * command line (process-identity.mjs) and authorizes the start.
 */
import { spawn } from "node:child_process";
import { GuardMessage, KillSignal, SPAWN_FAILED, parseGuardCommand } from "./guard-protocol.mjs";

const DEFAULT_GRACE_MS = 5_000;
const DEFAULT_START_TIMEOUT_MS = 30_000;
const DEFAULT_OPEN_TIMEOUT_MS = 120_000;
const ESCALATE_MS = 3_000;
const PARENT_POLL_MS = 1_000;
const FLUSH_MS = 1_000;
const FATAL_EXIT_MS = 10_000;
/** Command-line or authorization error: nothing was started. */
export const EXIT_USAGE = 64;
/** DeskPet went away, asked it to stop, or never authorized the start: nothing was started. */
export const EXIT_NOT_STARTED = 65;
/** Held stdin bytes before `open`; DeskPet only writes a handshake request in that time. */
const MAX_HELD_BYTES = 8 * 1024 * 1024;

function duration(value, fallback) {
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function parseArgs(argv) {
  const values = {};
  for (const arg of argv) {
    const match = /^--(deskpet-guard|parent|spec)=(.*)$/s.exec(arg);
    if (match) values[match[1]] = match[2];
  }
  const token = values["deskpet-guard"] ?? "";
  if (!/^[a-f0-9]{32}$/.test(token)) return null;
  const parent = Number(values.parent);
  if (!Number.isSafeInteger(parent) || parent <= 0) return null;
  let spec;
  try {
    spec = JSON.parse(Buffer.from(values.spec ?? "", "base64").toString("utf8"));
  } catch {
    return null;
  }
  if (!spec || typeof spec.command !== "string" || !spec.command || !Array.isArray(spec.args)) return null;
  if (!spec.args.every((arg) => typeof arg === "string")) return null;
  return {
    token,
    parent,
    command: spec.command,
    args: spec.args,
    graceMs: duration(spec.graceMs, DEFAULT_GRACE_MS),
    startTimeoutMs: duration(spec.startTimeoutMs, DEFAULT_START_TIMEOUT_MS),
    openTimeoutMs: duration(spec.openTimeoutMs, DEFAULT_OPEN_TIMEOUT_MS),
    stripRunAsNode: spec.stripRunAsNode === true,
  };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  // Without a control channel DeskPet could neither authorize the start nor tell a guard exit from
  // an agent exit.
  if (!options || typeof process.send !== "function") {
    process.exitCode = EXIT_USAGE;
    return;
  }

  const env = { ...process.env };
  for (const key of ["NODE_CHANNEL_FD", "NODE_CHANNEL_SERIALIZATION_MODE", "NODE_UNIQUE_ID"]) delete env[key];
  if (options.stripRunAsNode) delete env.ELECTRON_RUN_AS_NODE;

  /** "waiting" → "started" (agent spawned, stdin held) → "open" (stdin relayed). */
  let phase = "waiting";
  let agent = null;
  let agentExit = null;
  let finishing = false;
  let escalateTimer = null;
  let graceTimer = null;
  let openTimer = null;
  let stdinEnded = false;
  let held = [];
  let heldBytes = 0;

  const send = (message, callback = () => {}) => {
    try {
      process.send(message, (error) => callback(error));
    } catch (error) {
      callback(error);
    }
  };

  const exitNow = () => process.exit(0);

  /** Before the start: leave without ever having started anything. */
  const abandon = (code = EXIT_NOT_STARTED) => {
    if (phase !== "waiting") return;
    phase = "abandoned";
    process.exit(code);
  };

  /** Report the agent's exit, then exit. Called once, only after the agent is known to be gone. */
  const finish = () => {
    if (finishing) return;
    finishing = true;
    clearTimeout(escalateTimer);
    clearTimeout(graceTimer);
    clearTimeout(openTimer);
    const report = agentExit.spawnError
      ? { t: GuardMessage.SPAWN_ERROR, code: agentExit.spawnError }
      : { t: GuardMessage.EXIT, code: agentExit.code, signal: agentExit.signal };
    const flushed = new Promise((resolveFlush) => {
      const timer = setTimeout(resolveFlush, FLUSH_MS);
      try {
        process.stdout.end(() => {
          clearTimeout(timer);
          resolveFlush();
        });
      } catch {
        clearTimeout(timer);
        resolveFlush();
      }
    });
    void flushed.then(() => send(report, exitNow));
    // If the channel never answers, still exit: the agent is already gone.
    setTimeout(exitNow, FLUSH_MS * 3).unref();
  };

  /** End the agent (once started), or leave without starting it (while waiting). */
  const terminate = (signal) => {
    if (phase === "waiting") {
      abandon();
      return;
    }
    if (agentExit || !agent?.pid) return;
    try {
      agent.kill(signal);
    } catch {
      // The agent may have exited between the check and the call.
    }
    if (signal !== KillSignal.KILL && !escalateTimer) {
      escalateTimer = setTimeout(() => {
        escalateTimer = null;
        if (agentExit) return;
        try {
          agent.kill(KillSignal.KILL);
        } catch {
          // Already gone.
        }
      }, ESCALATE_MS);
    }
  };

  const armGrace = () => {
    // DeskPet stopped writing: give the agent the same grace `AcpConnection.dispose()` gives it.
    if (graceTimer || agentExit || !agent) return;
    graceTimer = setTimeout(() => terminate(KillSignal.TERM), options.graceMs);
  };

  /** Byte-for-byte relay of DeskPet's stdin, with backpressure; only once `open`. */
  const forward = (chunk) => {
    if (agentExit) return;
    try {
      if (!agent.stdin.write(chunk)) {
        process.stdin.pause();
        agent.stdin.once("drain", () => process.stdin.resume());
      }
    } catch {
      // The agent's stdin closed; its exit is reported separately.
    }
  };

  const open = () => {
    if (phase !== "started") return;
    phase = "open";
    clearTimeout(openTimer);
    const pending = held;
    held = [];
    heldBytes = 0;
    for (const chunk of pending) forward(chunk);
    if (stdinEnded) {
      try {
        agent.stdin.end();
      } catch {
        // Already closed.
      }
      armGrace();
    }
  };

  // Read stdin from the start, so EOF is seen in every phase; bytes are held until `open`.
  process.stdin.on("data", (chunk) => {
    if (phase === "open") {
      forward(chunk);
      return;
    }
    if (phase !== "waiting" && phase !== "started") return;
    held.push(chunk);
    heldBytes += chunk.length;
    if (heldBytes > MAX_HELD_BYTES) terminate(KillSignal.KILL);
  });
  process.stdin.on("end", () => {
    stdinEnded = true;
    if (phase === "waiting") {
      abandon();
      return;
    }
    if (phase !== "open") return;
    try {
      agent.stdin.end();
    } catch {
      // Already closed.
    }
    armGrace();
  });
  // A read or write error on DeskPet's side of the pipes means DeskPet is gone.
  process.stdin.on("error", () => terminate(KillSignal.KILL));
  process.stdout.on("error", () => terminate(KillSignal.KILL));
  process.stderr.on("error", () => {});

  const start = () => {
    phase = "started";
    clearTimeout(startTimer);
    try {
      agent = spawn(options.command, options.args, {
        cwd: process.cwd(),
        env,
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      agentExit = { spawnError: typeof error?.code === "string" ? error.code : SPAWN_FAILED };
      finish();
      return;
    }

    if (agent.pid) send({ t: GuardMessage.SPAWNED, pid: agent.pid, rss: process.memoryUsage().rss });

    agent.on("error", (error) => {
      // Only a failed spawn ends the guard here; a failed kill keeps waiting for the exit.
      if (agent.pid || agentExit) return;
      agentExit = { spawnError: typeof error?.code === "string" ? error.code : SPAWN_FAILED };
      finish();
    });

    let stdoutEnded = !agent.stdout;
    let exited = false;
    const maybeFinish = () => {
      if (exited && stdoutEnded) finish();
    };
    agent.stdout?.once("end", () => {
      stdoutEnded = true;
      maybeFinish();
    });
    agent.once("exit", (code, signal) => {
      agentExit = { code, signal };
      exited = true;
      // A command the agent started may still hold its stdout open; do not wait for it forever.
      setTimeout(() => {
        stdoutEnded = true;
        maybeFinish();
      }, FLUSH_MS).unref();
      maybeFinish();
    });

    agent.stdin.on("error", () => {});
    agent.stdout?.on("error", () => {});
    agent.stderr?.on("error", () => {});
    agent.stdout?.pipe(process.stdout, { end: false });
    agent.stderr?.pipe(process.stderr);

    // DeskPet must record the agent's PID and open the relay; otherwise the agent is ended.
    openTimer = setTimeout(() => {
      if (phase === "started") terminate(KillSignal.KILL);
    }, options.openTimeoutMs);
    if (stdinEnded) armGrace();
  };

  const startTimer = setTimeout(() => abandon(), options.startTimeoutMs);

  process.on("disconnect", () => terminate(KillSignal.KILL));
  process.on("message", (raw) => {
    const message = parseGuardCommand(raw);
    if (!message) return;
    if (message.t === GuardMessage.START) {
      if (phase !== "waiting") return;
      // Only the DeskPet that recorded this guard knows its token.
      if (message.token !== options.token) {
        abandon(EXIT_USAGE);
        return;
      }
      start();
      return;
    }
    if (message.t === GuardMessage.OPEN) open();
    else terminate(message.signal);
  });

  const poll = setInterval(() => {
    try {
      process.kill(options.parent, 0);
    } catch (error) {
      if (error?.code === "ESRCH") terminate(KillSignal.KILL);
    }
  }, PARENT_POLL_MS);
  poll.unref();

  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    try {
      process.on(signal, () => terminate(KillSignal.KILL));
    } catch {
      // Not every signal can be listened for on every platform.
    }
  }
  process.on("uncaughtException", () => {
    if (phase === "waiting") {
      abandon();
      return;
    }
    terminate(KillSignal.KILL);
    setTimeout(() => process.exit(70), FATAL_EXIT_MS).unref();
  });
}

main();
