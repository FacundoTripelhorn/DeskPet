/**
 * Process facts for `scripts/probe-agent-cli.mjs`: the tree an agent CLI starts, its memory, and
 * what is still running after the connection is disposed. Uses DeskPet's own process query, so a
 * process counts as the probe's only when its PID and creation time match what was recorded.
 */
import { queryProcesses, MAX_QUERY_PIDS } from "../src/providers/cursor/process-query.mjs";
import { SystemError, errorCode } from "../src/providers/cursor/process-facts.mjs";
import { clockTolerance } from "../src/providers/cursor/process-identity.mjs";
import { sampleProcessResources } from "./probe-concurrent-sessions.mjs";

/**
 * @typedef {import("./probe-agent-cli-facts.mjs").TreeProcess & { createdAt: number | null }} RecordedProcess
 * @typedef {typeof queryProcesses} Query
 * @typedef {{ query?: Query, platform?: string }} ProcessDeps
 */

const MAX_DEPTH = 4;

/**
 * A child counts only if it started after its parent, so a reused parent PID adds nothing.
 * @param {{ createdAt: number | null }} child @param {{ createdAt: number | null }} parent @param {number} tolerance
 */
export function startedAfter(child, parent, tolerance) {
  if (child.createdAt == null || parent.createdAt == null) return false;
  return child.createdAt + tolerance >= parent.createdAt;
}

/**
 * The root and its descendants, breadth first, at most `MAX_DEPTH` levels below it.
 * @param {number} rootPid @param {ProcessDeps} [deps] @returns {Promise<RecordedProcess[]>}
 */
export async function processTree(rootPid, { query = queryProcesses, platform = process.platform } = {}) {
  const root = (await query({ pids: [rootPid] })).processes.get(rootPid);
  if (!root) return [];
  const tolerance = clockTolerance(platform);
  /** @type {RecordedProcess[]} */
  const tree = [{ ...root, depth: 0 }];
  let frontier = [tree[0]];
  for (let depth = 1; depth <= MAX_DEPTH && frontier.length > 0; depth += 1) {
    const parents = new Map(frontier.slice(0, MAX_QUERY_PIDS).map((entry) => [entry.pid, entry]));
    const { children } = await query({ parentPids: [...parents.keys()] });
    frontier = [];
    for (const [ppid, list] of children) {
      const parent = parents.get(ppid);
      const kept = list.filter((info) => parent && startedAfter(info, parent, tolerance));
      frontier.push(...kept.map((info) => ({ ...info, depth })));
    }
    tree.push(...frontier);
  }
  return tree;
}

/**
 * Total working set of the tree in MB, or null when Windows could not be asked.
 * @param {RecordedProcess[]} tree @param {{ sample?: typeof sampleProcessResources }} [deps]
 */
export async function treeWorkingSetMb(tree, { sample = sampleProcessResources } = {}) {
  const samples = await Promise.all(tree.map((entry) => sample(entry.pid, "idle")));
  const values = samples.filter((entry) => entry.available && typeof entry.workingSetMb === "number");
  if (values.length === 0) return null;
  return Math.round(values.reduce((sum, entry) => sum + entry.workingSetMb, 0));
}

/**
 * After a dispose: recorded processes still running (same PID and creation time) and children
 * of recorded processes that were never recorded (a daemon or worker started later).
 * @param {RecordedProcess[]} tree @param {ProcessDeps} [deps]
 */
export async function leftovers(tree, { query = queryProcesses, platform = process.platform } = {}) {
  const tolerance = clockTolerance(platform);
  const recorded = new Map(tree.slice(0, MAX_QUERY_PIDS / 2).map((entry) => [entry.pid, entry]));
  const pids = [...recorded.keys()];
  const snapshot = await query({ pids, parentPids: pids });
  const alive = tree.filter((entry) => {
    const info = snapshot.processes.get(entry.pid);
    return info != null && info.createdAt != null && entry.createdAt != null
      && Math.abs(info.createdAt - entry.createdAt) <= tolerance;
  });
  /** @type {Array<import("../src/providers/cursor/process-facts.mjs").ProcessInfo>} */
  const unrecorded = [];
  for (const [ppid, list] of snapshot.children) {
    const parent = recorded.get(ppid);
    unrecorded.push(...list.filter((info) => !recorded.has(info.pid) && parent && startedAfter(info, parent, tolerance)));
  }
  return { alive, unrecorded };
}

/**
 * End processes the probe verified as its own, by PID. Returns how many it asked to stop.
 * @param {Array<{ pid: number }>} processes @param {{ kill?: (pid: number) => void }} [deps]
 */
export function endVerified(processes, { kill = (pid) => process.kill(pid) } = {}) {
  let asked = 0;
  for (const { pid } of processes) {
    try {
      kill(pid);
      asked += 1;
    } catch (error) {
      if (errorCode(error) !== SystemError.NO_SUCH_PROCESS) throw error;
    }
  }
  return asked;
}
