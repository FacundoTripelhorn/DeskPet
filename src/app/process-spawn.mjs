import { randomBytes, randomUUID } from "node:crypto";
import { GuardedProcess } from "../providers/cursor/guarded-process.mjs";
import { transportError } from "../providers/cursor/guard-protocol.mjs";
import { readStartKey, validPid } from "../providers/cursor/process-facts.mjs";
import { ProcessKind, Termination, terminateVerified } from "../providers/cursor/process-identity.mjs";
import { AgentSearch, endAgentsOfExitedGuard, endUnrecordedAgents } from "./process-sweep.mjs";

/**
 * Starting `agent acp` for `ProcessOwnership`, recorded in the ledger before it is used: directly,
 * or under the guard with its two-phase handshake (agent-guard.mjs).
 */

export const RECORD_FAILED = "DeskPet could not record the Cursor process it started.";
const TOKEN_BYTES = 16;
const RUN_AS_NODE = "1";

/**
 * @typedef {import("./process-ownership.mjs").ProcessOwnership} ProcessOwnership
 * @typedef {import("./process-ledger.mjs").LedgerEntry} LedgerEntry
 * @typedef {import("../providers/cursor/guard-protocol.mjs").AgentRecord} AgentRecord
 * @typedef {import("../providers/cursor/guard-protocol.mjs").TerminateContext} TerminateContext
 * @typedef {{ command: string, args: string[], env: NodeJS.ProcessEnv, launch?: unknown }} SpawnSpec
 * @typedef {import("node:child_process").ChildProcess & { launch?: unknown }} AgentChild
 */

/** @param {ProcessOwnership} owner @param {number} pid */
function recordOf(owner, pid) {
  return { pid, at: owner.now(), start: readStartKey(pid, { platform: owner.platform }) };
}

/** @param {ProcessOwnership} owner @param {string} cwd @param {SpawnSpec} spec @returns {AgentChild} */
export function spawnDirect(owner, cwd, spec) {
  /** @type {AgentChild} */
  const child = owner.spawnImpl(spec.command, spec.args, { cwd, env: spec.env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  child.launch = spec.launch;
  const pid = child.pid;
  if (pid === undefined || !validPid(pid)) return child;
  /** @type {LedgerEntry} */
  const entry = { id: randomUUID(), run: owner.runId, owner: owner.owner, guard: null, agent: recordOf(owner, pid) };
  child.once("exit", () => owner.remove(entry.id));
  if (!owner.add(entry)) {
    queueMicrotask(() => {
      if (child.listenerCount("error") > 0) child.emit("error", transportError(RECORD_FAILED));
      try {
        child.kill();
      } catch {
        // Already gone: nothing is left to end.
      }
    });
  }
  return child;
}

/** @param {ProcessOwnership} owner @param {string} cwd @param {SpawnSpec} spec */
function startGuard(owner, cwd, spec) {
  const guard = /** @type {NonNullable<ProcessOwnership["guard"]>} */ (owner.guard);
  const token = randomBytes(TOKEN_BYTES).toString("hex");
  const payload = Buffer.from(JSON.stringify({
    command: spec.command, args: spec.args, graceMs: owner.graceMs, stripRunAsNode: guard.runAsNode === true,
  }), "utf8").toString("base64");
  const env = { ...spec.env };
  if (guard.runAsNode) env.ELECTRON_RUN_AS_NODE = RUN_AS_NODE;
  const child = owner.spawnImpl(
    guard.runtime,
    [guard.script, `--deskpet-guard=${token}`, `--parent=${process.pid}`, `--spec=${payload}`],
    { cwd, env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe", "ipc"] },
  );
  return { child, token };
}

/** @param {ProcessOwnership} owner @param {string} cwd @param {SpawnSpec} spec */
export function spawnGuarded(owner, cwd, spec) {
  const { child, token } = startGuard(owner, cwd, spec);
  /** @type {LedgerEntry} */
  const entry = { id: randomUUID(), run: owner.runId, owner: owner.owner, guard: null, agent: null, gated: true };
  const guarded = new GuardedProcess({
    guard: child,
    now: owner.now,
    ...owner.guardTimings,
    terminateAgent: (agent, context) => owner.terminateAgent(entry, agent, context),
    hooks: {
      agent: (agent) => {
        entry.agent = { pid: agent.pid, at: agent.at, start: readStartKey(agent.pid, { platform: owner.platform }) };
        // Phase 2: ACP reaches the agent only once its PID is durably recorded.
        if (!owner.persist() || !guarded.open()) guarded.fail(new Error(RECORD_FAILED));
      },
      settled: () => owner.remove(entry.id),
      unresolved: () => owner.note("a Cursor process could not be confirmed stopped; its record is kept."),
    },
  });
  Object.assign(guarded, { launch: spec.launch });
  const pid = child.pid;
  if (pid !== undefined && validPid(pid)) {
    entry.guard = { ...recordOf(owner, pid), token };
    // Phase 1: the guard starts its agent only once the guard itself is durably recorded. If the
    // record fails, it is never authorized, so it is ended with nothing started.
    if (!owner.add(entry) || !guarded.start(token)) guarded.fail(new Error(RECORD_FAILED));
  }
  return guarded;
}

/**
 * The guard could not end its agent (or is gone): end it by recorded PID, verified.
 * @param {ProcessOwnership} owner @param {LedgerEntry} entry @param {{ agent: AgentRecord | null, context?: Partial<TerminateContext> }} request
 */
export async function terminateAgent(owner, entry, { agent, context = {} }) {
  const expect = { kind: ProcessKind.AGENT, platform: owner.platform, parentPid: entry.guard?.pid, notBefore: entry.guard?.at };
  if (agent) return terminateVerified(entry.agent ?? { ...agent, start: null }, expect, owner.processes);
  if (!entry.guard) return Termination.UNCONFIRMED;
  const ops = { ...owner.processes, platform: owner.platform };
  // The guard never reported its agent. If it already exited, its PID was ours until then (we held
  // its handle); otherwise it is verified alive, stopped, and its children are checked again.
  const outcome = typeof context.guardExitAt === "number" && Number.isFinite(context.guardExitAt)
    ? await endAgentsOfExitedGuard(entry.guard, ops, context)
    : await endUnrecordedAgents(entry.guard, ops);
  return outcome === AgentSearch.GONE ? Termination.GONE : Termination.UNCONFIRMED;
}
