/**
 * Spawn-free install facts for `scripts/probe-agent-cli.mjs`: which agent CLIs are installed,
 * what DeskPet's launcher would run today, and what PATH resolves. Reads directory listings and
 * the CLI wrappers only; prints no path.
 */
import { posix, win32 } from "node:path";
import { Platform } from "../src/providers/cursor/process-facts.mjs";
import { REDACTED, safeToken, samePathText } from "./probe-agent-cli-facts.mjs";

/**
 * @typedef {{
 *   env: Record<string, string | undefined>,
 *   platform: string,
 *   exists: (path: string) => boolean,
 *   readText: (path: string) => string | null,
 *   listDirs: (path: string) => string[] | null,
 *   resolveLaunch: () => { command: string, args: string[], note: string },
 *   cwd: string,
 * }} LayoutIo
 * @typedef {Array<[string, unknown]>} Facts
 */

export const WrapperKind = Object.freeze({ LEGACY: "legacy", SWITCHED: "switched", OTHER: "other", ABSENT: "absent" });
export const LauncherRuns = Object.freeze({ NODE_INDEX: "node-index", DIRECT_BINARY: "direct-binary", OTHER: "other" });
export const Location = Object.freeze({ CURSOR_AGENT_DIR: "cursor-agent-dir", GROK_BIN: "grok-bin", OTHER: "other" });
export const GrokHome = Object.freeze({ DEFAULT: "default", ENV: "env" });
const RESOLVED = "resolved";
const NOT_FOUND = "not-found";
const LEGACY_WRAPPER_TARGET = "cursor-agent.ps1";
const UNIFIED_WRAPPER_TARGET = "agent-host";
const WRAPPER_NOTE_PREFIX = "windows-wrapper-resolution:";
const NODE_IMAGE = /^node(\.exe)?$/i;
/** A dated build folder; the switch also leaves helper folders such as `pending-launchers` beside them. */
const VERSION_DIR = /^\d{4}\.\d{1,2}\.\d{1,2}-/;
const GROK_BINARIES = Object.freeze(["agent-host", "grok", "agent"]);
const PATH_NAMES = Object.freeze(["agent", "cursor-agent", "grok"]);
const WINDOWS_PATH_EXTS = Object.freeze([".com", ".exe", ".bat", ".cmd", ".ps1"]);
/** Settings whose value is a mode or a switch, never a secret. */
const PRINTED_CONFIG_VALUES = new Set(["permission_mode", "default_mode", "use_leader", "auto_update", "channel"]);
const CONFIG_NAME = /^[a-z][a-z0-9_.-]{0,40}$/;
const SECTION_PREFIX = "section:";

/** @param {LayoutIo} io */
export function pathApi(io) {
  return io.platform === Platform.WINDOWS ? win32 : posix;
}

/** @param {LayoutIo} io */
export function homeDir(io) {
  return (io.platform === Platform.WINDOWS ? io.env.USERPROFILE : io.env.HOME) ?? "";
}

/** @param {LayoutIo} io */
export function legacyRoot(io) {
  const path = pathApi(io);
  return io.platform === Platform.WINDOWS
    ? path.join(io.env.LOCALAPPDATA ?? "", "cursor-agent")
    : path.join(homeDir(io), ".local", "share", "cursor-agent");
}

/** @param {LayoutIo} io */
export function grokHome(io) {
  return io.env.GROK_HOME || pathApi(io).join(homeDir(io), ".grok");
}

/** @param {LayoutIo} io @param {string} name */
export function grokBinary(io, name) {
  return pathApi(io).join(grokHome(io), "bin", io.platform === Platform.WINDOWS ? `${name}.exe` : name);
}

/** @param {string | null} text */
export function wrapperKind(text) {
  if (text == null) return WrapperKind.ABSENT;
  if (text.includes(UNIFIED_WRAPPER_TARGET)) return WrapperKind.SWITCHED;
  if (text.includes(LEGACY_WRAPPER_TARGET)) return WrapperKind.LEGACY;
  return WrapperKind.OTHER;
}

