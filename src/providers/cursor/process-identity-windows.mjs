import { join } from "node:path";
import { IdentityUnavailable, runQuery, validPid } from "./process-query.mjs";

/**
 * Windows process queries for process-identity.mjs: one fixed CIM call through PowerShell, and
 * the kernel boot counter through reg.exe. Both run a system tool by absolute path with a fixed
 * argv and no shell.
 */

/** @typedef {import("./process-identity.mjs").ProcessInfo} ProcessInfo */
/** @typedef {import("./process-identity.mjs").ProcessQuery} ProcessQuery */
/** @typedef {import("./process-identity.mjs").ProcessSnapshot} ProcessSnapshot */

const POWERSHELL_FIELDS = "if ($null -eq $_.CommandLine) { $c='-' } else { $c=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_.CommandLine)) }; "
  + "if ($null -eq $_.CreationDate) { $t='-' } else { $t=$_.CreationDate.ToUniversalTime().ToFileTimeUtc() }; "
  + "'P|{0}|{1}|{2}|{3}' -f $_.ProcessId,$_.ParentProcessId,$t,$c";

const QUERY_END = "END";
const ROW_PREFIX = "P|";
const NO_VALUE = "-";

/**
 * The single-line, double-quote-free PowerShell script for a WQL filter built from integers only.
 * @param {ProcessQuery} request
 */
export function windowsQueryScript({ pids, parentPids }) {
  const clauses = [...pids.map((pid) => `ProcessId = ${pid}`), ...parentPids.map((pid) => `ParentProcessId = ${pid}`)];
  return `$ErrorActionPreference='Stop'; Get-CimInstance -ClassName Win32_Process -Filter '${clauses.join(" OR ")}' | ForEach-Object { ${POWERSHELL_FIELDS} }; '${QUERY_END}'`;
}

/**
 * FILETIME (100 ns since 1601-01-01 UTC) as Unix milliseconds.
 * @param {string} text
 */
function fileTimeToMs(text) {
  if (!/^\d+$/.test(text)) return null;
  return Number((BigInt(text) - 116444736000000000n) / 10000n);
}

/**
 * @param {string} output
 * @param {ProcessQuery} request
 * @returns {ProcessSnapshot}
 */
export function parseWindowsQuery(output, { pids, parentPids }) {
  const lines = String(output).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.at(-1) !== QUERY_END) throw new IdentityUnavailable("Process query output was incomplete.");
  /** @type {Map<number, ProcessInfo>} */
  const processes = new Map();
  /** @type {Map<number, ProcessInfo[]>} */
  const children = new Map(parentPids.map((pid) => [pid, []]));
  const wanted = new Set(pids);
  for (const line of lines) {
    if (!line.startsWith(ROW_PREFIX)) continue;
    const [, pidText, ppidText, created, command] = line.split("|");
    const pid = Number(pidText);
    const ppid = Number(ppidText);
    if (!validPid(pid) || !Number.isSafeInteger(ppid)) throw new IdentityUnavailable("Process query output was malformed.");
    /** @type {ProcessInfo} */
    const info = {
      pid,
      ppid,
      createdAt: created === NO_VALUE ? null : fileTimeToMs(created),
      startKey: null,
      commandLine: command === NO_VALUE || command == null ? null : Buffer.from(command, "base64").toString("utf8"),
    };
    if (wanted.has(pid)) processes.set(pid, info);
    children.get(ppid)?.push(info);
  }
  return { processes, children };
}

function systemRoot() {
  return process.env.SystemRoot || process.env.windir || "C:\\Windows";
}

/**
 * @param {ProcessQuery} request
 * @param {{ spawnImpl?: typeof import("node:child_process").spawn, timeoutMs?: number }} [options]
 * @returns {Promise<ProcessSnapshot>}
 */
export function windowsQuery(request, { spawnImpl, timeoutMs } = {}) {
  return runQuery({
    command: join(systemRoot(), "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", windowsQueryScript(request)],
    spawnImpl,
    timeoutMs,
    parse: (output, code) => {
      if (code !== 0) throw new IdentityUnavailable("Process query failed.");
      return parseWindowsQuery(output, request);
    },
  });
}

/**
 * The kernel's boot counter (`PrefetchParameters\BootId`), or null. Never rejects.
 * @param {{ spawnImpl?: typeof import("node:child_process").spawn, timeoutMs?: number }} [options]
 * @returns {Promise<string | null>}
 */
export function readWindowsBootId({ spawnImpl, timeoutMs = 5_000 } = {}) {
  return runQuery({
    command: join(systemRoot(), "System32", "reg.exe"),
    args: ["query", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters", "/v", "BootId"],
    spawnImpl,
    timeoutMs,
    parse: (output, code) => {
      const match = /BootId\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(output);
      return code === 0 && match ? `win-${match[1].toLowerCase()}` : null;
    },
  }).catch(() => null);
}
