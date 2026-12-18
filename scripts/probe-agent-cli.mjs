#!/usr/bin/env node
/**
 * Agent CLI compatibility probe: what DeskPet would meet on this machine with the legacy Cursor
 * CLI and with Grok Build 2.x. Prints `key=value` facts that are safe to paste into an issue:
 * booleans, counts and short tokens, never a path, a transcript or account data.
 *
 *   node scripts/probe-agent-cli.mjs                     install and config facts; starts nothing
 *   node scripts/probe-agent-cli.mjs --handshake --i-approve-cli-run [--target <id>]
 *                                                        starts each CLI: initialize, authenticate,
 *                                                        process tree, leftovers. No prompt.
 *   node scripts/probe-agent-cli.mjs --live --i-approve-usage [--target <id>]
 *                                                        short prompts: permissions, hostile Claude
 *                                                        auto settings, approval tripwire. Uses usage.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { agentSpawnSpec, resolveAgentLaunch } from "../src/providers/cursor/launch.mjs";
import { SystemError, errorCode } from "../src/providers/cursor/process-facts.mjs";
import { configFacts } from "./probe-agent-cli-config.mjs";
import { formatFacts } from "./probe-agent-cli-facts.mjs";
import { handshakeTarget } from "./probe-agent-cli-handshake.mjs";
import { layoutFacts } from "./probe-agent-cli-layout.mjs";
import { liveTarget } from "./probe-agent-cli-live.mjs";
import { TARGET_IDS, buildTargets } from "./probe-agent-cli-targets.mjs";
import { categorizeProbeError } from "./probe-session-list-sanitize.mjs";

/** @typedef {import("./probe-agent-cli-layout.mjs").LayoutIo} LayoutIo */

export const Flag = Object.freeze({
  HELP: "--help",
  HANDSHAKE: "--handshake",
  LIVE: "--live",
  APPROVE_CLI_RUN: "--i-approve-cli-run",
  APPROVE_USAGE: "--i-approve-usage",
  TARGET: "--target",
});
const NOT_A_DIRECTORY = "ENOTDIR";
const MISSING = new Set([SystemError.NO_SUCH_FILE, NOT_A_DIRECTORY]);
const UNREADABLE_TEXT = "";
const ENTRY_NAME = "/probe-agent-cli.mjs";

/**
 * @param {string[]} argv
 * @returns {{ help: boolean, handshake: boolean, live: boolean, approved: boolean, usageApproved: boolean, target: string | null, error: string | null }}
 */
export function parseArgs(argv) {
  const args = {
    help: false, handshake: false, live: false, approved: false, usageApproved: false,
    target: /** @type {string | null} */ (null), error: /** @type {string | null} */ (null),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === Flag.HELP) args.help = true;
    else if (arg === Flag.HANDSHAKE) args.handshake = true;
    else if (arg === Flag.LIVE) args.live = true;
    else if (arg === Flag.APPROVE_CLI_RUN) args.approved = true;
    else if (arg === Flag.APPROVE_USAGE) args.usageApproved = true;
    else if (arg === Flag.TARGET) args.target = argv[(i += 1)] ?? null;
    else args.error = `Unknown argument. Use ${Flag.HELP}.`;
  }
  if (args.target != null && !TARGET_IDS.includes(args.target)) {
    args.error = `${Flag.TARGET} must be one of: ${TARGET_IDS.join(", ")}`;
  }
  if (args.handshake && !args.approved && !args.usageApproved) {
    args.error = `${Flag.HANDSHAKE} starts the real CLI with your account; add ${Flag.APPROVE_CLI_RUN}.`;
  }
  if (args.live && !args.usageApproved) {
    args.error = `${Flag.LIVE} sends prompts and uses account usage; add ${Flag.APPROVE_USAGE}.`;
  }
  return args;
}

/** @param {string} path */
function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    return MISSING.has(String(errorCode(error))) ? null : UNREADABLE_TEXT;
  }
}

/** @param {string} path */
function listDirs(path) {
  try {
    return readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    if (MISSING.has(String(errorCode(error)))) return null;
    throw error;
  }
}

/** @returns {LayoutIo} */
export function realIo() {
  return {
    env: process.env,
    platform: process.platform,
    cwd: process.cwd(),
    exists: existsSync,
    readText,
    listDirs,
    resolveLaunch: resolveAgentLaunch,
  };
}

function printHelp() {
  process.stdout.write([
    "Usage: node scripts/probe-agent-cli.mjs [--handshake --i-approve-cli-run] [--live --i-approve-usage] [--target <id>]",
    "",
    "Without flags: install and config facts only. Starts nothing, uses no account.",
    `${Flag.HANDSHAKE}: starts each installed CLI twice (initialize, authenticate, process tree, leftovers).`,
    "  No prompt; it does use your logged-in CLI.",
    `${Flag.LIVE}: short prompts for permissions, a hostile Claude auto setting, and the approval tripwire.`,
    "  Uses account usage.",
    `Targets: ${TARGET_IDS.join(", ")}`,
    "",
  ].join("\n"));
}

/**
 * @param {ReturnType<typeof parseArgs>} args
 * @param {{
 *   io?: LayoutIo, log?: (line: string) => void, deskpetSpec?: typeof agentSpawnSpec,
 *   handshake?: typeof handshakeTarget, live?: typeof liveTarget,
 * }} [deps]
 */
export async function runProbe(args, deps = {}) {
  const io = deps.io ?? realIo();
  const log = deps.log ?? ((line) => process.stdout.write(`${line}\n`));
  formatFacts([...layoutFacts(io), ...configFacts(io)]).forEach(log);
  const targets = buildTargets(io, deps.deskpetSpec ?? agentSpawnSpec);
  formatFacts(targets.map((target) => [`target.${target.id}`, target.available])).forEach(log);
  const chosen = targets.filter((target) => target.available && (args.target == null || target.id === args.target));
  if (args.handshake) {
    for (const target of chosen) await (deps.handshake ?? handshakeTarget)(target, { log });
  }
  if (args.live) {
    for (const target of chosen) await (deps.live ?? liveTarget)(target, { log });
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return printHelp();
  if (args.error) {
    process.stderr.write(`${args.error}\n`);
    process.exitCode = 2;
    return;
  }
  try {
    await runProbe(args);
  } catch (error) {
    process.stdout.write(`FATAL kind=${categorizeProbeError(error).kind}\n`);
    process.exitCode = 1;
  }
}

const entry = typeof process.argv[1] === "string" ? process.argv[1].replace(/\\/g, "/") : "";
if (entry.endsWith(ENTRY_NAME)) await main();
