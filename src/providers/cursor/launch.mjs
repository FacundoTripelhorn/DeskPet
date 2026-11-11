import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

/** @param {string} name */
function versionKey(name) {
  const datePart = name.split("-")[0];
  const parts = datePart.split(".");
  if (parts.length !== 3) return -1;
  const [year, month, day] = parts;
  return Number(year + month.padStart(2, "0") + day.padStart(2, "0"));
}

/** @param {string[]} names */
function findOnPath(names) {
  const entries = (process.env.PATH || "").split(delimiter).filter(Boolean);
  for (const entry of entries) {
    for (const name of names) {
      const candidate = join(entry, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Launch `agent acp` with an explicit argv and no shell.
 * On native Windows the official `agent` command is a .cmd/.ps1 wrapper.
 * Node cannot execute that wrapper without a shell, so this resolves the
 * same node.exe + index.js pair the wrapper executes.
 */
export function resolveAgentLaunch() {
  if (process.platform !== "win32") {
    const binary = findOnPath(["agent", "cursor-agent"]);
    if (!binary) {
      throw new Error("Cursor CLI `agent` was not found on PATH. Official install: https://cursor.com/docs/cli/installation");
    }
    return { command: binary, args: ["acp"], note: "direct-binary" };
  }

  const wrapper = findOnPath(["agent.cmd", "agent.ps1", "cursor-agent.cmd", "cursor-agent.ps1"]);
  if (!wrapper) {
    throw new Error(
      "Cursor CLI `agent` was not found on PATH. Official native Windows install: irm 'https://cursor.com/install?win32=true' | iex",
    );
  }

  const root = dirname(wrapper);
  const versionsDir = join(root, "versions");
  if (!existsSync(versionsDir)) {
    throw new Error(`Cursor CLI wrapper found at ${wrapper}, but ${versionsDir} does not exist. Refusing to install software.`);
  }

  const versions = readdirSync(versionsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{4}\.\d{1,2}\.\d{1,2}(-\d{2}-\d{2}-\d{2})?-[a-f0-9]+$/.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => versionKey(b) - versionKey(a) || b.localeCompare(a));

  if (versions.length === 0) {
    throw new Error(`No Cursor CLI version directories in ${versionsDir}. Refusing to install software.`);
  }

  const selected = versions[0];
  const command = join(versionsDir, selected, "node.exe");
  const indexJs = join(versionsDir, selected, "index.js");
  if (!existsSync(command) || !existsSync(indexJs)) {
    throw new Error(`Resolved Cursor CLI version ${selected}, but node.exe or index.js is missing. Refusing to install software.`);
  }

  return { command, args: [indexJs, "acp"], note: `windows-wrapper-resolution:${selected}` };
}

/**
 * What `spawnCursorAgent` runs: command, argv and environment, without starting anything.
 * The process-lifetime guard (Issue #52) starts the same command through `agent-guard.mjs`.
 */
export function agentSpawnSpec() {
  const launch = resolveAgentLaunch();
  const env = { ...process.env };
  if (!env.CURSOR_INVOKED_AS) env.CURSOR_INVOKED_AS = "agent";
  if (process.platform === "win32" && !env.NODE_COMPILE_CACHE && env.LOCALAPPDATA) {
    env.NODE_COMPILE_CACHE = join(env.LOCALAPPDATA, "cursor-compile-cache");
  }
  return { command: launch.command, args: launch.args, env, launch };
}

/** @param {string} cwd */
export function spawnCursorAgent(cwd) {
  const spec = agentSpawnSpec();
  const child = /** @type {import("node:child_process").ChildProcessWithoutNullStreams & { launch: typeof spec.launch }} */ (spawn(spec.command, spec.args, {
    cwd,
    env: spec.env,
    shell: false,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  }));
  child.launch = spec.launch;
  return child;
}
