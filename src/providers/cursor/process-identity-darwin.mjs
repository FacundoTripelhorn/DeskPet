import { spawnSync } from "node:child_process";
import { IdentityUnavailable, runQuery, validPid } from "./process-query.mjs";

/**
 * macOS process queries for process-identity.mjs. macOS has no /proc, so this asks `/bin/ps`
 * (fixed argv, no shell) for each PID's parent, start time and command line, and `sysctl` for the
 * boot session UUID.
 *
 * The start time `ps` prints (`lstart`) has one-second resolution. It is the start key on macOS:
 * a different process holding the same PID within the same second would need the PID counter to
 * wrap around inside that second. That is weaker than Linux's clock-tick key, and is recorded as
 * such in docs/design.md once macOS is supported.
 *
 * Not verified on a real Mac yet: the argv and the `lstart` format are the BSD `ps` ones that
 * procps on Linux shares, which is where the tests run them.
 */

/** @typedef {import("./process-identity.mjs").ProcessInfo} ProcessInfo */
/** @typedef {import("./process-identity.mjs").ProcessQuery} ProcessQuery */
/** @typedef {import("./process-identity.mjs").ProcessSnapshot} ProcessSnapshot */

export const PS_PATH = "/bin/ps";
export const SYSCTL_PATH = "/usr/sbin/sysctl";
/** A fixed locale and UTC, so `lstart` always has the same English, UTC form. */
const PS_ENV = Object.freeze({ LC_ALL: "C", TZ: "UTC0" });
const PS_COLUMNS = ["-o", "pid=", "-o", "ppid=", "-o", "lstart=", "-o", "command="];
const START_KEY_TIMEOUT_MS = 2_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LSTART = /^[A-Z][a-z]{2} ([A-Z][a-z]{2}) +(\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/;
const ROW = /^\s*(\d+)\s+(\d+)\s+([A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d{2}:\d{2}:\d{2} \d{4})\s?(.*)$/;
const BOOT_SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `lstart` (`Thu Dec 10 22:13:34 2026`, in UTC) as Unix milliseconds, or null.
 * @param {string} text
 */
export function parseLstart(text) {
  const match = LSTART.exec(text.trim());
  if (!match) return null;
  const month = MONTHS.indexOf(match[1]);
  if (month < 0) return null;
  const [day, hours, minutes, seconds, year] = match.slice(2).map(Number);
  return Date.UTC(year, month, day, hours, minutes, seconds);
}

/**
 * The argv for one query. The querying process's own PID is always included: a run that does not
 * list it did not work, so "no rows" can never be mistaken for "no processes".
 * @param {number[]} pids
 * @param {number} [self]
 */
export function darwinQueryArgs(pids, self = process.pid) {
  return ["-ww", ...PS_COLUMNS, "-p", [...new Set([self, ...pids])].join(",")];
}

/**
 * @param {string} output
 * @param {ProcessQuery} request
 * @param {number} [self]
 * @returns {ProcessSnapshot}
 */
export function parseDarwinQuery(output, { pids }, self = process.pid) {
  /** @type {Map<number, ProcessInfo>} */
  const processes = new Map();
  const wanted = new Set(pids);
  let sawSelf = false;
  for (const line of String(output).split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = ROW.exec(line);
    if (!match) throw new IdentityUnavailable("Process query output was malformed.");
    const pid = Number(match[1]);
    const createdAt = parseLstart(match[3]);
    if (!validPid(pid) || createdAt == null) throw new IdentityUnavailable("Process query output was malformed.");
    if (pid === self) sawSelf = true;
    if (!wanted.has(pid)) continue;
    const commandLine = match[4].trim();
    processes.set(pid, { pid, ppid: Number(match[2]), createdAt, startKey: String(createdAt / 1000), commandLine: commandLine || null });
  }
  if (!sawSelf) throw new IdentityUnavailable("Process query output was incomplete.");
  return { processes, children: new Map() };
}

/**
 * @param {ProcessQuery} request
 * @param {{ spawnImpl?: typeof import("node:child_process").spawn, timeoutMs?: number, psPath?: string }} [options]
 * @returns {Promise<ProcessSnapshot>}
 */
export function darwinQuery(request, { spawnImpl, timeoutMs, psPath = PS_PATH } = {}) {
  // Children of a PID are only needed where orphans keep their parent PID (Windows).
  if (request.parentPids.length > 0) return Promise.reject(new IdentityUnavailable("Child lookup is not supported on macOS."));
  return runQuery({
    command: psPath,
    args: darwinQueryArgs(request.pids),
    env: PS_ENV,
    spawnImpl,
    timeoutMs,
    // ps exits 1 when one of the PIDs is not running; the row for this process decides instead.
    parse: (output) => parseDarwinQuery(output, request),
  });
}

/**
 * The start key of one PID, read synchronously (right after a spawn, while the PID is ours), or null.
 * @param {number} pid
 * @param {{ spawnSyncImpl?: typeof spawnSync, psPath?: string }} [options]
 */
export function readDarwinStartKey(pid, { spawnSyncImpl = spawnSync, psPath = PS_PATH } = {}) {
  if (!validPid(pid)) return null;
  const result = spawnSyncImpl(psPath, ["-o", "lstart=", "-p", String(pid)], {
    env: PS_ENV,
    encoding: "utf8",
    timeout: START_KEY_TIMEOUT_MS,
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.error || result.status !== 0) return null;
  const createdAt = parseLstart(String(result.stdout));
  return createdAt == null ? null : String(createdAt / 1000);
}

/**
 * The boot session UUID (`kern.bootsessionuuid`), or null. Never rejects.
 * @param {{ spawnImpl?: typeof import("node:child_process").spawn, timeoutMs?: number, sysctlPath?: string }} [options]
 * @returns {Promise<string | null>}
 */
export function readDarwinBootId({ spawnImpl, timeoutMs = 5_000, sysctlPath = SYSCTL_PATH } = {}) {
  return runQuery({
    command: sysctlPath,
    args: ["-n", "kern.bootsessionuuid"],
    spawnImpl,
    timeoutMs,
    parse: (output, code) => {
      const id = output.trim();
      return code === 0 && BOOT_SESSION.test(id) ? `darwin-${id.toLowerCase()}` : null;
    },
  }).catch(() => null);
}