/** What `resolveAgentLaunch()` picks today, without its paths. @param {LayoutIo} io @returns {Facts} */
export function launcherFacts(io) {
  let launch;
  try {
    launch = io.resolveLaunch();
  } catch {
    return [["deskpet.launcher", NOT_FOUND]];
  }
  const image = pathApi(io).basename(launch.command);
  const runs = NODE_IMAGE.test(image) ? LauncherRuns.NODE_INDEX
    : launch.note === LauncherRuns.DIRECT_BINARY ? LauncherRuns.DIRECT_BINARY : LauncherRuns.OTHER;
  const version = launch.note.startsWith(WRAPPER_NOTE_PREFIX) ? launch.note.slice(WRAPPER_NOTE_PREFIX.length) : null;
  return [
    ["deskpet.launcher", RESOLVED],
    ["deskpet.launcher.runs", runs],
    ["deskpet.launcher.version", version],
    ["deskpet.launcher.image", safeToken(image.toLowerCase())],
  ];
}

/** @param {LayoutIo} io @returns {Facts} */
export function legacyFacts(io) {
  const root = legacyRoot(io);
  const path = pathApi(io);
  const wrappers = io.platform === Platform.WINDOWS ? ["cursor-agent.cmd", "agent.cmd"] : [];
  return [
    ["legacy.root", io.exists(root)],
    ...wrappers.map((name) => /** @type {[string, unknown]} */ ([`legacy.wrapper.${name}`, wrapperKind(io.readText(path.join(root, name)))])),
    ["legacy.versions", (io.listDirs(path.join(root, "versions")) ?? []).filter((name) => VERSION_DIR.test(name)).length],
  ];
}

/**
 * Top-level keys and `[sections]` of a TOML file, with values only for mode-like settings.
 * @param {string} text @returns {{ names: string[], values: Array<[string, string]> }}
 */
export function tomlOutline(text) {
  /** @type {Set<string>} */
  const names = new Set();
  /** @type {Array<[string, string]>} */
  const values = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const section = /^\[([^\]]+)\]$/.exec(line)?.[1]?.trim();
    if (section) {
      names.add(CONFIG_NAME.test(section) ? `${SECTION_PREFIX}${section}` : REDACTED);
      continue;
    }
    const match = /^([A-Za-z0-9_.-]+)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, value] = match;
    if (!CONFIG_NAME.test(key)) continue;
    names.add(key);
    if (PRINTED_CONFIG_VALUES.has(key)) values.push([key, safeToken(value.replace(/^["']|["']$/g, ""))]);
  }
  return { names: [...names].sort(), values };
}

/** @param {LayoutIo} io @returns {Facts} */
export function grokFacts(io) {
  const home = grokHome(io);
  const path = pathApi(io);
  const config = io.readText(path.join(home, "config.toml"));
  const outline = config == null ? null : tomlOutline(config);
  return [
    ["grok.home", io.env.GROK_HOME ? GrokHome.ENV : GrokHome.DEFAULT],
    ["grok.home.exists", io.exists(home)],
    ["grok.bin", GROK_BINARIES.filter((name) => io.exists(grokBinary(io, name)))],
    ["grok.config", config != null],
    ["grok.config.names", outline?.names ?? null],
    ...(outline?.values ?? []).map(([key, value]) => /** @type {[string, unknown]} */ ([`grok.config.${key}`, value])),
    ["grok.sessions", io.listDirs(path.join(home, "agent-host", "sessions"))?.length ?? 0],
  ];
}

/** @param {LayoutIo} io @param {string} dir */
function locationOf(io, dir) {
  if (samePathText(dir, legacyRoot(io), io.platform)) return Location.CURSOR_AGENT_DIR;
  if (samePathText(dir, pathApi(io).join(grokHome(io), "bin"), io.platform)) return Location.GROK_BIN;
  return Location.OTHER;
}

/** The first PATH hit for a command name, as `location` or `location.ext`. @param {LayoutIo} io @param {string} name */
export function resolveOnPath(io, name) {
  const path = pathApi(io);
  const dirs = (io.env.PATH ?? io.env.Path ?? "").split(path.delimiter).filter(Boolean);
  const exts = io.platform === Platform.WINDOWS ? WINDOWS_PATH_EXTS : [""];
  for (const dir of dirs) {
    const ext = exts.find((candidate) => io.exists(path.join(dir, `${name}${candidate}`)));
    if (ext !== undefined) return `${locationOf(io, dir)}${ext}`;
  }
  return null;
}

/** @param {LayoutIo} io @returns {Facts} */
export function pathFacts(io) {
  return PATH_NAMES.map((name) => [`path.${name}`, resolveOnPath(io, name)]);
}

/** Every spawn-free install fact, in print order. @param {LayoutIo} io @returns {Facts} */
export function layoutFacts(io) {
  return [["platform", io.platform], ...launcherFacts(io), ...legacyFacts(io), ...grokFacts(io), ...pathFacts(io)];
}
