/**
 * Agent lifetime guard (Issue #52). DeskPet starts this script as a small Node process, and the
 * script starts `agent acp`. It never parses ACP: stdin, stdout and stderr are relayed byte for
 * byte. Its only job is that the agent does not outlive DeskPet.
 *
 * The guard ends its agent, through the handle it holds (never by PID), when:
 * - DeskPet asks on the control channel (`{ t: "kill", signal }`);
 * - the control channel disconnects (DeskPet exited, crashed, or was killed: the OS closes a dead
 *   process's pipe handles);
 * - stdin reaches EOF and the agent has not exited within the grace period (the real agent ignores
 *   stdin EOF, TECHNICAL_SPIKE.md Q5);
 * - DeskPet's PID is no longer running (a backstop; a reused PID can hide a dead parent, so the
 *   pipes are the primary signal);
 * - the guard itself receives a termination signal or hits an unexpected error.
 *
 * The guard exits only after it saw its agent exit, and reports that exit on the control channel
 * first. DeskPet treats a guard that exits without that report as "agent state unknown", never as
 * a confirmed agent exit. Killing the guard process itself (TerminateProcess, SIGKILL) cannot be
 * intercepted: the agent then survives, which is why DeskPet keeps its own ledger and fallback.
 *
 * argv: --deskpet-guard=<token> --parent=<pid> --spec=<base64 JSON {command, args, graceMs, stripRunAsNode}>
 * The token makes this process identifiable by its command line (process-identity.mjs).
 */
import { spawn } from "node:child_process";

const DEFAULT_GRACE_MS = 5_000;
const ESCALATE_MS = 3_000;
const PARENT_POLL_MS = 1_000;
const FLUSH_MS = 1_000;
const FATAL_EXIT_MS = 10_000;
/** Command-line usage error: nothing was started. */
const EXIT_USAGE = 64;

function parseArgs(argv) {
  const values = {};
  for (const arg of argv) {
    const match = /^--(deskpet-guard|parent|spec)=(.*)$/s.exec(arg);
    if (match) values[match[1]] = match[2];
  }
  if (!/^[a-f0-9]{32}$/.test(values["deskpet-guard"] ?? "")) return null;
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
  const graceMs = Number.isFinite(spec.graceMs) && spec.graceMs >= 0 ? spec.graceMs : DEFAULT_GRACE_MS;
  return { parent, command: spec.command, args: spec.args, graceMs, stripRunAsNode: spec.stripRunAsNode === true };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  // Without a control channel DeskPet could not tell a guard exit from an agent exit.
  if (!options || typeof process.send !== "function") {
    process.exitCode = EXIT_USAGE;
    return;
  }

  const env = { ...process.env };
  for (const key of ["NODE_CHANNEL_FD", "NODE_CHANNEL_SERIALIZATION_MODE", "NODE_UNIQUE_ID"]) delete env[key];
  if (options.stripRunAsNode) delete env.ELECTRON_RUN_AS_NODE;

  let agent = null;
  let agentExit = null;
  let finishing = false;
  let escalateTimer = null;
  let graceTimer = null;

  const send = (message, callback = () => {}) => {
    try {
      process.send(message, (error) => callback(error));
    } catch (error) {
      callback(error);
    }
  };

  const exitNow = () => process.exit(0);

  /** Report the agent's exit, then exit. Called once, only after the agent is known to be gone. */
  const finish = () => {
    if (finishing) return;
    finishing = true;
    clearTimeout(escalateTimer);
    clearTimeout(graceTimer);
    const report = agentExit.spawnError
      ? { t: "spawn-error", code: agentExit.spawnError }
      : { t: "exit", code: agentExit.code, signal: agentExit.signal };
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

  const terminate = (signal) => {
    if (agentExit || !agent?.pid) return;
    try {
      agent.kill(signal);
    } catch {
      // The agent may have exited between the check and the call.
    }
    if (signal !== "SIGKILL" && !escalateTimer) {
      escalateTimer = setTimeout(() => {
        escalateTimer = null;
        if (agentExit) return;
        try {
          agent.kill("SIGKILL");
        } catch {
          // Already gone.
        }
      }, ESCALATE_MS);
    }
  };

  try {
    agent = spawn(options.command, options.args, {
      cwd: process.cwd(),
      env,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (error) {
    agentExit = { spawnError: typeof error?.code === "string" ? error.code : "spawn-failed" };
    finish();
    return;
  }

  if (agent.pid) send({ t: "spawned", pid: agent.pid, rss: process.memoryUsage().rss });

  agent.on("error", (error) => {
    // Only a failed spawn ends the guard here; a failed kill keeps waiting for the exit.
    if (agent.pid || agentExit) return;
    agentExit = { spawnError: typeof error?.code === "string" ? error.code : "spawn-failed" };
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

  // Byte-for-byte relay. `pipe` forwards stdin EOF to the agent.
  agent.stdin.on("error", () => {});
  agent.stdout?.on("error", () => {});
  agent.stderr?.on("error", () => {});
  process.stdin.pipe(agent.stdin);
  agent.stdout?.pipe(process.stdout, { end: false });
  agent.stderr?.pipe(process.stderr);

  process.stdin.on("end", () => {
    // DeskPet stopped writing: give the agent the same grace `AcpConnection.dispose()` gives it.
    if (graceTimer || agentExit) return;
    graceTimer = setTimeout(() => terminate("SIGTERM"), options.graceMs);
  });
  // A read or write error on DeskPet's side of the pipes means DeskPet is gone.
  process.stdin.on("error", () => terminate("SIGKILL"));
  process.stdout.on("error", () => terminate("SIGKILL"));
  process.stderr.on("error", () => {});

  process.on("disconnect", () => terminate("SIGKILL"));
  process.on("message", (message) => {
    if (message?.t === "kill") terminate(message.signal === "SIGKILL" ? "SIGKILL" : "SIGTERM");
  });

  const poll = setInterval(() => {
    try {
      process.kill(options.parent, 0);
    } catch (error) {
      if (error?.code === "ESRCH") terminate("SIGKILL");
    }
  }, PARENT_POLL_MS);
  poll.unref();

  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    try {
      process.on(signal, () => terminate("SIGKILL"));
    } catch {
      // Not every signal can be listened for on every platform.
    }
  }
  process.on("uncaughtException", () => {
    terminate("SIGKILL");
    setTimeout(() => process.exit(70), FATAL_EXIT_MS).unref();
  });
}

main();
