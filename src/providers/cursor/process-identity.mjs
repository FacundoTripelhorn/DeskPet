// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
import { readFileSync, readdirSync } from "node:fs";
import { darwinQuery, readDarwinBootId, readDarwinStartKey } from "./process-identity-darwin.mjs";
import { readWindowsBootId, windowsQuery } from "./process-identity-windows.mjs";
import { IdentityUnavailable, QUERY_TIMEOUT_MS, validPid } from "./process-query.mjs";

export { IdentityUnavailable, QUERY_TIMEOUT_MS };
export { parseWindowsQuery, windowsQueryScript } from "./process-identity-windows.mjs";

/**
 * @typedef {{ pid: number, ppid: number, createdAt: number | null, startKey: string | null, commandLine: string | null }} ProcessInfo
 * @typedef {{ pids: number[], parentPids: number[] }} ProcessQuery
 * @typedef {{ processes: Map<number, ProcessInfo>, children: Map<number, ProcessInfo[]> }} ProcessSnapshot
 */

/**
 * Process identity for DeskPet-owned processes (Issue #52, architecture §18.4).
 *
 * A PID alone never identifies a process: Windows reuses PIDs and does not re-parent orphans.
 * A recorded process `{ pid, at, start }` is DeskPet's only if the process now holding that PID
 * passes every check below. `at` is the wall-clock time DeskPet recorded the PID, while DeskPet
 * (or the guard) still held an open handle to the process, so no other process could hold that PID
 * then. `start` is a start token where the platform offers one cheaply (Linux `/proc/<pid>/stat`
 * start time; macOS `ps` start time, to the second); on Windows it is null and the creation time from CIM is compared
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

export function clockTolerance(platform = process.platform) {
  return platform === "win32" ? WIN32_CLOCK_TOLERANCE_MS : IDENTITY_SLACK_MS;
}
/** The most PIDs plus parent PIDs one query may name (callers batch above this). */
export const MAX_QUERY_PIDS = 64;
/** The command line `agent acp` runs with: the Cursor CLI's index.js (Windows) or `agent` with `acp` last. */
export const AGENT_COMMAND_LINE = /(?:^|\s)"?acp"?\s*$/;

/**
 * Whether a process with this PID is running now. EPERM means one exists (not ours to signal).
 * On Linux an exited process that its parent has not collected yet (a zombie, for example an
 * orphan waiting for PID 1) still answers signal 0; it is not running, so it does not count.
 */
export function pidExists(pid, { platform = process.platform, readFile = readFileSync } = {}) {
  if (!validPid(pid)) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    return error?.code !== "ESRCH";
  }
  if (platform !== "linux") return true;
  try {
    const stat = parseProcStat(readFile(`/proc/${pid}/stat`, "utf8"));
    return !(stat && (stat.state === "Z" || stat.state === "X"));
  } catch (error) {
    return error?.code !== "ENOENT";
  }
}

/**
 * The start key, read synchronously. Linux: the start time in clock ticks since boot. macOS: the
 * start time in whole seconds (process-identity-darwin.mjs). Elsewhere null.
 */
export function readStartKey(pid, { platform = process.platform, readFile = readFileSync, darwin = undefined } = {}) {
  if (platform === "darwin") return readDarwinStartKey(pid, darwin);
  if (platform !== "linux" || !validPid(pid)) return null;
  try {
    const stat = parseProcStat(readFile(`/proc/${pid}/stat`, "utf8"));
    return stat ? stat.startKey : null;
  } catch {
    return null;
  }
}

/** Fields of `/proc/<pid>/stat` after the parenthesised command name (which may contain spaces). */
export function parseProcStat(text) {
  const close = typeof text === "string" ? text.lastIndexOf(")") : -1;
  if (close < 0) return null;
  const fields = text.slice(close + 2).trim().split(/\s+/);
  // fields[0] is state (field 3); ppid is field 4; starttime is field 22.
  const ppid = Number(fields[1]);
  const startKey = fields[19];
  if (!Number.isSafeInteger(ppid) || !/^\d+$/.test(startKey ?? "")) return null;
  return { state: fields[0], ppid, startKey };
}

