/**
 * The stand-in for `agent acp` (fake-agent.cjs), installed where DeskPet's own launcher looks for
 * Cursor's CLI, and the process checks the end-to-end tests make on it.
 *
 * DeskPet resolves `agent` exactly as it does on a real machine (src/providers/cursor/launch.mjs):
 * on Windows an `agent.cmd` wrapper on PATH next to `versions/<version>/node.exe` and `index.js`,
 * elsewhere an `agent` executable on PATH. Every process the stand-in starts writes `<pid>.json`
 * into the folder named by `AGENT_DIR_ENV`.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const FAKE_AGENT = path.join(here, "fake-agent.cjs");

/** Read by fake-agent.cjs. */
export const AGENT_DIR_ENV = "DESKPET_E2E_AGENT_DIR";
/** A folder name `resolveAgentLaunch` accepts as a Cursor CLI version. */
const WINDOWS_VERSION = "2026.1.1-e2e0";
const WINDOWS = "win32";
const PID_FILE = /^(\d+)\.json$/;
/** `process.kill(pid, 0)` throws this when the process exists but may not be signalled. */
const NOT_PERMITTED = "EPERM";
const POLL_MS = 100;

export interface AgentProcess {
  pid: number;
  cwd: string;
}

/** Hard-link node where it can (same volume), copy it otherwise. */
function placeNode(target: string): void {
  try {
    linkSync(process.execPath, target);
  } catch {
    copyFileSync(process.execPath, target);
  }
}

/**
 * Install the stand-in under `bin` and return the folder to put first on PATH.
 * The wrapper on Windows is never run: DeskPet starts `node.exe index.js acp` itself.
 */
export function installFakeAgent(bin: string): string {
  mkdirSync(bin, { recursive: true });
  if (process.platform === WINDOWS) {
    const version = path.join(bin, "versions", WINDOWS_VERSION);
    mkdirSync(version, { recursive: true });
    writeFileSync(path.join(bin, "agent.cmd"), "@echo off\r\nexit /b 1\r\n");
    placeNode(path.join(version, "node.exe"));
    copyFileSync(FAKE_AGENT, path.join(version, "index.js"));
  } else {
    const script = `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_AGENT)} "$@"\n`;
    writeFileSync(path.join(bin, "agent"), script, { mode: 0o755 });
  }
  return bin;
}

/** Every stand-in process DeskPet has started so far, oldest first. */
export function startedAgents(dir: string): AgentProcess[] {
  return readdirSync(dir)
    .filter((name) => PID_FILE.test(name))
    .map((name) => JSON.parse(readFileSync(path.join(dir, name), "utf8")) as AgentProcess)
    .sort((a, b) => a.pid - b.pid);
}

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === NOT_PERMITTED;
  }
}

export function runningAgents(dir: string): AgentProcess[] {
  return startedAgents(dir).filter((agent) => isRunning(agent.pid));
}

/** A folder's canonical path: long names on Windows, no symlinks. */
export function canonical(folder: string): string {
  return realpathSync.native(folder);
}

/** The stand-ins started in this folder, oldest first. */
export function agentsIn(dir: string, folder: string): AgentProcess[] {
  const wanted = canonical(folder);
  return startedAgents(dir).filter((agent) => canonical(agent.cwd) === wanted);
}

/** End one process by its PID, as Task Manager's End task would. Never by name. */
export function endProcess(pid: number): void {
  if (isRunning(pid)) process.kill(pid, "SIGKILL");
}

/** Wait until `check` is true, or fail with `label` after `timeoutMs`. */
export async function until(check: () => boolean, label: string, timeoutMs = 15_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

/**
 * For a failure message: the processes whose command line names `marker` or whose PID is in
 * `pids`, with their parents. Windows only (one fixed CIM query); elsewhere a short note.
 */
export function describeProcesses(marker: string, pids: number[]): string {
  if (process.platform !== WINDOWS) return `(process listing only on Windows; running: ${pids.filter(isRunning).join(", ") || "none"})`;
  const ids = pids.filter((pid) => Number.isSafeInteger(pid)).join(",") || "0";
  const script = [
    `$ids = @(${ids})`,
    "Get-CimInstance Win32_Process | Where-Object { $ids -contains $_.ProcessId -or $_.CommandLine -like $env:DESKPET_E2E_MARKER }",
    "| ForEach-Object { '{0} {1} parent={2} {3}' -f $_.ProcessId, $_.Name, $_.ParentProcessId, ($_.CommandLine -replace '\\s+', ' ').Substring(0, [Math]::Min(160, ($_.CommandLine + '').Length)) }",
  ].join(" ");
  try {
    return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8",
      env: { ...process.env, DESKPET_E2E_MARKER: `*${marker}*` },
      windowsHide: true,
      timeout: 30_000,
    });
  } catch (error) {
    return `(process listing failed: ${(error as Error).message})`;
  }
}
