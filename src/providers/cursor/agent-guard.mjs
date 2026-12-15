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
 * The command line is described in guard-options.mjs: its token makes this process identifiable
 * (process-identity.mjs) and authorizes the start. The state machine is in guard-runner.mjs.
 */
import { KillSignal, parseGuardCommand } from "./guard-protocol.mjs";
import { agentEnv, parseGuardArgs } from "./guard-options.mjs";
import { EXIT_NOT_STARTED, EXIT_USAGE, GuardRunner } from "./guard-runner.mjs";

export { EXIT_NOT_STARTED, EXIT_USAGE };

const PARENT_POLL_MS = 1_000;
const TERMINATION_SIGNALS = Object.freeze(["SIGTERM", "SIGINT", "SIGHUP"]);

/** @param {GuardRunner} runner */
function watchPipes(runner) {
  process.stdin.on("data", (chunk) => runner.onStdinData(chunk));
  process.stdin.on("end", () => runner.onStdinEnd());
  // A read or write error on DeskPet's side of the pipes means DeskPet is gone.
  process.stdin.on("error", () => runner.terminate(KillSignal.KILL));
  process.stdout.on("error", () => runner.terminate(KillSignal.KILL));
  // Nothing reads the guard's stderr once DeskPet is gone; the pipes above already tell.
  process.stderr.on("error", () => {});
}

/** @param {GuardRunner} runner */
function watchParent(runner) {
  process.on("disconnect", () => runner.terminate(KillSignal.KILL));
  process.on("message", (raw) => {
    const message = parseGuardCommand(raw);
    if (message) runner.onCommand(message);
  });
  setInterval(() => runner.checkParent(), PARENT_POLL_MS).unref();
  for (const signal of TERMINATION_SIGNALS) {
    try {
      process.on(signal, () => runner.terminate(KillSignal.KILL));
    } catch {
      // Not every signal can be listened for on every platform; the pipes still end the agent.
    }
  }
  process.on("uncaughtException", () => runner.onFatal());
}

function main() {
  const options = parseGuardArgs(process.argv.slice(2));
  // Without a control channel DeskPet could neither authorize the start nor tell a guard exit from
  // an agent exit.
  if (!options || typeof process.send !== "function") {
    process.exitCode = EXIT_USAGE;
    return;
  }
  const runner = new GuardRunner(options, agentEnv(process.env, options.stripRunAsNode));
  watchPipes(runner);
  watchParent(runner);
}

main();
