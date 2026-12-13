import { Platform, SystemError, errorCode, pidExists, readBootId, validPid } from "./process-facts.mjs";
import { queryProcesses } from "./process-query.mjs";

/**
 * Process identity for DeskPet-owned processes (`docs/design.md`, "Agent processes").
 *
 * A PID alone never identifies a process: Windows reuses PIDs and does not re-parent orphans.
 * A recorded process `{ pid, at, start }` is DeskPet's only if the process now holding that PID
 * passes every check below. `at` is the wall-clock time DeskPet recorded the PID, while DeskPet
 * (or the guard) still held an open handle to the process, so no other process could hold that PID
 * then. `start` is an exact start token where the platform offers one cheaply (Linux
 * `/proc/<pid>/stat` start time); on Windows it is null and the creation time from CIM is compared
 * with `at` instead.
 *
 * Results are "ours", "gone" (no process, or provably a different one), or "unverifiable"
 * (anything that cannot be decided). Callers terminate only "ours" and keep records that are
 * "unverifiable". Nothing here terminates by image name or walks a process tree.
 */

/**
 * Tolerance when comparing a creation time with a time DeskPet took. On Windows both are system
 * time (creation times can lag by a timer tick), so it is small; on Linux the creation time is
 * derived from a boot time in whole seconds, so it is wider there (records also carry the exact
 * start token, which decides).
 */
export const IDENTITY_SLACK_MS = 2_000;
export const WIN32_CLOCK_TOLERANCE_MS = 500;
const CONFIRM_MS = 3_000;
const CONFIRM_POLL_MS = 100;

/** What a check decided about the process holding a recorded PID. */
export const Identity = Object.freeze({ OURS: "ours", GONE: "gone", UNVERIFIABLE: "unverifiable" });
/** @typedef {typeof Identity[keyof typeof Identity]} IdentityVerdict */

/** Which DeskPet process a record names. */
export const ProcessKind = Object.freeze({ OWNER: "owner", GUARD: "guard", AGENT: "agent" });

/** How ending a recorded process turned out. */
export const Termination = Object.freeze({ GONE: "gone", UNCONFIRMED: "unconfirmed" });
/** @typedef {typeof Termination[keyof typeof Termination]} TerminationOutcome */

/** @typedef {import("./process-facts.mjs").ProcessInfo} ProcessInfo */
/** @typedef {import("./process-facts.mjs").ProcessSnapshot} ProcessSnapshot */

/**
 * A process DeskPet recorded: its PID, when it recorded it, and Linux's exact start token.
 * @typedef {{ pid: number, at: number, start?: string | number | null }} ProcessRecord
 */

/**
 * What the recorded process must be.
 * @typedef {object} Expectation
 * @property {string} [kind] a `ProcessKind`
 * @property {string} [token] the guard's `--deskpet-guard` token
 * @property {number} [parentPid] Windows: the PID of its parent
 * @property {number} [notBefore] the earliest time it can have been created
 * @property {NodeJS.Platform} [platform]
 */

/** @param {NodeJS.Platform} [platform] */
export function clockTolerance(platform = process.platform) {
  return platform === Platform.WINDOWS ? WIN32_CLOCK_TOLERANCE_MS : IDENTITY_SLACK_MS;
}
/** The command line `agent acp` runs with: the Cursor CLI's index.js (Windows) or `agent` with `acp` last. */
export const AGENT_COMMAND_LINE = /(?:^|\s)"?acp"?\s*$/;

/**
 * The verdict of the creation times alone, or null when they allow the record.
 * @param {ProcessRecord} record
 * @param {ProcessInfo} info
 * @param {{ exact: boolean, platform: NodeJS.Platform, notBefore?: number }} context
 * @returns {IdentityVerdict | null}
 */
function timingVerdict(record, info, { exact, platform, notBefore }) {
  const tolerance = clockTolerance(platform);
  if (exact) {
    if (String(record.start) !== String(info.startKey)) return Identity.GONE;
  } else {
    if (info.createdAt == null || !Number.isFinite(record.at)) return Identity.UNVERIFIABLE;
    // Created after DeskPet recorded the PID (while it held a handle): a different process.
    if (info.createdAt > record.at + tolerance) return Identity.GONE;
  }
  if (notBefore !== undefined && Number.isFinite(notBefore) && info.createdAt != null && info.createdAt < notBefore - tolerance) {
    return Identity.GONE;
  }
  return null;
}

