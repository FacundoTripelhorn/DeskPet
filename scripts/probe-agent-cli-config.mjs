/**
 * Spawn-free configuration facts for `scripts/probe-agent-cli.mjs`: settings an agent CLI may
 * import or honour that could approve a tool call without asking. Prints presence, counts and
 * permission modes only, never rule text, server names or values from the environment.
 */
import { homeDir, pathApi } from "./probe-agent-cli-layout.mjs";

/** @typedef {import("./probe-agent-cli-layout.mjs").LayoutIo} LayoutIo */
/** @typedef {import("./probe-agent-cli-layout.mjs").Facts} Facts */

export const FileState = Object.freeze({ ABSENT: "absent", PRESENT: "present", UNREADABLE: "unreadable" });
/** Presence only: an API key bypasses the CLI's own login, and a home override moves its config. */
const WATCHED_ENV = Object.freeze(["XAI_API_KEY", "CURSOR_API_KEY", "GROK_HOME"]);

/**
 * @param {LayoutIo} io @param {string} path
 * @returns {{ state: string, value: any }}
 */
export function readJson(io, path) {
  const text = io.readText(path);
  if (text == null) return { state: FileState.ABSENT, value: null };
  try {
    return { state: FileState.PRESENT, value: JSON.parse(text) };
  } catch {
    return { state: FileState.UNREADABLE, value: null };
  }
}

/** @param {unknown} value */
function count(value) {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === "object") return Object.keys(value).length;
  return 0;
}

/**
 * A Claude Code settings file: its permission mode, rule counts and hook events.
 * @param {string} prefix @param {{ state: string, value: any }} file @returns {Facts}
 */
export function claudeSettingsFacts(prefix, file) {
  const permissions = file.value?.permissions;
  return [
    [prefix, file.state],
    [`${prefix}.defaultMode`, typeof permissions?.defaultMode === "string" ? permissions.defaultMode : null],
    [`${prefix}.allowRules`, count(permissions?.allow)],
    [`${prefix}.askRules`, count(permissions?.ask)],
    [`${prefix}.denyRules`, count(permissions?.deny)],
    [`${prefix}.hookEvents`, count(file.value?.hooks)],
    [`${prefix}.mcpServers`, count(file.value?.mcpServers)],
  ];
}

/**
 * The legacy Cursor CLI's permission file (`cli-config.json` or a project's `cli.json`).
 * @param {string} prefix @param {{ state: string, value: any }} file @returns {Facts}
 */
export function cursorCliFacts(prefix, file) {
  const permissions = file.value?.permissions;
  return [
    [prefix, file.state],
    [`${prefix}.allowRules`, count(permissions?.allow)],
    [`${prefix}.denyRules`, count(permissions?.deny)],
  ];
}

/** Settings in the user's home that Grok Build imports or the legacy CLI honours. @param {LayoutIo} io @returns {Facts} */
export function userConfigFacts(io) {
  const path = pathApi(io);
  const home = homeDir(io);
  const claudeDir = path.join(home, ".claude");
  const cursorDir = path.join(home, ".cursor");
  return [
    ...claudeSettingsFacts("claude.settings", readJson(io, path.join(claudeDir, "settings.json"))),
    ["claude.json.mcpServers", count(readJson(io, path.join(home, ".claude.json")).value?.mcpServers)],
    ["claude.skills", io.exists(path.join(claudeDir, "skills"))],
    ["claude.agents", io.exists(path.join(claudeDir, "agents"))],
    ...cursorCliFacts("cursor.cliConfig", readJson(io, path.join(cursorDir, "cli-config.json"))),
    ["cursor.hooks", readJson(io, path.join(cursorDir, "hooks.json")).state],
    ["cursor.mcpServers", count(readJson(io, path.join(cursorDir, "mcp.json")).value?.mcpServers)],
  ];
}

/** The same settings in the folder the probe was run from. @param {LayoutIo} io @returns {Facts} */
export function projectConfigFacts(io) {
  const path = pathApi(io);
  return [
    ...claudeSettingsFacts("project.claude.settings", readJson(io, path.join(io.cwd, ".claude", "settings.json"))),
    ...claudeSettingsFacts("project.claude.local", readJson(io, path.join(io.cwd, ".claude", "settings.local.json"))),
    ["project.mcpJson.servers", count(readJson(io, path.join(io.cwd, ".mcp.json")).value?.mcpServers)],
    ...cursorCliFacts("project.cursor.cli", readJson(io, path.join(io.cwd, ".cursor", "cli.json"))),
  ];
}

/** @param {LayoutIo} io @returns {Facts} */
export function envFacts(io) {
  return WATCHED_ENV.map((name) => [`env.${name}`, Boolean(io.env[name])]);
}

/** @param {LayoutIo} io @returns {Facts} */
export function configFacts(io) {
  return [...userConfigFacts(io), ...projectConfigFacts(io), ...envFacts(io)];
}
