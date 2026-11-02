import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Process identity for DeskPet-owned processes (Issue #52, architecture §18.4).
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

/** Clock and creation-time granularity tolerated when comparing a creation time with `at`. */
export const IDENTITY_SLACK_MS = 2_000;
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

/** Whether a process with this PID is running now. EPERM means one exists (not ours to signal). */
export function pidExists(pid) {
  if (!validPid(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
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
  const exact = record.start != null && info.startKey != null;
  if (exact) {
    if (String(record.start) !== String(info.startKey)) return "gone";
  } else {
    if (info.createdAt == null || !Number.isFinite(record.at)) return "unverifiable";
    // Created after DeskPet recorded the PID (while it held a handle): a different process.
    if (info.createdAt > record.at + IDENTITY_SLACK_MS) return "gone";
  }
  if (Number.isFinite(expect.notBefore) && info.createdAt != null && info.createdAt < expect.notBefore - IDENTITY_SLACK_MS) {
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
 * Windows only: agents the guard started but whose PID DeskPet never recorded (the guard died
 * before its report arrived). Windows keeps an orphan's parent PID, so every candidate is a child
 * of the recorded guard PID running `agent acp`, created no earlier than the guard.
 *
 * Resolves to `{ agents, uncertain }`, or null where this cannot be answered (POSIX re-parents
 * orphans). `agents` are positively identified: created within `IDENTITY_SLACK_MS` of the guard's
 * record (the guard starts its agent at once), or at any time after it while `guardAlive` (the
 * recorded guard itself, verified, still holds its PID). `uncertain` counts children that might be
 * the agent but cannot be proven so: an unreadable command line or creation time, or an `acp`
 * child created later than the window while the guard PID may have been reused. `notAfter` bounds
 * `guardAlive`: after the guard is confirmed gone, a child created later belongs to whatever holds
 * that PID now. They are never
 * terminated, and they keep the result unconfirmed: an empty `agents` list means "gone" only when
 * `uncertain` is 0.
 */
export function discoverAgents(guard, children, { platform = process.platform, guardAlive = false, notAfter = Number.POSITIVE_INFINITY } = {}) {
  if (platform !== "win32" || !Array.isArray(children)) return null;
  const agents = [];
  let uncertain = 0;
  for (const info of children) {
    if (info.ppid !== guard.pid) continue;
    if (info.createdAt == null || info.commandLine == null) {
      uncertain += 1;
      continue;
    }
    // Not `agent acp`, or created before the guard: someone else's child (a reused guard PID).
    if (!AGENT_COMMAND_LINE.test(info.commandLine) || info.createdAt < guard.at - IDENTITY_SLACK_MS) continue;
    if ((guardAlive && info.createdAt <= notAfter) || info.createdAt <= guard.at + IDENTITY_SLACK_MS) {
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

/** The real platform operations; tests replace any of them. */
export const systemProcesses = Object.freeze({
  query: (request) => queryProcesses(request),
  exists: pidExists,
  // One PID, forcefully: TerminateProcess on Windows (any signal), SIGKILL on POSIX. A verified
  // orphan has no one left to ask politely.
  kill: (pid) => process.kill(pid, "SIGKILL"),
  sleep,
  now: () => Date.now(),
  /** Wall-clock time, comparable with creation times (`now` may be replaced to drive waits). */
  clock: () => Date.now(),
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
    const snapshot = await ops.query({ pids: [record.pid] });
    state = classify(record, snapshot.processes.get(record.pid), expect);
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
