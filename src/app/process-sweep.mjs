import { Platform } from "../providers/cursor/process-facts.mjs";
import {
  Identity, ProcessKind, Termination, classify, clockTolerance, discoverAgents, systemProcesses, terminateVerified,
} from "../providers/cursor/process-identity.mjs";
import { MAX_QUERY_PIDS } from "../providers/cursor/process-query.mjs";

/**
 * Ending the Cursor processes of earlier runs, or of a guard that never reported its agent, only
 * when they are verifiably DeskPet's (process-identity.mjs). Nothing here ever rejects: anything
 * that cannot be decided is reported as unresolved and left running.
 */

/** What the sweep decided for one ledger entry. */
export const SweepResult = Object.freeze({ GONE: "gone", UNRESOLVED: "unresolved", SESSIONLESS: "sessionless" });
/** What the search for an unrecorded agent found. */
export const AgentSearch = Object.freeze({ GONE: "gone", UNPROVABLE: "unprovable", UNCONFIRMED: "unconfirmed" });
const QueryName = Object.freeze({ PID: "pid", PARENT: "parent" });
const CONFIRM_MS = 3_000;

/**
 * @typedef {import("./process-ledger.mjs").LedgerEntry} LedgerEntry
 * @typedef {import("./process-ledger.mjs").GuardRecord} GuardRecord
 * @typedef {import("../providers/cursor/process-facts.mjs").ProcessInfo} ProcessInfo
 * @typedef {import("../providers/cursor/process-facts.mjs").ProcessSnapshot} ProcessSnapshot
 * @typedef {import("../providers/cursor/process-identity.mjs").ProcessOps} ProcessOps
 * @typedef {import("../providers/cursor/process-identity.mjs").ProcessRecord} ProcessRecord
 * @typedef {import("../providers/cursor/process-identity.mjs").Expectation} Expectation
 * @typedef {typeof SweepResult[keyof typeof SweepResult]} SweepResultName
 * @typedef {typeof AgentSearch[keyof typeof AgentSearch]} AgentSearchName
 * @typedef {ProcessOps & { platform: NodeJS.Platform, confirmMs?: number }} SweepOps
 */

/**
 * One logical process query split into requests of at most `MAX_QUERY_PIDS` names each, with the
 * results merged, so a ledger with many unresolved entries never exceeds the per-query limit
 * (which would fail the whole sweep, every time). Rejects if any batch fails: a partial answer
 * is not used.
 * @param {Pick<ProcessOps, "query">} ops @param {{ pids?: number[], parentPids?: number[] }} request @returns {Promise<ProcessSnapshot>}
 */
export async function queryInBatches(ops, { pids = [], parentPids = [] }) {
  /** @type {Array<[string, number]>} */
  const names = [
    ...[...new Set(pids)].map((pid) => /** @type {[string, number]} */ ([QueryName.PID, pid])),
    ...[...new Set(parentPids)].map((pid) => /** @type {[string, number]} */ ([QueryName.PARENT, pid])),
  ];
  /** @type {Map<number, ProcessInfo>} */
  const processes = new Map();
  /** @type {Map<number, ProcessInfo[]>} */
  const children = new Map();
  for (let start = 0; start < names.length; start += MAX_QUERY_PIDS) {
    const batch = names.slice(start, start + MAX_QUERY_PIDS);
    const result = await ops.query({
      pids: batch.filter(([kind]) => kind === QueryName.PID).map(([, pid]) => pid),
      parentPids: batch.filter(([kind]) => kind === QueryName.PARENT).map(([, pid]) => pid),
    });
    for (const [pid, info] of result.processes ?? []) processes.set(pid, info);
    for (const [parent, rows] of result.children ?? []) children.set(parent, [...(children.get(parent) ?? []), ...rows]);
  }
  return { processes, children };
}

/** @param {LedgerEntry} entry */
function recordedPids(entry) {
  return [entry.owner, entry.guard, entry.agent].filter((record) => record != null).map((record) => record.pid);
}

