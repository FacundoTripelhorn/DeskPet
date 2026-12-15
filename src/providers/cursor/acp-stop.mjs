import { KillSignal } from "./guard-protocol.mjs";

/**
 * Bounded waits for an agent process to stop. A kill is a request; only an observed exit is a
 * result (a guarded child confirms its agent's exit asynchronously), and every wait has a limit.
 */

export const StopOutcome = Object.freeze({ EXITED: "exited", KILLED: "killed" });

/**
 * The child as `AcpConnection` drives it: a spawned process or a guarded one.
 * @typedef {import("node:events").EventEmitter & {
 *   pid?: number, exitCode: number | null, signalCode: string | null,
 *   stdin: import("node:stream").Writable | null, stdout: import("node:stream").Readable | null,
 *   stderr: import("node:stream").Readable | null, kill: (signal?: NodeJS.Signals) => unknown,
 * }} AgentChild
 * @typedef {typeof StopOutcome[keyof typeof StopOutcome]} StopOutcomeName
 * @typedef {{ killTimer: ReturnType<typeof setTimeout> | null, clearKillTimer: () => void }} KillTimerHost
 */

/** @param {AgentChild} child @param {NodeJS.Signals} [signal] */
export function killQuietly(child, signal) {
  try {
    child.kill(signal);
  } catch {
    // The process may already have exited; its exit is what callers wait for.
  }
}

/** @param {AgentChild} child */
export function endStdinQuietly(child) {
  try {
    child.stdin?.end();
  } catch {
    // The pipe may already be closed; the process is then already going away.
  }
}

/** Wait for `promise`, at most `ms`. @param {Promise<unknown>} promise @param {number} ms */
export async function boundedWait(promise, ms) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  await Promise.race([promise, new Promise((resolveWait) => {
    timer = setTimeout(resolveWait, ms);
  })]);
  clearTimeout(timer);
}

/**
 * Give the child `graceMs` to exit after stdin EOF, then ask it to stop.
 * @param {KillTimerHost} host @param {AgentChild} child @param {{ finished: Promise<unknown>, graceMs: number }} wait
 * @returns {Promise<StopOutcomeName>}
 */
export function graceThenKill(host, child, { finished, graceMs }) {
  return new Promise((resolveExit) => {
    host.killTimer = setTimeout(() => {
      host.killTimer = null;
      killQuietly(child);
      resolveExit(StopOutcome.KILLED);
    }, graceMs);
    void finished.then(() => {
      host.clearKillTimer();
      resolveExit(StopOutcome.EXITED);
    });
  });
}

/**
 * After a kill: force-kill after `killMs`, and stop waiting after `killMs + forceMs`.
 * @param {AgentChild} child @param {Promise<unknown>} finished @param {{ killMs: number, forceMs: number }} timings
 */
export async function forceStop(child, finished, { killMs, forceMs }) {
  const killer = setTimeout(() => killQuietly(child, KillSignal.KILL), killMs);
  try {
    await boundedWait(finished, killMs + forceMs);
  } finally {
    clearTimeout(killer);
  }
}

/**
 * Kill a dropped child; keep it in `abandoned` until its exit is seen.
 * @param {Set<AgentChild>} abandoned @param {AgentChild} dropped
 */
export function abandonChild(abandoned, dropped) {
  let exitedNow = false;
  const onExit = () => {
    exitedNow = true;
    abandoned.delete(dropped);
  };
  dropped.once("exit", onExit);
  killQuietly(dropped, KillSignal.KILL);
  if (!exitedNow && dropped.pid != null && dropped.exitCode == null && dropped.signalCode == null) abandoned.add(dropped);
  else dropped.removeListener("exit", onExit);
}

/** Ask every abandoned child to stop again and wait (bounded) for the confirmed exits. @param {Set<AgentChild>} abandoned @param {number} forceMs */
export async function stopAbandoned(abandoned, forceMs) {
  if (abandoned.size === 0) return;
  const exits = [...abandoned].map((dropped) => {
    const exited = new Promise((resolveExit) => dropped.once("exit", resolveExit));
    killQuietly(dropped, KillSignal.KILL);
    return exited;
  });
  await boundedWait(Promise.all(exits), forceMs);
}
