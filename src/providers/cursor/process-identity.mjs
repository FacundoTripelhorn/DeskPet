// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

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

export function clockTolerance(platform = process.platform) {
  return platform === "win32" ? WIN32_CLOCK_TOLERANCE_MS : IDENTITY_SLACK_MS;
}
export const QUERY_TIMEOUT_MS = 8_000;
/** The most PIDs plus parent PIDs one query may name (callers batch above this). */
export const MAX_QUERY_PIDS = 64;
/** The command line `agent acp` runs with: the Cursor CLI's index.js (Windows) or `agent` with `acp` last. */
export const AGENT_COMMAND_LINE = /(?:^|\s)"?acp"?\s*$/;

export class IdentityUnavailable extends Error {
  constructor(message) {
    super(message);
    this.identityUnavailable = true;
  }
}

function validPid(pid) {
  return Number.isSafeInteger(pid) && pid > 0;
}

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

/** Linux: the start time in clock ticks since boot, read synchronously. Elsewhere null. */
export function readStartKey(pid, { platform = process.platform, readFile = readFileSync } = {}) {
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

const POWERSHELL_FIELDS = "if ($null -eq $_.CommandLine) { $c='-' } else { $c=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_.CommandLine)) }; "
  + "if ($null -eq $_.CreationDate) { $t='-' } else { $t=$_.CreationDate.ToUniversalTime().ToFileTimeUtc() }; "
  + "'P|{0}|{1}|{2}|{3}' -f $_.ProcessId,$_.ParentProcessId,$t,$c";

/** The single-line, double-quote-free PowerShell script for a WQL filter built from integers only. */
export function windowsQueryScript({ pids, parentPids }) {
  const clauses = [...pids.map((pid) => `ProcessId = ${pid}`), ...parentPids.map((pid) => `ParentProcessId = ${pid}`)];
  return `$ErrorActionPreference='Stop'; Get-CimInstance -ClassName Win32_Process -Filter '${clauses.join(" OR ")}' | ForEach-Object { ${POWERSHELL_FIELDS} }; 'END'`;
}

/** FILETIME (100 ns since 1601-01-01 UTC) as Unix milliseconds. */
function fileTimeToMs(text) {
  if (!/^\d+$/.test(text)) return null;
  return Number((BigInt(text) - 116444736000000000n) / 10000n);
}

export function parseWindowsQuery(output, { pids, parentPids }) {
  const lines = String(output).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.at(-1) !== "END") throw new IdentityUnavailable("Process query output was incomplete.");
  const processes = new Map();
  const children = new Map(parentPids.map((pid) => [pid, []]));
  const wanted = new Set(pids);
  for (const line of lines) {
    if (!line.startsWith("P|")) continue;
    const [, pidText, ppidText, created, command] = line.split("|");
    const pid = Number(pidText);
    const ppid = Number(ppidText);
    if (!validPid(pid) || !Number.isSafeInteger(ppid)) throw new IdentityUnavailable("Process query output was malformed.");
    const info = {
      pid,
      ppid,
      createdAt: created === "-" ? null : fileTimeToMs(created),
      startKey: null,
      commandLine: command === "-" || command == null ? null : Buffer.from(command, "base64").toString("utf8"),
    };
    if (wanted.has(pid)) processes.set(pid, info);
    if (children.has(ppid)) children.get(ppid).push(info);
  }
  return { processes, children };
}

function powershellPath() {
  const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  return join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function windowsQuery(request, { spawnImpl = spawn, timeoutMs = QUERY_TIMEOUT_MS } = {}) {
  const script = windowsQueryScript(request);
  return new Promise((resolveQuery, rejectQuery) => {
    let child;
    try {
      child = spawnImpl(powershellPath(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      rejectQuery(new IdentityUnavailable("Process query could not start."));
      return;
    }
    let output = "";
    let done = false;
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (error) rejectQuery(error);
      else resolveQuery(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Our own query process; it may have exited already.
      }
      finish(new IdentityUnavailable("Process query timed out."));
    }, timeoutMs);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (text) => {
      output += text;
      if (output.length > 1_000_000) finish(new IdentityUnavailable("Process query output was too large."));
    });
    child.on("error", () => finish(new IdentityUnavailable("Process query could not start.")));
    child.on("close", (code) => {
      if (code !== 0) {
        finish(new IdentityUnavailable("Process query failed."));
        return;
      }
      try {
        finish(null, parseWindowsQuery(output, request));
      } catch (error) {
        finish(error instanceof IdentityUnavailable ? error : new IdentityUnavailable("Process query output was malformed."));
      }
    });
  });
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
 * no process of an earlier boot can still be running. Windows: the kernel's boot counter
 * (`PrefetchParameters\BootId`, read with reg.exe, fixed argv); Linux: `/proc/sys/kernel/random/boot_id`.
 * Resolves to null when the platform cannot say. Never rejects.
 */
export function readBootId({ platform = process.platform, spawnImpl = spawn, readFile = readFileSync, timeoutMs = 5_000 } = {}) {
  if (platform === "linux") {
    try {
      const id = readFile("/proc/sys/kernel/random/boot_id", "utf8").trim();
      return Promise.resolve(/^[0-9a-f-]{36}$/i.test(id) ? `linux-${id.toLowerCase()}` : null);
    } catch {
      return Promise.resolve(null);
    }
  }
  if (platform !== "win32") return Promise.resolve(null);
  return new Promise((resolveBoot) => {
    let child;
    try {
      const root = process.env.SystemRoot || process.env.windir || "C:\\Windows";
      child = spawnImpl(join(root, "System32", "reg.exe"), [
        "query",
        "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters",
        "/v",
        "BootId",
      ], { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      resolveBoot(null);
      return;
    }
    let output = "";
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolveBoot(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Our own reg.exe; it may have exited already.
      }
      finish(null);
    }, timeoutMs);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (text) => {
      output += text;
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => {
      const match = /BootId\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(output);
      finish(code === 0 && match ? `win-${match[1].toLowerCase()}` : null);
    });
  });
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
