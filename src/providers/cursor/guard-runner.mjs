import { spawn } from "node:child_process";
import { GuardMessage, KillSignal, SPAWN_FAILED } from "./guard-protocol.mjs";
import { errorCode } from "./process-facts.mjs";

/**
 * The guard's state machine (agent-guard.mjs explains the handshake and when the agent is ended):
 * "waiting" → "started" (agent spawned, stdin held) → "open" (stdin relayed). Every method runs on
 * one event loop in the guard process; the agent is ended only through the handle held here.
 */

export const Phase = Object.freeze({ WAITING: "waiting", STARTED: "started", OPEN: "open", ABANDONED: "abandoned" });
/** Command-line or authorization error: nothing was started. */
export const EXIT_USAGE = 64;
/** DeskPet went away, asked it to stop, or never authorized the start: nothing was started. */
export const EXIT_NOT_STARTED = 65;
/** An unexpected error after the start, once the agent had time to exit. */
export const EXIT_FATAL = 70;
const EXIT_OK = 0;
const ESCALATE_MS = 3_000;
const FLUSH_MS = 1_000;
const FATAL_EXIT_MS = 10_000;
/** Held stdin bytes before `open`; DeskPet only writes a handshake request in that time. */
const MAX_HELD_BYTES = 8 * 1024 * 1024;
const NO_SUCH_PROCESS = "ESRCH";

/**
 * @typedef {typeof Phase[keyof typeof Phase]} PhaseName
 * @typedef {import("./guard-options.mjs").GuardOptions} GuardOptions
 * @typedef {import("./guard-protocol.mjs").KillSignalName} KillSignalName
 * @typedef {import("./guard-protocol.mjs").GuardReport} GuardReport
 * @typedef {import("node:child_process").ChildProcessWithoutNullStreams} AgentProcess
 * @typedef {{ spawnError: string } | { code: number | null, signal: NodeJS.Signals | null }} AgentOutcome
 * @typedef {ReturnType<typeof setTimeout>} Timer
 * @typedef {Buffer | string} Chunk Stdin delivers Buffers: no encoding is ever set on it.
 */

/** @param {unknown} error */
function spawnErrorCode(error) {
  const code = errorCode(error);
  return typeof code === "string" ? code : SPAWN_FAILED;
}

/** @param {GuardReport} message @param {(error: unknown) => void} [callback] */
function sendReport(message, callback = () => {}) {
  try {
    process.send?.(message, (/** @type {unknown} */ error) => callback(error));
  } catch (error) {
    callback(error);
  }
}

function exitNow() {
  process.exit(EXIT_OK);
}

/** Resolves once the guard's stdout is flushed, or after FLUSH_MS. */
function flushStdout() {
  return new Promise((resolveFlush) => {
    const timer = setTimeout(resolveFlush, FLUSH_MS);
    const done = () => {
      clearTimeout(timer);
      resolveFlush(undefined);
    };
    try {
      process.stdout.end(done);
    } catch {
      // stdout is already closed: nothing is left to flush.
      done();
    }
  });
}

/** @param {() => void} close */
function closeQuietly(close) {
  try {
    close();
  } catch {
    // Already closed or already gone; the agent's exit is reported separately.
  }
}

export class GuardRunner {
  /** @param {GuardOptions} options @param {NodeJS.ProcessEnv} env */
  constructor(options, env) {
    this.options = options;
    this.env = env;
    /** @type {PhaseName} */
    this.phase = Phase.WAITING;
    /** @type {AgentProcess | null} */
    this.agent = null;
    /** @type {AgentOutcome | null} */
    this.agentExit = null;
    this.finishing = false;
    /** @type {Timer | undefined} */
    this.escalateTimer = undefined;
    /** @type {Timer | undefined} */
    this.graceTimer = undefined;
    /** @type {Timer | undefined} */
    this.openTimer = undefined;
    this.stdinEnded = false;
    /** @type {Chunk[]} */
    this.held = [];
    this.heldBytes = 0;
    this.startTimer = setTimeout(() => this.abandon(), options.startTimeoutMs);
  }

  /** Before the start: leave without ever having started anything. */
  abandon(code = EXIT_NOT_STARTED) {
    if (this.phase !== Phase.WAITING) return;
    this.phase = Phase.ABANDONED;
    process.exit(code);
  }

  /** Report the agent's exit, then exit. Called once, only after the agent is known to be gone. */
  finish() {
    const outcome = this.agentExit;
    if (this.finishing || !outcome) return;
    this.finishing = true;
    clearTimeout(this.escalateTimer);
    clearTimeout(this.graceTimer);
    clearTimeout(this.openTimer);
    /** @type {GuardReport} */
    const report = "spawnError" in outcome
      ? { t: GuardMessage.SPAWN_ERROR, code: outcome.spawnError }
      : { t: GuardMessage.EXIT, code: outcome.code, signal: outcome.signal };
    void flushStdout().then(() => sendReport(report, exitNow));
    // If the channel never answers, still exit: the agent is already gone.
    setTimeout(exitNow, FLUSH_MS * 3).unref();
  }

  /** End the agent (once started), or leave without starting it (while waiting). @param {KillSignalName} signal */
  terminate(signal) {
    if (this.phase === Phase.WAITING) {
      this.abandon();
      return;
    }
    const agent = this.agent;
    if (this.agentExit || !agent?.pid) return;
    closeQuietly(() => agent.kill(signal));
    if (signal === KillSignal.KILL || this.escalateTimer) return;
    this.escalateTimer = setTimeout(() => {
      this.escalateTimer = undefined;
      if (!this.agentExit) closeQuietly(() => agent.kill(KillSignal.KILL));
    }, ESCALATE_MS);
  }

