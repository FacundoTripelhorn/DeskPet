/**
 * The agent guard's control channel: the messages DeskPet and the guard exchange over Node's IPC
 * channel (see agent-guard.mjs for the handshake), in one place for both sides. Messages that
 * arrive are untrusted until parsed here: anything malformed reads as null and is ignored.
 */

/** The `t` field of every control message. */
export const GuardMessage = Object.freeze({
  /** DeskPet → guard: start the agent (carries the guard's token). */
  START: "start",
  /** DeskPet → guard: the agent's PID is recorded; relay stdin from now on. */
  OPEN: "open",
  /** DeskPet → guard: end the agent. */
  KILL: "kill",
  /** Guard → DeskPet: the agent started (carries its PID). */
  SPAWNED: "spawned",
  /** Guard → DeskPet: the agent exited (its code and signal). */
  EXIT: "exit",
  /** Guard → DeskPet: the agent could not be started. */
  SPAWN_ERROR: "spawn-error",
});

/** The only two ways DeskPet asks for an agent to end. */
export const KillSignal = Object.freeze({ TERM: "SIGTERM", KILL: "SIGKILL" });

/** The code reported when a spawn failed without a string code of its own. */
export const SPAWN_FAILED = "spawn-failed";

/**
 * @typedef {typeof KillSignal[keyof typeof KillSignal]} KillSignalName
 * @typedef {{ t: typeof GuardMessage.SPAWNED, pid: number, rss: number | null }} SpawnedReport
 * @typedef {{ t: typeof GuardMessage.EXIT, code: number | null, signal: string | null }} ExitReport
 * @typedef {{ t: typeof GuardMessage.SPAWN_ERROR, code: string }} SpawnErrorReport
 * @typedef {SpawnedReport | ExitReport | SpawnErrorReport} GuardReport
 * @typedef {{ t: typeof GuardMessage.START, token: unknown }} StartCommand
 * @typedef {{ t: typeof GuardMessage.OPEN }} OpenCommand
 * @typedef {{ t: typeof GuardMessage.KILL, signal: KillSignalName }} KillCommand
 * @typedef {StartCommand | OpenCommand | KillCommand} GuardCommand
 *
 * DeskPet's side of a guarded agent (guarded-process.mjs):
 * @typedef {{ pid: number, at: number }} AgentRecord
 * @typedef {{ code: number | null, signal: string | null }} AgentExit
 * @typedef {{ authorizedAt: number | null, guardExitAt: number | null }} TerminateContext
 * @typedef {ReturnType<typeof setTimeout>} Timer
 * @typedef {{
 *   guard: import("node:child_process").ChildProcess,
 *   terminateAgent: (agent: AgentRecord | null, context: TerminateContext) => Promise<string>,
 *   hooks?: { agent?: (agent: AgentRecord) => void, settled?: () => void, unresolved?: () => void },
 *   now?: () => number,
 *   controlMs?: number,
 *   lingerMs?: number,
 *   setTimer?: (fn: () => void, ms: number) => Timer,
 *   clearTimer?: (timer: Timer) => void,
 * }} GuardedProcessOptions
 */

/**
 * @param {unknown} message
 * @returns {Record<string, unknown> | null}
 */
function fields(message) {
  return message !== null && typeof message === "object" && !Array.isArray(message)
    ? /** @type {Record<string, unknown>} */ (message)
    : null;
}

/**
 * Anything other than an explicit SIGKILL is the gentler SIGTERM.
 * @param {unknown} signal
 * @returns {KillSignalName}
 */
export function killSignal(signal) {
  return signal === KillSignal.KILL ? KillSignal.KILL : KillSignal.TERM;
}

/**
 * A report from the guard, as DeskPet reads it.
 * @param {unknown} message
 * @returns {GuardReport | null}
 */
export function parseGuardReport(message) {
  const value = fields(message);
  if (!value) return null;
  if (value.t === GuardMessage.SPAWNED) {
    const { pid, rss } = value;
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return null;
    return { t: GuardMessage.SPAWNED, pid, rss: typeof rss === "number" && Number.isFinite(rss) ? rss : null };
  }
  if (value.t === GuardMessage.EXIT) {
    const { code, signal } = value;
    return {
      t: GuardMessage.EXIT,
      code: typeof code === "number" && Number.isSafeInteger(code) ? code : null,
      signal: typeof signal === "string" ? signal : null,
    };
  }
  if (value.t === GuardMessage.SPAWN_ERROR) {
    return { t: GuardMessage.SPAWN_ERROR, code: typeof value.code === "string" ? value.code : SPAWN_FAILED };
  }
  return null;
}

/**
 * A command from DeskPet, as the guard reads it. The token is checked by the guard.
 * @param {unknown} message
 * @returns {GuardCommand | null}
 */
export function parseGuardCommand(message) {
  const value = fields(message);
  if (!value) return null;
  if (value.t === GuardMessage.START) return { t: GuardMessage.START, token: value.token };
  if (value.t === GuardMessage.OPEN) return { t: GuardMessage.OPEN };
  if (value.t === GuardMessage.KILL) return { t: GuardMessage.KILL, signal: killSignal(value.signal) };
  return null;
}

/**
 * An error that means the connection to the agent failed, not that Cursor answered with one.
 * @param {string} message
 * @param {{ code?: unknown }} [extra]
 * @returns {Error & { transportError: true, code?: unknown }}
 */
export function transportError(message, extra = {}) {
  return Object.assign(new Error(message), { transportError: /** @type {const} */ (true) }, extra);
}
