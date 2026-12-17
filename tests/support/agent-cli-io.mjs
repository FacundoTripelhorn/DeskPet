import { win32 } from "node:path";

/**
 * An in-memory Windows machine for the spawn-free stages of `scripts/probe-agent-cli.mjs`:
 * files with their text, folders, environment, and what DeskPet's launcher resolves.
 */

export const USER = "C:\\Users\\Pat";
export const LOCAL = `${USER}\\AppData\\Local`;
export const LEGACY_DIR = `${LOCAL}\\cursor-agent`;
export const GROK_HOME_DIR = `${USER}\\.grok`;
export const GROK_BIN = `${GROK_HOME_DIR}\\bin`;
export const PROJECT = "C:\\work\\project";
export const LEGACY_WRAPPER = "@echo off\r\npowershell.exe -NoProfile -File \"%SCRIPT_DIR%\\cursor-agent.ps1\" %*\r\n";
export const SWITCHED_WRAPPER = "@echo off\r\n\"%USERPROFILE%\\.grok\\bin\\agent-host.exe\" %*\r\n";
export const LEGACY_VERSION = "2026.12.15-abc1234";
export const LEGACY_LAUNCH = Object.freeze({
  command: `${LEGACY_DIR}\\versions\\${LEGACY_VERSION}\\node.exe`,
  args: [`${LEGACY_DIR}\\versions\\${LEGACY_VERSION}\\index.js`, "acp"],
  note: `windows-wrapper-resolution:${LEGACY_VERSION}`,
});

/** @param {string} path */
const key = (path) => win32.normalize(path).toLowerCase();

/**
 * @param {{
 *   files?: Record<string, string>, dirs?: string[], env?: Record<string, string>,
 *   launch?: { command: string, args: string[], note: string } | null, cwd?: string,
 * }} [spec]
 * @returns {import("../../scripts/probe-agent-cli-layout.mjs").LayoutIo}
 */
export function fakeWindowsIo({ files = {}, dirs = [], env = {}, launch = null, cwd = PROJECT } = {}) {
  const texts = new Map(Object.entries(files).map(([path, text]) => [key(path), text]));
  const folders = new Set(dirs.map(key));
  for (const path of [...texts.keys(), ...folders]) {
    for (let dir = win32.dirname(path); dir !== win32.dirname(dir); dir = win32.dirname(dir)) folders.add(dir);
  }
  return {
    env: { USERPROFILE: USER, LOCALAPPDATA: LOCAL, PATH: "", ...env },
    platform: "win32",
    cwd,
    exists: (path) => texts.has(key(path)) || folders.has(key(path)),
    readText: (path) => texts.get(key(path)) ?? null,
    listDirs: (path) => {
      const parent = key(path);
      if (!folders.has(parent)) return null;
      return [...folders].filter((dir) => win32.dirname(dir) === parent && dir !== parent).map((dir) => win32.basename(dir));
    },
    resolveLaunch: () => {
      if (!launch) throw new Error("Cursor CLI `agent` was not found on PATH.");
      return launch;
    },
  };
}

/** A machine with only the legacy Cursor CLI, as DeskPet expects today. */
export function legacyMachine() {
  return fakeWindowsIo({
    files: { [`${LEGACY_DIR}\\cursor-agent.cmd`]: LEGACY_WRAPPER, [`${LEGACY_DIR}\\agent.cmd`]: LEGACY_WRAPPER, [`${LEGACY_DIR}\\agent.ps1`]: "" },
    dirs: [`${LEGACY_DIR}\\versions\\2026.11.02-0aa11bb`, `${LEGACY_DIR}\\versions\\${LEGACY_VERSION}`],
    env: { PATH: `C:\\Windows\\System32;${LEGACY_DIR}` },
    launch: LEGACY_LAUNCH,
  });
}

/** After `cursor-agent update --channel grok`: wrappers point at agent-host, old versions remain. */
export function switchedMachine() {
  return fakeWindowsIo({
    files: {
      [`${LEGACY_DIR}\\cursor-agent.cmd`]: SWITCHED_WRAPPER,
      [`${LEGACY_DIR}\\agent.cmd`]: SWITCHED_WRAPPER,
      [`${GROK_BIN}\\agent-host.exe`]: "",
      [`${GROK_BIN}\\grok.exe`]: "",
      [`${GROK_BIN}\\agent.exe`]: "",
      [`${GROK_HOME_DIR}\\config.toml`]: "permission_mode = \"ask\"\napi_key = \"not-a-real-key\"\n\n[compat.claude]\nenabled = true\n",
    },
    dirs: [`${LEGACY_DIR}\\versions\\${LEGACY_VERSION}`, `${LEGACY_DIR}\\versions\\pending-launchers`, `${GROK_HOME_DIR}\\agent-host\\sessions\\s1`],
    env: { PATH: `${GROK_BIN};${LEGACY_DIR}`, XAI_API_KEY: "not-a-real-key" },
    launch: LEGACY_LAUNCH,
  });
}

/** A fresh Grok Build install: no legacy folder at all. */
export function freshGrokMachine() {
  return fakeWindowsIo({
    files: { [`${GROK_BIN}\\agent-host.exe`]: "", [`${GROK_BIN}\\grok.exe`]: "", [`${GROK_BIN}\\agent.exe`]: "" },
    env: { PATH: GROK_BIN },
  });
}
