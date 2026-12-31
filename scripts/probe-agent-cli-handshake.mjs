/**
 * Handshake stage of `scripts/probe-agent-cli.mjs`: start each available agent CLI twice in two
 * temporary folders, `initialize` and `authenticate` with the login the CLI already holds, record
 * the process tree and memory, dispose, and check what is left. Sends no prompt, so it uses no
 * model; it does start the real CLI, which may contact its service to check the login.
 */
import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Method } from "../src/providers/cursor/adapter-protocol.mjs";
import { AcpConnection } from "../src/providers/cursor/connection.mjs";
import {
  NameList, authMethodIds, chooseAuthMethod, formatFacts, initializeFacts, processTreeFacts, safeToken,
  sharedInstanceFacts, versionFacts,
} from "./probe-agent-cli-facts.mjs";
import { endVerified, leftovers, processTree, treeWorkingSetMb } from "./probe-agent-cli-processes.mjs";
import { targetSpawner } from "./probe-agent-cli-targets.mjs";
import { categorizeProbeError } from "./probe-session-list-sanitize.mjs";

/**
 * @typedef {import("./probe-agent-cli-targets.mjs").Target} Target
 * @typedef {import("./probe-agent-cli-layout.mjs").Facts} Facts
 * @typedef {{
 *   log: (line: string) => void,
 *   now?: () => number,
 *   spawnFor?: (target: Target) => (cwd: string) => any,
 *   readVersion?: (target: Target) => Promise<string | null>,
 *   processDeps?: import("./probe-agent-cli-processes.mjs").ProcessDeps,
 *   sample?: typeof import("./probe-concurrent-sessions.mjs").sampleProcessResources,
 *   kill?: (pid: number) => void,
 *   settleMs?: number,
 *   stopTimings?: Partial<typeof STOP_TIMINGS>,
 *   requestTimeoutMs?: number,
 * }} HandshakeDeps
 */

const PROTOCOL_VERSION = 1;
const CLIENT_INFO = Object.freeze({ name: "deskpet-agent-cli-probe", title: "DeskPet agent CLI probe", version: "0.1.0" });
/** The same capabilities DeskPet advertises: no file system, no terminal. */
export const INITIALIZE_PARAMS = Object.freeze({
  protocolVersion: PROTOCOL_VERSION,
  clientCapabilities: Object.freeze({ fs: Object.freeze({ readTextFile: false, writeTextFile: false }), terminal: false }),
  clientInfo: CLIENT_INFO,
});
const METHOD_NOT_FOUND = -32601;
const REQUEST_TIMEOUT_MS = 60_000;
const VERSION_TIMEOUT_MS = 15_000;
const SETTLE_MS = 2_000;
const STOP_TIMINGS = Object.freeze({ graceMs: 3_000, killMs: 3_000, forceMs: 3_000 });
const TEMP_PREFIX = "deskpet-agent-cli-";
const TERMINAL_AUTH = "terminal";
const UNVERIFIABLE = "unverifiable";
const PROBE_ERROR = "probe-error";
export const AuthOutcome = Object.freeze({ OK: "ok", NO_METHOD: "no-supported-method", TERMINAL: "terminal-login-required" });

/** @param {string} label */
async function makeTempCwd(label) {
  const dir = await mkdtemp(join(tmpdir(), `${TEMP_PREFIX}${label}-`));
  await writeFile(join(dir, "README.txt"), "DeskPet agent CLI probe temporary workspace. Safe to delete.\n", "utf8");
  return dir;
}

/** `<binary> --version`, or null. The text stays in memory; only `versionFacts` reads it. @param {Target} target */
export function readVersion(target) {
  return new Promise((resolve) => {
    if (!target.versionArgs) return resolve(null);
    execFile(target.command, target.versionArgs, { timeout: VERSION_TIMEOUT_MS, windowsHide: true, env: target.env },
      (error, stdout) => resolve(error ? null : String(stdout)));
  });
}

