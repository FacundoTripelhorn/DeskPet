/**
 * Pure formatting for `scripts/probe-agent-cli.mjs`. Every printed value is a boolean, a finite
 * number or a short token: never a path, a transcript, an account field or raw provider text.
 */
import { CURSOR_LOGIN } from "../src/providers/cursor/adapter-protocol.mjs";
import { Platform } from "../src/providers/cursor/process-facts.mjs";
import { AGENT_COMMAND_LINE } from "../src/providers/cursor/process-identity.mjs";

/** How each fact is labelled in `docs/design.md`. */
export const Verdict = Object.freeze({
  CONFIRMED: "confirmed",
  NOT_VERIFIED: "not-verified",
  NOT_SUPPORTED: "not-supported",
});

/** Grok Build's login reuse from `grok login`. */
export const CACHED_TOKEN = "cached_token";
/** Offered by Grok Build; the probe reports it and never selects it. */
export const API_KEY_AUTH = "xai.api_key";
/** Preference order: a login the CLI already holds, never an API key. */
const AUTH_PREFERENCE = Object.freeze([CACHED_TOKEN, CURSOR_LOGIN]);

export const REDACTED = "[redacted]";
export const ABSENT = "absent";
export const NONE = "none";

const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,63}$/;
const SAFE_NAME = /^_?[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/;
const STDIO_TAIL = /(?:^|\s)"?stdio"?\s*$/;

/** @param {unknown} value */
export function safeToken(value) {
  return typeof value === "string" && SAFE_TOKEN.test(value) ? value : REDACTED;
}

/** A protocol name (method, capability key): letters, digits, `._/-`, no spaces or drive letters. @param {unknown} value */
export function safeName(value) {
  return typeof value === "string" && SAFE_NAME.test(value) && !value.includes("..") ? value : REDACTED;
}

/** Protocol names that already passed `safeName`, printed as one sorted list. */
export class NameList {
  /** @param {Iterable<unknown>} names */
  constructor(names) {
    this.names = [...new Set([...names].map(safeName))].sort();
  }
}

/** @param {unknown} value @returns {string} */
function factValue(value) {
  if (value instanceof NameList) return value.names.length === 0 ? NONE : value.names.join(",");
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : REDACTED;
  if (value == null) return ABSENT;
  if (Array.isArray(value)) return value.length === 0 ? NONE : value.map(factValue).join(",");
  return safeToken(value);
}

/** @param {string} key @param {unknown} value */
export function formatFact(key, value) {
  return `${key}=${factValue(value)}`;
}

/** @param {Array<[string, unknown]>} facts */
export function formatFacts(facts) {
  return facts.map(([key, value]) => formatFact(key, value));
}

/** The keys of an object, or null when it is not one. @param {unknown} value */
export function objectKeys(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return new NameList(Object.keys(value));
}

/** Keys whose value is exactly `true`. @param {unknown} value */
export function trueKeys(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return new NameList(Object.entries(value).filter(([, flag]) => flag === true).map(([key]) => key));
}

/** @param {unknown} authMethods @returns {string[]} */
export function authMethodIds(authMethods) {
  if (!Array.isArray(authMethods)) return [];
  const ids = authMethods.map((method) => (method && typeof method === "object" ? safeToken(method.id) : REDACTED));
  return [...new Set(ids)].sort();
}

/** @param {string[]} ids @returns {string | null} */
export function chooseAuthMethod(ids) {
  return AUTH_PREFERENCE.find((id) => ids.includes(id)) ?? null;
}

/**
 * What an `initialize` result says, as facts. `_meta` values are never printed, only its keys
 * and the default auth id.
 * @param {string} prefix @param {any} result @returns {Array<[string, unknown]>}
 */
export function initializeFacts(prefix, result) {
  const caps = result?.agentCapabilities ?? {};
  const meta = result?._meta ?? {};
  const ids = authMethodIds(result?.authMethods);
  return [
    [`${prefix}.protocolVersion`, result?.protocolVersion],
    [`${prefix}.agentInfo.name`, result?.agentInfo?.name],
    [`${prefix}.agentInfo.version`, result?.agentInfo?.version],
    [`${prefix}.loadSession`, caps.loadSession === true],
    [`${prefix}.sessionCapabilities`, objectKeys(caps.sessionCapabilities)],
    [`${prefix}.promptCapabilities`, trueKeys(caps.promptCapabilities)],
    [`${prefix}.mcpCapabilities`, trueKeys(caps.mcpCapabilities)],
    [`${prefix}.agentCapabilities._meta`, objectKeys(caps._meta)],
    [`${prefix}.meta.keys`, objectKeys(result?._meta)],
    [`${prefix}.meta.defaultAuthMethodId`, meta.defaultAuthMethodId],
    [`${prefix}.authMethods`, ids],
    [`${prefix}.auth.chosen`, chooseAuthMethod(ids)],
    [`${prefix}.auth.apiKeyOffered`, ids.includes(API_KEY_AUTH)],
  ];
}

/**
 * Compare two paths as text, case-insensitively on Windows, without touching the disk.
 * @param {unknown} a @param {unknown} b @param {string} [platform]
 */
export function samePathText(a, b, platform = process.platform) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  /** @param {string} text */
  const norm = (text) => {
    const windows = platform === Platform.WINDOWS;
    const trimmed = (windows ? text.replace(/\//g, "\\") : text).replace(/[\\/]+$/, "");
    return windows ? trimmed.toLowerCase() : trimmed;
  };
  return norm(a) === norm(b);
}

/** How a reported working directory relates to the folder the process was started in. */
export const CwdMatch = Object.freeze({ AS_SPAWNED: "as-spawned", CANONICAL: "canonical", OTHER: "other" });

/**
 * @param {{ reported: unknown, spawned: string, canonical: string, platform: string }} input
 * @returns {string | null}
 */
export function cwdMatch({ reported, spawned, canonical, platform }) {
  if (typeof reported !== "string") return null;
  if (samePathText(reported, spawned, platform)) return CwdMatch.AS_SPAWNED;
  if (samePathText(reported, canonical, platform)) return CwdMatch.CANONICAL;
  return CwdMatch.OTHER;
}

/**
 * Whether two agent processes share one agent instance (a leader or daemon), and how each
 * reports its folder: as started (`spawned`, which may be an 8.3 short path on Windows) or
 * resolved (`canonical`).
 * @param {{ first: any, second: any, cwds: [string, string], canonical?: [string, string], platform?: string }} input
 * @returns {Array<[string, unknown]>}
 */
export function sharedInstanceFacts({ first, second, cwds, canonical = cwds, platform = process.platform }) {
  const idA = first?.agentInstanceId;
  const idB = second?.agentInstanceId;
  const reported = typeof idA === "string" && typeof idB === "string";
  return [
    ["instance.idReported", reported],
    ["instance.shared", reported ? idA === idB : null],
    ["instance.firstCwd", cwdMatch({ reported: first?.currentWorkingDirectory, spawned: cwds[0], canonical: canonical[0], platform })],
    ["instance.secondCwd", cwdMatch({ reported: second?.currentWorkingDirectory, spawned: cwds[1], canonical: canonical[1], platform })],
  ];
}

/** The executable's file name from a command line, or `[redacted]`. @param {unknown} commandLine */
export function imageName(commandLine) {
  if (typeof commandLine !== "string" || !commandLine.trim()) return REDACTED;
  const text = commandLine.trim();
  const close = text.indexOf("\"", 1);
  const first = text.startsWith("\"") ? text.slice(1, close < 0 ? undefined : close) : text.split(/\s+/)[0];
  const base = first.split(/[\\/]/).pop() ?? "";
  return safeToken(base.toLowerCase());
}

/**
 * @typedef {{ pid: number, ppid: number, depth: number, commandLine: string | null }} TreeProcess
 * @param {string} prefix @param {TreeProcess[]} tree @returns {Array<[string, unknown]>}
 */
export function processTreeFacts(prefix, tree) {
  const lines = tree.map((entry) => entry.commandLine ?? "");
  return [
    [`${prefix}.count`, tree.length],
    [`${prefix}.maxDepth`, tree.reduce((max, entry) => Math.max(max, entry.depth), 0)],
    [`${prefix}.images`, [...new Set(lines.map(imageName))].sort()],
    [`${prefix}.acpTail`, lines.filter((line) => AGENT_COMMAND_LINE.test(line)).length],
    [`${prefix}.stdioTail`, lines.filter((line) => STDIO_TAIL.test(line)).length],
  ];
}

/** First `x.y.z` version and whether the text says "unified". @param {string} prefix @param {unknown} text */
export function versionFacts(prefix, text) {
  const value = typeof text === "string" ? text : "";
  const version = /\b(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.]+)?)\b/.exec(value)?.[1] ?? null;
  return /** @type {Array<[string, unknown]>} */ ([
    [`${prefix}.version`, version],
    [`${prefix}.unified`, /\bunified\b/i.test(value)],
  ]);
}