/**
 * The verdict of the process's kind, once its times allow the record.
 * @param {ProcessInfo} info
 * @param {Expectation} expect
 * @param {{ exact: boolean, platform: NodeJS.Platform }} context
 * @returns {IdentityVerdict}
 */
function kindVerdict(info, expect, { exact, platform }) {
  if (expect.kind === ProcessKind.OWNER) return Identity.OURS;
  if (expect.kind === ProcessKind.GUARD) {
    if (typeof expect.token !== "string" || !expect.token) return Identity.UNVERIFIABLE;
    if (info.commandLine == null) return Identity.UNVERIFIABLE;
    return info.commandLine.includes(`--deskpet-guard=${expect.token}`) ? Identity.OURS : Identity.GONE;
  }
  if (expect.kind === ProcessKind.AGENT) {
    if (platform === Platform.WINDOWS) {
      if (info.commandLine == null) return Identity.UNVERIFIABLE;
      return AGENT_COMMAND_LINE.test(info.commandLine) ? Identity.OURS : Identity.GONE;
    }
    // POSIX re-parents orphans and lets a process rewrite its argv, so only the exact start counts.
    return exact ? Identity.OURS : Identity.UNVERIFIABLE;
  }
  return Identity.UNVERIFIABLE;
}

/**
 * Decide whether `info` (the process now holding `record.pid`) is the recorded process.
 * `expect.kind` is "owner" (DeskPet's main process), "guard" (needs `token`) or "agent" (needs
 * `parentPid` on Windows, where a parent PID never changes). `expect.notBefore` is the earliest
 * time the process can have been created (its parent's `at`).
 * @param {ProcessRecord} record
 * @param {ProcessInfo | null | undefined} info
 * @param {Expectation} [expect]
 * @returns {IdentityVerdict}
 */
export function classify(record, info, expect = {}) {
  if (!info) return Identity.GONE;
  const platform = expect.platform ?? process.platform;
  const exact = record.start != null && info.startKey != null;
  const timing = timingVerdict(record, info, { exact, platform, notBefore: expect.notBefore });
  if (timing) return timing;
  if (platform === Platform.WINDOWS && validPid(expect.parentPid) && info.ppid !== expect.parentPid) return Identity.GONE;
  return kindVerdict(info, expect, { exact, platform });
}

/**
 * Windows only: which children of the recorded guard PID may be its agent, when DeskPet never
 * recorded the agent's PID. Windows keeps an orphan's parent PID, so a child of that PID created
 * while the PID was provably held by DeskPet's guard is the guard's agent; the guard starts only
 * that one `agent acp`.
 *
 * The caller supplies the window it can prove, as creation times:
 * - `skipBefore`: anything created earlier was started before this guard existed (a previous holder
 *   of the PID) and is ignored;
 * - `from` (exclusive) and `until` (inclusive): the interval in which the PID was held by this guard
 *   for certain (for example from the guard's own creation time to a moment it was verified alive).
 *   Only `acp` children created strictly inside it are `agents`.
 *
 * Every other child that might be the agent is `uncertain`: an unreadable command line or creation
 * time, or an `acp` child created between `skipBefore` and `from`, or after `until` (the PID may
 * have been reused). Uncertain children are never terminated, and they keep the result
 * unconfirmed. Resolves to `{ agents, uncertain }`, or null where this cannot be answered (POSIX
 * re-parents orphans).
 * @param {{ pid: number }} guard
 * @param {ProcessInfo[] | undefined} children
 * @param {{ platform?: NodeJS.Platform, skipBefore?: number, from?: number, until?: number }} [window]
 * @returns {{ agents: ProcessRecord[], uncertain: number } | null}
 */