  /** DeskPet stopped writing: give the agent the same grace `AcpConnection.dispose()` gives it. */
  armGrace() {
    if (this.graceTimer || this.agentExit || !this.agent) return;
    this.graceTimer = setTimeout(() => this.terminate(KillSignal.TERM), this.options.graceMs);
  }

  /** Byte-for-byte relay of DeskPet's stdin, with backpressure; only once `open`. @param {Chunk} chunk */
  forward(chunk) {
    const agent = this.agent;
    if (this.agentExit || !agent) return;
    closeQuietly(() => {
      if (agent.stdin.write(chunk)) return;
      process.stdin.pause();
      agent.stdin.once("drain", () => process.stdin.resume());
    });
  }

  endAgentStdin() {
    const agent = this.agent;
    if (agent) closeQuietly(() => agent.stdin.end());
    this.armGrace();
  }

  open() {
    if (this.phase !== Phase.STARTED) return;
    this.phase = Phase.OPEN;
    clearTimeout(this.openTimer);
    const pending = this.held;
    this.held = [];
    this.heldBytes = 0;
    for (const chunk of pending) this.forward(chunk);
    if (this.stdinEnded) this.endAgentStdin();
  }

  /** Stdin is read from the start, so EOF is seen in every phase; bytes are held until `open`. @param {Chunk} chunk */
  onStdinData(chunk) {
    if (this.phase === Phase.OPEN) {
      this.forward(chunk);
      return;
    }
    if (this.phase !== Phase.WAITING && this.phase !== Phase.STARTED) return;
    this.held.push(chunk);
    this.heldBytes += chunk.length;
    if (this.heldBytes > MAX_HELD_BYTES) this.terminate(KillSignal.KILL);
  }

  onStdinEnd() {
    this.stdinEnded = true;
    if (this.phase === Phase.WAITING) this.abandon();
    else if (this.phase === Phase.OPEN) this.endAgentStdin();
  }

  /** The token matched: start the agent and hold its stdin until `open`. */
  start() {
    this.phase = Phase.STARTED;
    clearTimeout(this.startTimer);
    let agent;
    try {
      agent = spawn(this.options.command, this.options.args, {
        cwd: process.cwd(), env: this.env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      this.agentExit = { spawnError: spawnErrorCode(error) };
      this.finish();
      return;
    }
    this.agent = agent;
    if (agent.pid) sendReport({ t: GuardMessage.SPAWNED, pid: agent.pid, rss: process.memoryUsage().rss });
    this.watch(agent);
    // DeskPet must record the agent's PID and open the relay; otherwise the agent is ended.
    this.openTimer = setTimeout(() => {
      if (this.phase === Phase.STARTED) this.terminate(KillSignal.KILL);
    }, this.options.openTimeoutMs);
    if (this.stdinEnded) this.armGrace();
  }

  /** @param {AgentProcess} agent */
  watch(agent) {
    agent.on("error", (error) => {
      // Only a failed spawn ends the guard here; a failed kill keeps waiting for the exit.
      if (agent.pid || this.agentExit) return;
      this.agentExit = { spawnError: spawnErrorCode(error) };
      this.finish();
    });
    let stdoutEnded = !agent.stdout;
    let exited = false;
    const maybeFinish = () => {
      if (exited && stdoutEnded) this.finish();
    };
    agent.stdout?.once("end", () => {
      stdoutEnded = true;
      maybeFinish();
    });
    agent.once("exit", (code, signal) => {
      this.agentExit = { code, signal };
      exited = true;
      // A command the agent started may still hold its stdout open; do not wait for it forever.
      setTimeout(() => {
        stdoutEnded = true;
        maybeFinish();
      }, FLUSH_MS).unref();
      maybeFinish();
    });
    this.relay(agent);
  }

  /** @param {AgentProcess} agent */
  relay(agent) {
    // Pipe errors on the agent's side show up as its exit, which is reported.
    agent.stdin.on("error", () => {});
    agent.stdout?.on("error", () => {});
    agent.stderr?.on("error", () => {});
    agent.stdout?.pipe(process.stdout, { end: false });
    agent.stderr?.pipe(process.stderr);
  }

  /** @param {import("./guard-protocol.mjs").GuardCommand} message */
  onCommand(message) {
    if (message.t === GuardMessage.START) {
      if (this.phase !== Phase.WAITING) return;
      // Only the DeskPet that recorded this guard knows its token.
      if (message.token === this.options.token) this.start();
      else this.abandon(EXIT_USAGE);
      return;
    }
    if (message.t === GuardMessage.OPEN) this.open();
    else this.terminate(message.signal);
  }

  /** A backstop: a reused PID can hide a dead parent, so the pipes are the primary signal. */
  checkParent() {
    try {
      process.kill(this.options.parent, 0);
    } catch (error) {
      if (errorCode(error) === NO_SUCH_PROCESS) this.terminate(KillSignal.KILL);
    }
  }

  onFatal() {
    if (this.phase === Phase.WAITING) {
      this.abandon();
      return;
    }
    this.terminate(KillSignal.KILL);
    setTimeout(() => process.exit(EXIT_FATAL), FATAL_EXIT_MS).unref();
  }
}