/** @param {LedgerEntry} entry @returns {SweepResultName} */
function unresolved(entry) {
  return entry.gated === true && !entry.agent ? SweepResult.SESSIONLESS : SweepResult.UNRESOLVED;
}

/** A discovered agent's own process row (it came from the children listing, not the PID list). @param {ProcessSnapshot} snapshot @param {LedgerEntry} entry @param {ProcessRecord} agent */
function agentInfo(snapshot, entry, agent) {
  return entry.guard ? snapshot.children?.get(entry.guard.pid)?.find((info) => info.pid === agent.pid) : undefined;
}

/**
 * Resolve one entry whose owner is gone: the agent first (verified, confirmed), then the guard.
 * @param {LedgerEntry} entry @param {ProcessSnapshot} snapshot @param {SweepOps} ops @returns {Promise<SweepResultName>}
 */
async function resolveEntry(entry, snapshot, ops) {
  const guardExpect = entry.guard ? { kind: ProcessKind.GUARD, token: entry.guard.token, platform: ops.platform } : null;
  const guardState = entry.guard && guardExpect ? classify(entry.guard, snapshot.processes.get(entry.guard.pid), guardExpect) : Identity.GONE;
  if (!entry.agent) {
    // The agent's PID was never recorded: only a verified guard's children can be proven its own.
    const outcome = await endUnrecordedAgents(entry.guard, ops);
    return outcome === AgentSearch.GONE ? SweepResult.GONE : unresolved(entry);
  }
  const parent = entry.guard ?? entry.owner;
  const agentExpect = { kind: ProcessKind.AGENT, platform: ops.platform, parentPid: parent.pid, notBefore: parent.at };
  const agent = entry.agent;
  const state = classify(agent, snapshot.processes.get(agent.pid) ?? agentInfo(snapshot, entry, agent), agentExpect);
  let resolved = state === Identity.GONE
    || (state === Identity.OURS && (await terminateVerified(agent, agentExpect, ops)) === Termination.GONE);
  // The guard is ended only once every agent it may hold is confirmed gone.
  if (resolved && entry.guard && guardExpect) {
    if (guardState === Identity.OURS) resolved = (await terminateVerified(entry.guard, guardExpect, ops)) === Termination.GONE;
    else if (guardState !== Identity.GONE) resolved = false;
  }
  return resolved ? SweepResult.GONE : SweepResult.UNRESOLVED;
}

/**
 * Resolve the entries of earlier runs. For each entry: if DeskPet's recorded main process is still
 * running (verified), it is left alone. Otherwise the agent is ended first (verified, confirmed),
 * then the guard. Resolves to a `SweepResult` per entry id. Never rejects.
 *
 * "sessionless" is a guard-only record of the two-phase handshake whose agent could not be proven
 * gone: nothing is terminated and the record stays, but an agent that was never recorded never
 * received a request, so it cannot hold a session that a restore would conflict with.
 *
 * The cheap check comes first: a PID with no running process cannot be ours, so when every
 * recorded PID of an entry is gone (the usual case: the guard ended its agent when DeskPet died),
 * no system query runs at all.
 * @param {LedgerEntry[]} entries @param {Partial<SweepOps>} [deps] @returns {Promise<Map<string, SweepResultName>>}
 */
