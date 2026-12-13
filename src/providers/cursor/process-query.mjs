import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { IdentityUnavailable, errorCode, hasExited, parseProcStat, systemRoot, validPid } from "./process-facts.mjs";

/**
 * One query for specific PIDs and the children of specific parent PIDs: `/proc` on Linux, a
 * fixed CIM query through PowerShell on Windows. Anything that cannot be answered rejects with
 * `IdentityUnavailable`.
 */

/** @typedef {import("./process-facts.mjs").ProcessInfo} ProcessInfo */
/** @typedef {import("./process-facts.mjs").QueryRequest} QueryRequest */
/** @typedef {import("./process-facts.mjs").ProcessSnapshot} ProcessSnapshot */
/** @typedef {import("./process-facts.mjs").ReadText} ReadText */

/**
 * @typedef {object} QueryOptions
 * @property {NodeJS.Platform} [platform]
 * @property {ReadText} [readFile]
 * @property {(path: string) => string[]} [readDir]
 * @property {typeof spawn} [spawnImpl]
 * @property {number} [timeoutMs]
 */

export const QUERY_TIMEOUT_MS = 8_000;
/** The most PIDs plus parent PIDs one query may name (callers batch above this). */
export const MAX_QUERY_PIDS = 64;
const MAX_QUERY_OUTPUT = 1_000_000;
const NO_SUCH_PROCESS = "ESRCH";
const NO_SUCH_FILE = "ENOENT";
const NOT_READABLE = "-";
const END_MARKER = "END";
const RECORD_PREFIX = "P|";
/** FILETIME of 1970-01-01 UTC, in 100 ns ticks since 1601-01-01. */
const FILETIME_UNIX_EPOCH = 116444736000000000n;
const FILETIME_TICKS_PER_MS = 10000n;
/** Linux reports start times in clock ticks; the usual USER_HZ is 100, so one tick is 10 ms. */
const MS_PER_CLOCK_TICK = 10;
const Platform = Object.freeze({ WINDOWS: "win32", LINUX: "linux" });

/** @param {ReadText} readFile */
function bootTime(readFile) {
  try {
    const btime = /^btime\s+(\d+)$/m.exec(readFile("/proc/stat", "utf8"));
    return btime ? Number(btime[1]) * 1000 : null;
  } catch {
    return null;
  }
}

/**
 * @param {ReadText} readFile
 * @param {number} pid
 */
function commandLineOf(readFile, pid) {
  try {
    return readFile(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean).join(" ");
  } catch {
    return null;
  }
}

/**
 * @param {QueryRequest} request
 * @param {QueryOptions} [options]
 * @returns {ProcessSnapshot}
 */
function linuxQuery({ pids, parentPids }, { readFile = readFileSync, readDir = readdirSync } = {}) {
  const bootMs = bootTime(readFile);
  /** @param {number} pid @returns {ProcessInfo | null} */
  const read = (pid) => {
    try {
      const stat = parseProcStat(readFile(`/proc/${pid}/stat`, "utf8"));
      // A zombie has exited; it only waits for its parent to collect it.
      if (!stat || hasExited(stat)) return null;
      // Only a coarse check: `startKey` is exact.
      const createdAt = bootMs == null ? null : bootMs + Number(stat.startKey) * MS_PER_CLOCK_TICK;
      return { pid, ppid: stat.ppid, createdAt, startKey: stat.startKey, commandLine: commandLineOf(readFile, pid) };
    } catch (error) {
      if (errorCode(error) === NO_SUCH_FILE || errorCode(error) === NO_SUCH_PROCESS) return null;
      throw error;
    }
  };
  /** @type {Map<number, ProcessInfo>} */
  const processes = new Map();
  for (const pid of pids) {
    const info = read(pid);
    if (info) processes.set(pid, info);
  }
  /** @type {Map<number, ProcessInfo[]>} */
  const children = new Map(parentPids.map((pid) => [pid, []]));
  if (parentPids.length > 0) {
    for (const name of readDir("/proc")) {
      if (!/^\d+$/.test(name)) continue;
      const info = read(Number(name));
      if (info) children.get(info.ppid)?.push(info);
    }
  }
  return { processes, children };
}

const POWERSHELL_FIELDS = "if ($null -eq $_.CommandLine) { $c='-' } else { $c=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_.CommandLine)) }; "
  + "if ($null -eq $_.CreationDate) { $t='-' } else { $t=$_.CreationDate.ToUniversalTime().ToFileTimeUtc() }; "
  + "'P|{0}|{1}|{2}|{3}' -f $_.ProcessId,$_.ParentProcessId,$t,$c";