function linuxQuery({ pids, parentPids }, { readFile = readFileSync, readDir = readdirSync } = {}) {
  let bootMs = null;
  try {
    const btime = /^btime\s+(\d+)$/m.exec(readFile("/proc/stat", "utf8"));
    if (btime) bootMs = Number(btime[1]) * 1000;
  } catch {
    bootMs = null;
  }
  const read = (pid) => {
    try {
      const stat = parseProcStat(readFile(`/proc/${pid}/stat`, "utf8"));
      // A zombie has exited; it only waits for its parent to collect it.
      if (!stat || stat.state === "Z" || stat.state === "X") return null;
      let commandLine = null;
      try {
        commandLine = readFile(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean).join(" ");
      } catch {
        commandLine = null;
      }
      // Assumes the usual 100 Hz USER_HZ; only used as a coarse check, `startKey` is exact.
      const createdAt = bootMs == null ? null : bootMs + Number(stat.startKey) * 10;
      return { pid, ppid: stat.ppid, createdAt, startKey: stat.startKey, commandLine };
    } catch (error) {
      if (error?.code === "ENOENT" || error?.code === "ESRCH") return null;
      throw error;
    }
  };
  const processes = new Map();
  for (const pid of pids) {
    const info = read(pid);
    if (info) processes.set(pid, info);
  }
  const children = new Map(parentPids.map((pid) => [pid, []]));
  if (parentPids.length > 0) {
    for (const name of readDir("/proc")) {
      if (!/^\d+$/.test(name)) continue;
      const info = read(Number(name));
      if (info && children.has(info.ppid)) children.get(info.ppid).push(info);
    }
  }
  return { processes, children };
}

/**
 * Look up specific PIDs (and, optionally, the children of specific parent PIDs) in one query.
 * Resolves to `{ processes: Map<pid, info>, children: Map<parentPid, info[]> }` where info is
 * `{ pid, ppid, createdAt, startKey, commandLine }`. A PID missing from `processes` has no running
 * process. Rejects with `IdentityUnavailable` when the platform cannot answer.
 */
export async function queryProcesses({ pids = [], parentPids = [] } = {}, options = {}) {
  const platform = options.platform ?? process.platform;
  const request = {
    pids: [...new Set(pids.filter(validPid))],
    parentPids: [...new Set(parentPids.filter(validPid))],
  };
  if (request.pids.length + request.parentPids.length > MAX_QUERY_PIDS) throw new IdentityUnavailable("Too many processes to query at once.");
  if (request.pids.length === 0 && request.parentPids.length === 0) return { processes: new Map(), children: new Map() };
  if (platform === "win32") return windowsQuery(request, options);
  if (platform === "linux") return linuxQuery(request, options);
  if (platform === "darwin") return darwinQuery(request, options);
  throw new IdentityUnavailable(`Process identity is not supported on ${platform}.`);
}

/**
 * Decide whether `info` (the process now holding `record.pid`) is the recorded process.
 * `expect.kind` is "owner" (DeskPet's main process), "guard" (needs `token`) or "agent" (needs
 * `parentPid` on Windows, where a parent PID never changes). `expect.notBefore` is the earliest
 * time the process can have been created (its parent's `at`).
 */
