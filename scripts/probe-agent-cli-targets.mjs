/**
 * The agent CLI launches `scripts/probe-agent-cli.mjs` can compare: what DeskPet runs today and
 * the two documented ways to start Grok Build's ACP server. Explicit argv, never a shell.
 */
import { spawn } from "node:child_process";
import { grokBinary } from "./probe-agent-cli-layout.mjs";

/** @typedef {import("./probe-agent-cli-layout.mjs").LayoutIo} LayoutIo */

export const TargetId = Object.freeze({
  /** `resolveAgentLaunch()`: the legacy CLI's node.exe and index.js, or whatever it finds first. */
  DESKPET: "deskpet-launcher",
  /** `grok agent --no-leader stdio`: one process per connection, no shared leader. */
  GROK_STDIO: "grok-stdio",
  /** `agent acp` on a Grok Build install: the alias the channel switch keeps working. */
  AGENT_ACP: "agent-acp",
});
export const TARGET_IDS = Object.freeze(Object.values(TargetId));
/** Credentials that would bypass the CLI's own login; the probe tests the login the CLI holds. */
const STRIPPED_ENV = Object.freeze(["XAI_API_KEY"]);
const VERSION_ARGS = Object.freeze(["--version"]);

/**
 * @typedef {{
 *   id: string, available: boolean, command: string, args: string[],
 *   env: Record<string, string | undefined>, versionArgs: string[] | null,
 * }} Target
 */

/** @param {LayoutIo} io @param {string[]} names */
function firstBinary(io, names) {
  return names.map((name) => grokBinary(io, name)).find((path) => io.exists(path)) ?? null;
}

/** @param {Record<string, string | undefined>} env */
export function grokEnv(env) {
  const copy = { ...env };
  for (const name of STRIPPED_ENV) delete copy[name];
  return copy;
}

/**
 * @param {() => { command: string, args: string[], env: Record<string, string | undefined> }} deskpetSpec
 * @returns {Target}
 */
function deskpetTarget(deskpetSpec) {
  try {
    const spec = deskpetSpec();
    return { id: TargetId.DESKPET, available: true, command: spec.command, args: spec.args, env: spec.env, versionArgs: null };
  } catch {
    return { id: TargetId.DESKPET, available: false, command: "", args: [], env: {}, versionArgs: null };
  }
}

/**
 * @param {{ io: LayoutIo, id: string, names: string[], args: string[] }} spec
 * @returns {Target}
 */
function grokTarget({ io, id, names, args }) {
  const command = firstBinary(io, names);
  return {
    id,
    available: command != null,
    command: command ?? "",
    args: command ? args : [],
    env: grokEnv(io.env),
    versionArgs: command ? [...VERSION_ARGS] : null,
  };
}

/**
 * Every launch the probe knows, available or not.
 * @param {LayoutIo} io
 * @param {() => { command: string, args: string[], env: Record<string, string | undefined> }} deskpetSpec
 * @returns {Target[]}
 */
export function buildTargets(io, deskpetSpec) {
  return [
    deskpetTarget(deskpetSpec),
    grokTarget({ io, id: TargetId.GROK_STDIO, names: ["grok", "agent-host"], args: ["agent", "--no-leader", "stdio"] }),
    grokTarget({ io, id: TargetId.AGENT_ACP, names: ["agent", "agent-host"], args: ["acp"] }),
  ];
}

/**
 * Merge global CLI flags into a target argv. A Node script path stays first
 * (`node index.js --trust acp`); otherwise flags precede the command
 * (`agent-host --trust acp`).
 * @param {string[]} base @param {string[]} extra
 */
export function mergeSpawnArgs(base, extra) {
  if (extra.length === 0) return [...base];
  const copy = [...base];
  if (typeof copy[0] === "string" && /\.m?js$/i.test(copy[0])) {
    copy.splice(1, 0, ...extra);
    return copy;
  }
  return [...extra, ...copy];
}

/**
 * @param {Target} target @param {string[]} [extraArgs] Global CLI flags for that process.
 * @returns {(cwd: string) => import("node:child_process").ChildProcessWithoutNullStreams}
 */
export function targetSpawner(target, extraArgs = []) {
  return (cwd) => spawn(target.command, mergeSpawnArgs(target.args, extraArgs), {
    cwd,
    env: target.env,
    shell: false,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
}