/**
 * @typedef {Required<Pick<HandshakeDeps, "now" | "spawnFor" | "stopTimings" | "requestTimeoutMs">> & {
 *   track: (connection: AcpConnection) => void,
 * }} OpenDeps
 */

/**
 * Start one connection and `initialize` it. The connection is tracked before anything can fail,
 * so it is always disposed. Every agent request gets "method not found"; the method names are
 * kept for the report.
 * @param {Target} target @param {string} cwd @param {OpenDeps} deps
 */
async function openConnection(target, cwd, { now, spawnFor, stopTimings, requestTimeoutMs, track }) {
  const connection = new AcpConnection({ cwd, spawnImpl: spawnFor(target), timeoutMs: requestTimeoutMs, stopTimings });
  track(connection);
  /** @type {string[]} */
  const agentMethods = [];
  connection.on((message) => {
    if (typeof message.method === "string") agentMethods.push(message.method);
    if (message.id != null && message.method) connection.respondError(message.id, METHOD_NOT_FOUND, "Not supported by the probe");
  });
  const started = now();
  const result = await connection.request(Method.INITIALIZE, INITIALIZE_PARAMS, requestTimeoutMs);
  return { connection, result: /** @type {any} */ (result), initializeMs: now() - started, agentMethods };
}

/**
 * Authenticate with the login the CLI already holds, never an API key.
 * @param {string} prefix @param {AcpConnection} connection @param {any} result @returns {Promise<Facts>}
 */
export async function authenticateFacts(prefix, connection, result) {
  const chosen = chooseAuthMethod(authMethodIds(result?.authMethods));
  if (!chosen) return [[`${prefix}.authenticate`, AuthOutcome.NO_METHOD]];
  const entry = result.authMethods.find((/** @type {any} */ method) => method?.id === chosen);
  const typeFact = /** @type {[string, unknown]} */ ([`${prefix}.auth.chosenType`, entry?.type ?? null]);
  if (entry?.type === TERMINAL_AUTH) return [typeFact, [`${prefix}.authenticate`, AuthOutcome.TERMINAL]];
  try {
    await connection.request(Method.AUTHENTICATE, { methodId: chosen }, REQUEST_TIMEOUT_MS);
    return [typeFact, [`${prefix}.authenticate`, AuthOutcome.OK]];
  } catch (error) {
    const { kind } = categorizeProbeError(error);
    const rpcError = /** @type {{ rpcError?: boolean }} */ (error)?.rpcError === true;
    return [typeFact, [`${prefix}.authenticate`, kind], [`${prefix}.authenticate.agentAnswered`, rpcError]];
  }
}

/**
 * An ACP failure by its category; anything else is the probe's own error, never relabelled as
 * the agent's.
 * @param {unknown} error
 */
export function failureKind(error) {
  const flags = /** @type {{ rpcError?: boolean, transportError?: boolean } | null} */ (error);
  if (flags?.rpcError !== true && flags?.transportError !== true) return PROBE_ERROR;
  return safeToken(categorizeProbeError(error).kind);
}

/** @param {number} ms */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The process tree under `pid`, or the fact that it could not be read.
 * @param {string} key @param {number | undefined} pid @param {HandshakeDeps} deps
 * @returns {Promise<{ tree: any[], facts: Facts }>}
 */
async function recordTree(key, pid, deps) {
  try {
    const tree = await processTree(pid ?? -1, deps.processDeps);
    return { tree, facts: processTreeFacts(key, tree) };
  } catch {
    return { tree: [], facts: [[key, UNVERIFIABLE]] };
  }
}

/**
 * Dispose every connection, then report and end what the probe started and is still running.
 * @param {string} prefix @param {{ connections: AcpConnection[], trees: any[][] }} opened @param {HandshakeDeps} deps
 * @returns {Promise<Facts>}
 */