/**
 * The single-line, double-quote-free PowerShell script for a WQL filter built from integers only.
 * @param {QueryRequest} request
 */
export function windowsQueryScript({ pids, parentPids }) {
  const clauses = [...pids.map((pid) => `ProcessId = ${pid}`), ...parentPids.map((pid) => `ParentProcessId = ${pid}`)];
  return `$ErrorActionPreference='Stop'; Get-CimInstance -ClassName Win32_Process -Filter '${clauses.join(" OR ")}' | ForEach-Object { ${POWERSHELL_FIELDS} }; '${END_MARKER}'`;
}

/**
 * FILETIME (100 ns since 1601-01-01 UTC) as Unix milliseconds.
 * @param {string | undefined} text
 */
function fileTimeToMs(text) {
  if (text === undefined || !/^\d+$/.test(text)) return null;
  return Number((BigInt(text) - FILETIME_UNIX_EPOCH) / FILETIME_TICKS_PER_MS);
}

/**
 * One `P|pid|ppid|created|command` line of the Windows query.
 * @param {string} line
 * @returns {ProcessInfo}
 */
function parseWindowsRecord(line) {
  const [, pidText, ppidText, created, command] = line.split("|");
  const pid = Number(pidText);
  const ppid = Number(ppidText);
  if (!validPid(pid) || !Number.isSafeInteger(ppid)) throw new IdentityUnavailable("Process query output was malformed.");
  return {
    pid,
    ppid,
    createdAt: created === NOT_READABLE ? null : fileTimeToMs(created),
    startKey: null,
    commandLine: command === NOT_READABLE || command == null ? null : Buffer.from(command, "base64").toString("utf8"),
  };
}

/**
 * @param {unknown} output
 * @param {QueryRequest} request
 * @returns {ProcessSnapshot}
 */
export function parseWindowsQuery(output, { pids, parentPids }) {
  const lines = String(output).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.at(-1) !== END_MARKER) throw new IdentityUnavailable("Process query output was incomplete.");
  /** @type {Map<number, ProcessInfo>} */
  const processes = new Map();
  /** @type {Map<number, ProcessInfo[]>} */
  const children = new Map(parentPids.map((pid) => [pid, []]));
  const wanted = new Set(pids);
  for (const line of lines) {
    if (!line.startsWith(RECORD_PREFIX)) continue;
    const info = parseWindowsRecord(line);
    if (wanted.has(info.pid)) processes.set(info.pid, info);
    children.get(info.ppid)?.push(info);
  }
  return { processes, children };
}

function powershellPath() {
  return join(systemRoot(), "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/**
 * @param {QueryRequest} request
 * @param {QueryOptions} [options]
 * @returns {Promise<ProcessSnapshot>}
 */
function windowsQuery(request, { spawnImpl = spawn, timeoutMs = QUERY_TIMEOUT_MS } = {}) {
  const script = windowsQueryScript(request);
  return new Promise((resolveQuery, rejectQuery) => {
    /** @type {import("node:child_process").ChildProcess} */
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
    /** @param {Error | null} error @param {ProcessSnapshot} [value] */
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (error || !value) rejectQuery(error);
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
    child.stdout?.on("data", (/** @type {string} */ text) => {
      output += text;
      if (output.length > MAX_QUERY_OUTPUT) finish(new IdentityUnavailable("Process query output was too large."));
    });
    child.on("error", () => finish(new IdentityUnavailable("Process query could not start.")));
    child.on("close", (code) => {
      if (code !== 0) return finish(new IdentityUnavailable("Process query failed."));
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
 * A PID missing from `processes` has no running process. Rejects with `IdentityUnavailable`
 * when the platform cannot answer.
 * @param {{ pids?: number[], parentPids?: number[] }} [request]
 * @param {QueryOptions} [options]
 * @returns {Promise<ProcessSnapshot>}
 */
export async function queryProcesses({ pids = [], parentPids = [] } = {}, options = {}) {
  const platform = options.platform ?? process.platform;
  const request = {
    pids: [...new Set(pids.filter(validPid))],
    parentPids: [...new Set(parentPids.filter(validPid))],
  };
  if (request.pids.length + request.parentPids.length > MAX_QUERY_PIDS) throw new IdentityUnavailable("Too many processes to query at once.");
  if (request.pids.length === 0 && request.parentPids.length === 0) return { processes: new Map(), children: new Map() };
  if (platform === Platform.WINDOWS) return windowsQuery(request, options);
  if (platform === Platform.LINUX) return linuxQuery(request, options);
  throw new IdentityUnavailable(`Process identity is not supported on ${platform}.`);
}
