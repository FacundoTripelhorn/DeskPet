/**
 * The guard's command line (agent-guard.mjs): `--deskpet-guard=<token> --parent=<pid>
 * --spec=<base64 JSON {command, args, graceMs, stripRunAsNode, startTimeoutMs, openTimeoutMs}>`.
 * Anything malformed is refused as a whole, so the guard never starts a half-described agent.
 */

const DEFAULT_GRACE_MS = 5_000;
const DEFAULT_START_TIMEOUT_MS = 30_000;
const DEFAULT_OPEN_TIMEOUT_MS = 120_000;
const TOKEN_PATTERN = /^[a-f0-9]{32}$/;
const ARG_PATTERN = /^--(deskpet-guard|parent|spec)=(.*)$/s;
const Arg = Object.freeze({ TOKEN: "deskpet-guard", PARENT: "parent", SPEC: "spec" });
/** Variables that would tie the agent to the guard's own IPC channel. */
const CHANNEL_ENV = Object.freeze(["NODE_CHANNEL_FD", "NODE_CHANNEL_SERIALIZATION_MODE", "NODE_UNIQUE_ID"]);
const RUN_AS_NODE_ENV = "ELECTRON_RUN_AS_NODE";

/**
 * @typedef {{
 *   token: string, parent: number, command: string, args: string[], graceMs: number,
 *   startTimeoutMs: number, openTimeoutMs: number, stripRunAsNode: boolean,
 * }} GuardOptions
 */

/** @param {unknown} value @param {number} fallback */
function duration(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** @param {string | undefined} encoded @returns {Record<string, unknown> | null} */
function decodeSpec(encoded) {
  let spec;
  try {
    spec = JSON.parse(Buffer.from(encoded ?? "", "base64").toString("utf8"));
  } catch {
    // Not base64 JSON: the whole command line is refused below.
    return null;
  }
  if (!spec || typeof spec !== "object" || typeof spec.command !== "string" || !spec.command) return null;
  if (!Array.isArray(spec.args) || !spec.args.every((/** @type {unknown} */ arg) => typeof arg === "string")) return null;
  return spec;
}

/** @param {string[]} argv @returns {GuardOptions | null} */
export function parseGuardArgs(argv) {
  /** @type {Record<string, string>} */
  const values = {};
  for (const arg of argv) {
    const match = ARG_PATTERN.exec(arg);
    if (match) values[match[1]] = match[2];
  }
  const token = values[Arg.TOKEN] ?? "";
  if (!TOKEN_PATTERN.test(token)) return null;
  const parent = Number(values[Arg.PARENT]);
  if (!Number.isSafeInteger(parent) || parent <= 0) return null;
  const spec = decodeSpec(values[Arg.SPEC]);
  if (!spec) return null;
  return {
    token,
    parent,
    command: /** @type {string} */ (spec.command),
    args: /** @type {string[]} */ (spec.args),
    graceMs: duration(spec.graceMs, DEFAULT_GRACE_MS),
    startTimeoutMs: duration(spec.startTimeoutMs, DEFAULT_START_TIMEOUT_MS),
    openTimeoutMs: duration(spec.openTimeoutMs, DEFAULT_OPEN_TIMEOUT_MS),
    stripRunAsNode: spec.stripRunAsNode === true,
  };
}

/** The agent's environment: the guard's own, without its IPC channel. @param {NodeJS.ProcessEnv} source @param {boolean} stripRunAsNode */
export function agentEnv(source, stripRunAsNode) {
  const env = { ...source };
  for (const key of CHANNEL_ENV) delete env[key];
  if (stripRunAsNode) delete env[RUN_AS_NODE_ENV];
  return env;
}
