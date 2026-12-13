import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * What DeskPet can read about one running process, and the error for anything it cannot
 * decide. These facts feed the identity checks in process-identity.mjs (`docs/design.md`,
 * "Agent processes").
 */

/**
 * One process as a query saw it.
 * @typedef {object} ProcessInfo
 * @property {number} pid
 * @property {number} ppid
 * @property {number | null} createdAt creation time in Unix milliseconds, when readable
 * @property {string | null} startKey Linux's exact start token; null elsewhere
 * @property {string | null} commandLine
 */

/**
 * The PIDs to look up, and the parent PIDs whose children to list.
 * @typedef {{ pids: number[], parentPids: number[] }} QueryRequest
 */

/**
 * A query's answer. A PID missing from `processes` has no running process.
 * @typedef {{ processes: Map<number, ProcessInfo>, children: Map<number, ProcessInfo[]> }} ProcessSnapshot
 */

/** @typedef {(path: string, encoding: "utf8") => string} ReadText */
/** @typedef {{ platform?: NodeJS.Platform, readFile?: ReadText }} ReadOptions */

/** The `/proc/<pid>/stat` states of a process that has exited but was not collected yet. */
const EXITED_STATES = new Set(["Z", "X"]);
/** The system error codes these checks tell apart. */
export const SystemError = Object.freeze({ NO_SUCH_PROCESS: "ESRCH", NO_SUCH_FILE: "ENOENT" });
/** The platforms with a process query; any other answers "unverifiable". */
export const Platform = Object.freeze({ WINDOWS: "win32", LINUX: "linux" });
const BOOT_ID_TIMEOUT_MS = 5_000;

export class IdentityUnavailable extends Error {
  identityUnavailable = true;
}

/**
 * @param {unknown} pid
 * @returns {pid is number}
 */
export function validPid(pid) {
  return Number.isSafeInteger(pid) && /** @type {number} */ (pid) > 0;
}

/**
 * The `code` of a system error, if it has one.
 * @param {unknown} error
 * @returns {unknown}
 */
export function errorCode(error) {
  return error && typeof error === "object" && "code" in error ? error.code : undefined;
}

/** @param {{ state: string } | null} stat */
export function hasExited(stat) {
  return stat !== null && EXITED_STATES.has(stat.state);
}

/** The Windows folder, where the system's own tools live. */
export function systemRoot() {
  return process.env.SystemRoot || process.env.windir || "C:\\Windows";
}

/**
 * Whether a process with this PID is running now. EPERM means one exists (not ours to signal).
 * On Linux an exited process that its parent has not collected yet (a zombie, for example an
 * orphan waiting for PID 1) still answers signal 0; it is not running, so it does not count.
 * @param {unknown} pid
 * @param {ReadOptions} [options]
 */
export function pidExists(pid, { platform = process.platform, readFile = readFileSync } = {}) {
  if (!validPid(pid)) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    return errorCode(error) !== SystemError.NO_SUCH_PROCESS;
  }
  if (platform !== Platform.LINUX) return true;
  try {
    return !hasExited(parseProcStat(readFile(`/proc/${pid}/stat`, "utf8")));
  } catch (error) {
    return errorCode(error) !== SystemError.NO_SUCH_FILE;
  }
}

/**
 * Linux: the start time in clock ticks since boot, read synchronously. Elsewhere null.
 * @param {unknown} pid
 * @param {ReadOptions} [options]
 */
export function readStartKey(pid, { platform = process.platform, readFile = readFileSync } = {}) {
  if (platform !== Platform.LINUX || !validPid(pid)) return null;
  try {
    const stat = parseProcStat(readFile(`/proc/${pid}/stat`, "utf8"));
    return stat ? stat.startKey : null;
  } catch {
    return null;
  }
}

/**
 * Fields of `/proc/<pid>/stat` after the parenthesised command name (which may contain spaces).
 * @param {unknown} text
 * @returns {{ state: string, ppid: number, startKey: string } | null}
 */
export function parseProcStat(text) {
  if (typeof text !== "string") return null;
  const close = text.lastIndexOf(")");
  if (close < 0) return null;
  const fields = text.slice(close + 2).trim().split(/\s+/);
  // fields[0] is state (field 3); ppid is field 4; starttime is field 22.
  const ppid = Number(fields[1]);
  const startKey = fields[19];
  if (!Number.isSafeInteger(ppid) || startKey === undefined || !/^\d+$/.test(startKey)) return null;
  return { state: fields[0], ppid, startKey };
}

/**
 * An identifier of the current boot, so evidence recorded in an earlier boot can be recognized:
 * no process of an earlier boot can still be running. Windows: the kernel's boot counter
 * (`PrefetchParameters\BootId`, read with reg.exe, fixed argv); Linux: `/proc/sys/kernel/random/boot_id`.
 * Resolves to null when the platform cannot say. Never rejects.
 * @param {{ platform?: NodeJS.Platform, spawnImpl?: typeof spawn, readFile?: ReadText, timeoutMs?: number }} [options]
 * @returns {Promise<string | null>}
 */
export function readBootId({ platform = process.platform, spawnImpl = spawn, readFile = readFileSync, timeoutMs = BOOT_ID_TIMEOUT_MS } = {}) {
  if (platform === Platform.LINUX) {
    try {
      const id = readFile("/proc/sys/kernel/random/boot_id", "utf8").trim();
      return Promise.resolve(/^[0-9a-f-]{36}$/i.test(id) ? `linux-${id.toLowerCase()}` : null);
    } catch {
      return Promise.resolve(null);
    }
  }
  if (platform !== Platform.WINDOWS) return Promise.resolve(null);
  return new Promise((resolveBoot) => {
    /** @type {import("node:child_process").ChildProcess} */
    let child;
    try {
      child = spawnImpl(join(systemRoot(), "System32", "reg.exe"), [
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
    const finish = (/** @type {string | null} */ value) => {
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
    child.stdout?.on("data", (/** @type {string} */ text) => {
      output += text;
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => {
      const match = /BootId\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(output);
      finish(code === 0 && match ? `win-${match[1].toLowerCase()}` : null);
    });
  });
}