export function classify(record, info, expect = {}) {
  if (!info) return "gone";
  const platform = expect.platform ?? process.platform;
  const tolerance = clockTolerance(platform);
  const exact = record.start != null && info.startKey != null;
  if (exact) {
    if (String(record.start) !== String(info.startKey)) return "gone";
  } else {
    if (info.createdAt == null || !Number.isFinite(record.at)) return "unverifiable";
    // Created after DeskPet recorded the PID (while it held a handle): a different process.
    if (info.createdAt > record.at + tolerance) return "gone";
  }
  if (Number.isFinite(expect.notBefore) && info.createdAt != null && info.createdAt < expect.notBefore - tolerance) {
    return "gone";
  }
  if (platform === "win32" && validPid(expect.parentPid) && info.ppid !== expect.parentPid) return "gone";
  if (expect.kind === "owner") return "ours";
  if (expect.kind === "guard") {
    if (typeof expect.token !== "string" || !expect.token) return "unverifiable";
    if (info.commandLine == null) return "unverifiable";
    return info.commandLine.includes(`--deskpet-guard=${expect.token}`) ? "ours" : "gone";
  }
  if (expect.kind === "agent") {
    if (platform === "win32") {
      if (info.commandLine == null) return "unverifiable";
      return AGENT_COMMAND_LINE.test(info.commandLine) ? "ours" : "gone";
    }
    // POSIX re-parents orphans and lets a process rewrite its argv, so only the exact start counts.
    return exact ? "ours" : "unverifiable";
  }
  return "unverifiable";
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
 */
export function discoverAgents(guard, children, {
  platform = process.platform,
  skipBefore = Number.NEGATIVE_INFINITY,
  from = Number.POSITIVE_INFINITY,
  until = Number.NEGATIVE_INFINITY,
} = {}) {
  if (platform !== "win32" || !Array.isArray(children)) return null;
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

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

/**
 * An identifier of the current boot, so evidence recorded in an earlier boot can be recognized:
 * no process of an earlier boot can still be running. Windows: the kernel's boot counter (reg.exe);
 * Linux: `/proc/sys/kernel/random/boot_id`; macOS: `kern.bootsessionuuid` (sysctl).
 * Resolves to null when the platform cannot say. Never rejects.
 */
export function readBootId({ platform = process.platform, spawnImpl = undefined, readFile = readFileSync, timeoutMs = 5_000 } = {}) {
  if (platform === "win32") return readWindowsBootId({ spawnImpl, timeoutMs });
  if (platform === "darwin") return readDarwinBootId({ spawnImpl, timeoutMs });
  if (platform !== "linux") return Promise.resolve(null);
  try {
    const id = readFile("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return Promise.resolve(/^[0-9a-f-]{36}$/i.test(id) ? `linux-${id.toLowerCase()}` : null);
  } catch {
    return Promise.resolve(null);
  }
}

/** The real platform operations; tests replace any of them. */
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
 */
export async function terminateVerified(record, expect, deps = {}) {
  const ops = { ...systemProcesses, ...deps };
  const confirmMs = Number.isFinite(deps.confirmMs) ? deps.confirmMs : 3_000;
  if (!record || !validPid(record.pid)) return "unconfirmed";
  if (!ops.exists(record.pid)) return "gone";
  let state;
  try {
    const queriedAt = typeof ops.clock === "function" ? ops.clock() : Date.now();
    const snapshot = await ops.query({ pids: [record.pid] });
    state = classify(record, snapshot.processes.get(record.pid), expect);
    // The process was verified ours at some moment after `queriedAt` (callers bound ownership by it).
    if (state === "ours") ops.onVerified?.(queriedAt);
  } catch {
    return ops.exists(record.pid) ? "unconfirmed" : "gone";
  }
  if (state === "gone") return "gone";
  if (state !== "ours") return "unconfirmed";
  try {
    ops.kill(record.pid);
  } catch (error) {
    if (error?.code === "ESRCH") return "gone";
  }
  const deadline = ops.now() + confirmMs;
  while (ops.now() < deadline) {
    if (!ops.exists(record.pid)) return "gone";
    await ops.sleep(100);
  }
  if (!ops.exists(record.pid)) return "gone";
  try {
    const again = await ops.query({ pids: [record.pid] });
    return classify(record, again.processes.get(record.pid), expect) === "gone" ? "gone" : "unconfirmed";
  } catch {
    return "unconfirmed";
  }
}