export function discoverAgents(guard, children, {
  platform = process.platform,
  skipBefore = Number.NEGATIVE_INFINITY,
  from = Number.POSITIVE_INFINITY,
  until = Number.NEGATIVE_INFINITY,
} = {}) {
  if (platform !== Platform.WINDOWS || !Array.isArray(children)) return null;
  /** @type {ProcessRecord[]} */
  const agents = [];
  let uncertain = 0;
  for (const info of children) {
    if (info.ppid !== guard.pid) continue;
    if (info.createdAt == null || info.commandLine == null) {
      uncertain += 1;
      continue;
    }
    if (info.createdAt < skipBefore) continue;
    // The guard starts only `agent acp`; any other child of that PID is not its agent.
    if (!AGENT_COMMAND_LINE.test(info.commandLine)) continue;
    if (info.createdAt > from && info.createdAt <= until) {
      // Recorded at its observed creation time, so a later re-check matches only this process.
      agents.push({ pid: info.pid, at: info.createdAt, start: null });
    } else {
      uncertain += 1;
    }
  }
  return { agents, uncertain };
}

/** @param {number} ms @returns {Promise<void>} */
function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

/**
 * The platform operations `terminateVerified` uses.
 * @typedef {object} ProcessOps
 * @property {(request: { pids?: number[], parentPids?: number[] }) => Promise<ProcessSnapshot>} query
 * @property {(pid: number) => boolean} exists
 * @property {(pid: number) => unknown} kill
 * @property {(ms: number) => Promise<void>} sleep
 * @property {() => number} now
 * @property {() => number} clock
 * @property {() => Promise<string | null>} bootId
 */

/**
 * The real platform operations; tests replace any of them.
 * @type {Readonly<ProcessOps>}
 */
export const systemProcesses = Object.freeze({
  query: (request) => queryProcesses(request),
  exists: (pid) => pidExists(pid),
  // One PID, forcefully: TerminateProcess on Windows (any signal), SIGKILL on POSIX. A verified
  // orphan has no one left to ask politely.
  kill: (pid) => process.kill(pid, "SIGKILL"),
  sleep,
  now: () => Date.now(),
  /** Wall-clock time, comparable with creation times (`now` may be replaced to drive waits). */
  clock: () => Date.now(),
  bootId: () => readBootId(),
});

/**
 * End one recorded process, only after verifying it is ours, and confirm it is gone. Never
 * rejects. Resolves to "gone" (confirmed, or provably not running) or "unconfirmed" (identity
 * unverifiable, query failed, or it was still running at the end of the bounded wait).
 * The check-then-terminate window is the time between the query's answer and the kill call; a
 * PID can only be reused in that window if the verified process exits on its own inside it.
 * @param {ProcessRecord | null | undefined} record
 * @param {Expectation} expect
 * @param {Partial<ProcessOps> & { confirmMs?: number, onVerified?: (queriedAt: number) => void }} [deps]
 * @returns {Promise<TerminationOutcome>}
 */
export async function terminateVerified(record, expect, deps = {}) {
  const ops = { ...systemProcesses, ...deps };
  const confirmMs = Number.isFinite(deps.confirmMs) ? Number(deps.confirmMs) : CONFIRM_MS;
  if (!record || !validPid(record.pid)) return Termination.UNCONFIRMED;
  if (!ops.exists(record.pid)) return Termination.GONE;
  let state;
  try {
    const queriedAt = typeof ops.clock === "function" ? ops.clock() : Date.now();
    const snapshot = await ops.query({ pids: [record.pid] });
    state = classify(record, snapshot.processes.get(record.pid), expect);
    // The process was verified ours at some moment after `queriedAt` (callers bound ownership by it).
    if (state === Identity.OURS) ops.onVerified?.(queriedAt);
  } catch {
    return ops.exists(record.pid) ? Termination.UNCONFIRMED : Termination.GONE;
  }
  if (state === Identity.GONE) return Termination.GONE;
  if (state !== Identity.OURS) return Termination.UNCONFIRMED;
  try {
    ops.kill(record.pid);
  } catch (error) {
    if (errorCode(error) === SystemError.NO_SUCH_PROCESS) return Termination.GONE;
  }
  const deadline = ops.now() + confirmMs;
  while (ops.now() < deadline) {
    if (!ops.exists(record.pid)) return Termination.GONE;
    await ops.sleep(CONFIRM_POLL_MS);
  }
  if (!ops.exists(record.pid)) return Termination.GONE;
  try {
    const again = await ops.query({ pids: [record.pid] });
    return classify(record, again.processes.get(record.pid), expect) === Identity.GONE ? Termination.GONE : Termination.UNCONFIRMED;
  } catch {
    return Termination.UNCONFIRMED;
  }
}