export async function sweepEntries(entries, deps = {}) {
  /** @type {SweepOps} */
  const ops = { ...systemProcesses, platform: process.platform, confirmMs: CONFIRM_MS, ...deps };
  /** @type {Map<string, SweepResultName>} */
  const results = new Map();
  /** @type {LedgerEntry[]} */
  const pending = [];
  for (const entry of entries) {
    const needsDiscovery = entry.guard && !entry.agent;
    if (!needsDiscovery && recordedPids(entry).every((pid) => !ops.exists(pid))) results.set(entry.id, SweepResult.GONE);
    else pending.push(entry);
  }
  if (pending.length === 0) return results;
  let snapshot = null;
  try {
    snapshot = await queryInBatches(ops, {
      pids: pending.flatMap(recordedPids),
      parentPids: ops.platform === Platform.WINDOWS ? pending.flatMap((entry) => (entry.guard && !entry.agent ? [entry.guard.pid] : [])) : [],
    });
  } catch {
    // No snapshot: every pending entry stays unresolved below, and nothing is terminated.
    snapshot = null;
  }
  for (const entry of pending) {
    if (!snapshot) results.set(entry.id, unresolved(entry));
    // A DeskPet that is still running (or might be) owns these; never touch them.
    else if (classify(entry.owner, snapshot.processes.get(entry.owner.pid), { kind: ProcessKind.OWNER, platform: ops.platform }) !== Identity.GONE) {
      results.set(entry.id, SweepResult.UNRESOLVED);
    } else results.set(entry.id, await resolveEntry(entry, snapshot, ops));
  }
  return results;
}

/**
 * End every proven agent; an uncertain child still keeps the result unconfirmed.
 * @param {ReturnType<typeof discoverAgents>} found @param {Expectation} agentExpect @param {SweepOps} ops
 */
async function endAll(found, agentExpect, ops) {
  if (!found) return false;
  let ok = found.uncertain === 0;
  for (const agent of found.agents) {
    if ((await terminateVerified(agent, agentExpect, ops)) !== Termination.GONE) ok = false;
  }
  return ok;
}

/** @param {GuardRecord} guard @param {SweepOps} ops @param {() => number} clock */
async function look(guard, ops, clock) {
  const startedAt = clock();
  const snapshot = await ops.query({ pids: [guard.pid], parentPids: [guard.pid] });
  return { startedAt, holder: snapshot.processes.get(guard.pid), children: snapshot.children?.get(guard.pid) ?? [] };
}

/**
 * The guard is verified ours: end its proven agents, stop it, and look once more for an agent it
 * started at the last moment.
 * @param {GuardRecord} guard @param {SweepOps} ops @param {{ first: Awaited<ReturnType<typeof look>>, clock: () => number }} seen
 * @returns {Promise<AgentSearchName>}
 */
async function endThroughGuard(guard, ops, { first, clock }) {
  const platform = ops.platform;
  const tolerance = clockTolerance(platform);
  const agentExpect = { kind: ProcessKind.AGENT, platform, parentPid: guard.pid, notBefore: guard.at };
  // The PID was this guard's from its own creation (same clock as its children's) until this look.
  const created = first.holder?.createdAt;
  if (created == null) return AgentSearch.UNCONFIRMED;
  /** @param {number} until */
  const proven = (until) => ({ platform, skipBefore: created, from: created, until });
  if (!(await endAll(discoverAgents(guard, first.children, proven(first.startedAt - tolerance)), agentExpect, ops))) return AgentSearch.UNCONFIRMED;
  // Stop the guard, so it cannot start anything after the final look.
  let lastVerified = first.startedAt;
  const guardExpect = { kind: ProcessKind.GUARD, token: guard.token, platform };
  const stopped = await terminateVerified(guard, guardExpect, { ...ops, onVerified: (at) => { lastVerified = at; } });
  if (stopped !== Termination.GONE) return AgentSearch.UNCONFIRMED;
  const second = await look(guard, ops, clock);
  // Whatever holds the PID now was created after ours ended; its children are not ours.
  let until = lastVerified - tolerance;
  if (second.holder) {
    if (second.holder.createdAt == null) return AgentSearch.UNCONFIRMED;
    until = Math.min(until, second.holder.createdAt - 1);
  }
  return (await endAll(discoverAgents(guard, second.children, proven(until)), agentExpect, ops)) ? AgentSearch.GONE : AgentSearch.UNCONFIRMED;
}