async function disposeAndCheck(prefix, { connections, trees }, deps) {
  const now = deps.now ?? Date.now;
  const started = now();
  await Promise.all(connections.map((connection) => connection.dispose()));
  /** @type {Facts} */
  const facts = [[`${prefix}.disposeMs`, now() - started]];
  await delay(deps.settleMs ?? SETTLE_MS);
  try {
    const { alive, unrecorded } = await leftovers(trees.flat(), deps.processDeps);
    facts.push(
      [`${prefix}.leftover.recorded`, alive.length],
      [`${prefix}.leftover.unrecorded`, unrecorded.length],
      [`${prefix}.leftover.ended`, endVerified([...alive, ...unrecorded], { kill: deps.kill })],
    );
  } catch {
    facts.push([`${prefix}.leftover`, UNVERIFIABLE]);
  }
  return facts;
}

/** @param {string} prefix @param {string[]} dirs @returns {Promise<Facts>} */
async function removeTempDirs(prefix, dirs) {
  const results = await Promise.allSettled(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  const failed = results.filter((result) => result.status === "rejected").length;
  return failed > 0 ? [[`${prefix}.tempCleanupFailed`, failed]] : [];
}

/**
 * The shared-instance check: a second process in another folder, and whether it reports the
 * same agent instance as the first.
 * @param {string} prefix @param {{ target: Target, first: any, cwds: [string, string] }} input @param {any} deps
 */
async function secondConnectionFacts(prefix, { target, first, cwds }, deps) {
  const second = await openConnection(target, cwds[1], deps);
  const canonical = /** @type {[string, string]} */ (await Promise.all(cwds.map((dir) => realpath(dir))));
  const shared = sharedInstanceFacts({ first: first.result?._meta, second: second.result?._meta, cwds, canonical });
  return { second, facts: shared.map(([key, value]) => /** @type {[string, unknown]} */ ([`${prefix}.${key}`, value])) };
}

/**
 * One target end to end. Logs facts as it goes so a hang still leaves evidence.
 * @param {Target} target @param {HandshakeDeps} deps
 */
export async function handshakeTarget(target, deps) {
  const prefix = target.id;
  const log = (/** @type {Facts} */ facts) => formatFacts(facts).forEach(deps.log);
  /** @type {AcpConnection[]} */
  const connections = [];
  /** @type {any[][]} */
  const trees = [];
  /** @type {OpenDeps} */
  const full = {
    now: deps.now ?? Date.now,
    spawnFor: deps.spawnFor ?? ((/** @type {Target} */ entry) => targetSpawner(entry)),
    stopTimings: { ...STOP_TIMINGS, ...deps.stopTimings },
    requestTimeoutMs: deps.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
    track: (connection) => connections.push(connection),
  };
  log(versionFacts(prefix, await (deps.readVersion ?? readVersion)(target)));
  const cwds = /** @type {[string, string]} */ ([await makeTempCwd("a"), await makeTempCwd("b")]);
  try {
    const first = await openConnection(target, cwds[0], full);
    log([[`${prefix}.initializeMs`, first.initializeMs], ...initializeFacts(prefix, first.result)]);
    log(await authenticateFacts(prefix, first.connection, first.result));
    const firstTree = await recordTree(`${prefix}.tree`, first.connection.child?.pid, deps);
    trees.push(firstTree.tree);
    log([...firstTree.facts, [`${prefix}.workingSetMb`, await treeWorkingSetMb(firstTree.tree, { sample: deps.sample })]]);
    const { second, facts } = await secondConnectionFacts(prefix, { target, first, cwds }, full);
    trees.push((await recordTree(`${prefix}.secondTree`, second.connection.child?.pid, deps)).tree);
    log(facts);
    log([[`${prefix}.agentMessages`, new NameList([...first.agentMethods, ...second.agentMethods])]]);
  } catch (error) {
    log([[`${prefix}.failed`, failureKind(error)]]);
  } finally {
    log(await disposeAndCheck(prefix, { connections, trees }, deps));
    log(await removeTempDirs(prefix, cwds));
  }
}