/**
 * End the agent of a guard whose agent PID was never recorded, when it can be proven to be that
 * guard's, and confirm none is left. Never terminates a process whose ownership is not positively
 * established. Never rejects. Resolves to:
 * - "gone": every listing was complete and every agent found is confirmed gone;
 * - "unprovable": the recorded guard is gone (or its PID is someone else's now), and a child of
 *   that PID might be its agent but cannot be proven so. A reused PID's children look exactly
 *   like an orphan's, so nothing is terminated;
 * - "unconfirmed": anything else that could not be finished or decided.
 *
 * Ownership is proven only through the guard itself (Windows, which keeps an orphan's parent PID):
 * if the process holding the recorded guard PID is positively that guard (PID, creation time,
 * token), then that PID was the guard's from its creation time to the moment it was verified, and
 * an `acp` child created strictly inside that interval is its agent. The guard is then stopped
 * (verified again immediately before) and its children listed once more, so an agent it started at
 * the last moment is still found; a child created after the last verification, or after whatever
 * holds the PID now, stays unproven.
 * @param {GuardRecord | null} guard @param {SweepOps} ops @returns {Promise<AgentSearchName>}
 */
export async function endUnrecordedAgents(guard, ops) {
  const platform = ops.platform;
  if (platform !== Platform.WINDOWS || !guard) return AgentSearch.UNPROVABLE;
  const clock = typeof ops.clock === "function" ? ops.clock : Date.now;
  try {
    const first = await look(guard, ops, clock);
    const state = classify(guard, first.holder, { kind: ProcessKind.GUARD, token: guard.token, platform });
    if (state === Identity.UNVERIFIABLE) return AgentSearch.UNCONFIRMED;
    if (state === Identity.OURS) return await endThroughGuard(guard, ops, { first, clock });
    // Not this guard any more: no child of that PID can be proven its own. Nothing is terminated.
    const found = discoverAgents(guard, first.children, { platform, skipBefore: guard.at - clockTolerance(platform) });
    if (!found) return AgentSearch.UNCONFIRMED;
    return found.uncertain > 0 ? AgentSearch.UNPROVABLE : AgentSearch.GONE;
  } catch {
    // A failed query or kill decides nothing: the agent may still be running.
    return AgentSearch.UNCONFIRMED;
  }
}

/**
 * In this run, the guard exited before reporting its agent. Until that "exit" this process held the
 * guard's handle, so no other process could have the guard's PID: a child of that PID created after
 * the guard was recorded and before the exit was observed is the guard's agent. The guard starts
 * its agent only after `start`, so nothing created before `authorizedAt` is. Children in the clock
 * tolerance bands stay unproven. Never rejects.
 * @param {GuardRecord | null} guard @param {SweepOps} ops @param {{ authorizedAt?: number | null, guardExitAt?: number | null }} context
 * @returns {Promise<AgentSearchName>}
 */
export async function endAgentsOfExitedGuard(guard, ops, { authorizedAt, guardExitAt }) {
  const platform = ops.platform;
  if (platform !== Platform.WINDOWS || !guard || typeof authorizedAt !== "number" || !Number.isFinite(authorizedAt)
    || typeof guardExitAt !== "number" || !Number.isFinite(guardExitAt)) return AgentSearch.UNCONFIRMED;
  const tolerance = clockTolerance(platform);
  const agentExpect = { kind: ProcessKind.AGENT, platform, parentPid: guard.pid, notBefore: guard.at };
  try {
    const snapshot = await ops.query({ pids: [], parentPids: [guard.pid] });
    const found = discoverAgents(guard, snapshot.children?.get(guard.pid) ?? [], {
      platform, skipBefore: authorizedAt - tolerance, from: guard.at, until: guardExitAt - tolerance,
    });
    return (await endAll(found, agentExpect, ops)) ? AgentSearch.GONE : AgentSearch.UNCONFIRMED;
  } catch {
    // A failed query or kill decides nothing: the agent may still be running.
    return AgentSearch.UNCONFIRMED;
  }
}
