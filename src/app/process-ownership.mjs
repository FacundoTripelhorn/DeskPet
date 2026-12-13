// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
import { spawn as nodeSpawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { agentSpawnSpec } from "../providers/cursor/launch.mjs";
import { GuardedProcess } from "../providers/cursor/guarded-process.mjs";
import { readStartKey } from "../providers/cursor/process-facts.mjs";
import { classify, clockTolerance, discoverAgents, systemProcesses, terminateVerified } from "../providers/cursor/process-identity.mjs";
import { MAX_QUERY_PIDS } from "../providers/cursor/process-query.mjs";

/**
 * Process ownership across runs.
 *
 * Every Cursor process DeskPet starts is written to a small ledger in `userData` before it is
 * used, and removed only once its exit is confirmed. After a crash or End Task, the records are
 * still there. At the next start, before anything can spawn, run Check again or Continue, the
 * sweep ends each recorded process that is still running and verifiably the same process
 * (process-identity.mjs), and confirms it is gone. A record it cannot decide stays, and Continue
 * stays refused (a restore would `session/load` a session that may still be live in the old
 * process).
 *
 * The ledger holds PIDs, record times, start tokens and the guard's random token. No paths,
 * prompts, conversation or session ids. Writes are atomic (temporary file, fsync, rename).
 */

export const LEDGER_VERSION = 1;

/** The ledger's file name under Electron's `userData`. */
export const PROCESS_LEDGER_FILE = "cursor-processes.json";

export const RECOVERY_PENDING = "DeskPet is still checking for Cursor processes from its last run. Try again in a moment.";

export const RECOVERY_UNCONFIRMED =
  "DeskPet could not confirm that Cursor processes from its last run have stopped, so it will not restore a Cursor session yet. Local history is intact. Try again in a moment.";

const RECORD_FAILED = "DeskPet could not record the Cursor process it started.";

const WRITE_ATTEMPTS = 4;
const WRITE_RETRY_MS = 25;

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // Without Atomics.wait the retry simply happens sooner.
  }
}

function validPid(pid) {
  return Number.isSafeInteger(pid) && pid > 0;
}

function validRecord(value, { token = false } = {}) {
  if (!value || typeof value !== "object") return false;
  if (!validPid(value.pid) || !Number.isFinite(value.at)) return false;
  if (value.start != null && !/^\d+$/.test(String(value.start))) return false;
  if (token && !/^[a-f0-9]{32}$/.test(value.token ?? "")) return false;
  return true;
}

export function validEntry(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (typeof entry.id !== "string" || typeof entry.run !== "string") return false;
  if (!validRecord(entry.owner)) return false;
  if (entry.guard != null && !validRecord(entry.guard, { token: true })) return false;
  if (entry.agent != null && !validRecord(entry.agent)) return false;
  if (entry.gated != null && typeof entry.gated !== "boolean") return false;
  return entry.guard != null || entry.agent != null;
}

function pickRecord(value, { token = false } = {}) {
  if (!value) return null;
  const record = { pid: value.pid, at: value.at, start: value.start == null ? null : String(value.start) };
  if (token) record.token = value.token;
  return record;
}

/** Only the fields the ledger allows, so nothing else can ever be written to it. */
function serializeEntry(entry) {
  return {
    id: entry.id,
    run: entry.run,
    owner: pickRecord(entry.owner),
    guard: pickRecord(entry.guard, { token: true }),
    agent: pickRecord(entry.agent),
    // The guard was started with the two-phase handshake: an agent whose PID this record lacks never
    // received a request (agent-guard.mjs), so it cannot hold a Cursor session.
    gated: entry.gated === true,
  };
}

/** Read the ledger. `{ entries }`, `{ missing: true }`, `{ corrupt: true }`, or `{ error }` (unreadable now). */
export function readLedger(file, { readFile = readFileSync } = {}) {
  let text;
  try {
    text = readFile(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return { entries: [], missing: true };
    return { error };
  }
  try {
    const value = JSON.parse(text);
    if (value?.version !== LEDGER_VERSION || !Array.isArray(value.entries) || !value.entries.every(validEntry)) {
      return { corrupt: true };
    }
    return { entries: value.entries.map((entry) => ({ ...serializeEntry(entry) })) };
  } catch {
    return { corrupt: true };
  }
}

/** Atomically replace the ledger: write a private temporary file, fsync it, rename it over. */
export function writeLedger(file, entries, fs = {}) {
  const ops = { mkdirSync, openSync, writeSync, fsyncSync, closeSync, renameSync, rmSync, ...fs };
  const text = `${JSON.stringify({ version: LEDGER_VERSION, entries: entries.map(serializeEntry) })}\n`;
  const temporary = `${file}.${process.pid}.tmp`;
  let lastError = null;
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    try {
      ops.mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const fd = ops.openSync(temporary, "w", 0o600);
      try {
        ops.writeSync(fd, text);
        ops.fsyncSync(fd);
      } finally {
        ops.closeSync(fd);
      }
      ops.renameSync(temporary, file);
      return;
    } catch (error) {
      lastError = error;
      try {
        ops.rmSync(temporary, { force: true });
      } catch {
        // Nothing to clean up.
      }
      // Windows: a scanner or indexer can hold the file for a moment.
      if (!["EPERM", "EBUSY", "EACCES"].includes(error?.code)) break;
      sleepSync(WRITE_RETRY_MS);
    }
  }
  throw lastError;
}

/**
 * One logical process query split into requests of at most `MAX_QUERY_PIDS` names each, with the
 * results merged, so a ledger with many unresolved entries never exceeds the per-query limit
 * (which would fail the whole sweep, every time). Rejects if any batch fails: a partial answer
 * is not used.
 */
export async function queryInBatches(ops, { pids = [], parentPids = [] }) {
  const names = [
    ...[...new Set(pids)].map((pid) => ["pid", pid]),
    ...[...new Set(parentPids)].map((pid) => ["parent", pid]),
  ];
  const processes = new Map();
  const children = new Map();
  for (let start = 0; start < names.length; start += MAX_QUERY_PIDS) {
    const batch = names.slice(start, start + MAX_QUERY_PIDS);
    const result = await ops.query({
      pids: batch.filter(([kind]) => kind === "pid").map(([, pid]) => pid),
      parentPids: batch.filter(([kind]) => kind === "parent").map(([, pid]) => pid),
    });
    for (const [pid, info] of result.processes ?? []) processes.set(pid, info);
    for (const [parent, rows] of result.children ?? []) children.set(parent, [...(children.get(parent) ?? []), ...rows]);
  }
  return { processes, children };
}

/**
 * Resolve the entries of earlier runs. For each entry: if DeskPet's recorded main process is still
 * running (verified), it is left alone. Otherwise the agent is ended first (verified, confirmed),
 * then the guard. Resolves to `Map<id, "gone" | "unresolved" | "sessionless">`. Never rejects.
 *
 * "sessionless" is a guard-only record of the two-phase handshake whose agent could not be proven
 * gone: nothing is terminated and the record stays, but an agent that was never recorded never
 * received a request, so it cannot hold a session that a restore would conflict with.
 *
 * The cheap check comes first: a PID with no running process cannot be ours, so when every
 * recorded PID of an entry is gone (the usual case: the guard ended its agent when DeskPet died),
 * no system query runs at all.
 */
export async function sweepEntries(entries, deps = {}) {
  const ops = { ...systemProcesses, platform: process.platform, confirmMs: 3_000, ...deps };
  const results = new Map();
  const pending = [];
  for (const entry of entries) {
    const pids = [entry.owner, entry.guard, entry.agent].filter(Boolean).map((record) => record.pid);
    const needsDiscovery = entry.guard && !entry.agent;
    if (!needsDiscovery && pids.every((pid) => !ops.exists(pid))) results.set(entry.id, "gone");
    else pending.push(entry);
  }
  if (pending.length === 0) return results;

  let snapshot = null;
  try {
    snapshot = await queryInBatches(ops, {
      pids: pending.flatMap((entry) => [entry.owner, entry.guard, entry.agent].filter(Boolean).map((record) => record.pid)),
      parentPids: ops.platform === "win32" ? pending.filter((entry) => entry.guard && !entry.agent).map((entry) => entry.guard.pid) : [],
    });
  } catch {
    snapshot = null;
  }

  const unresolved = (entry) => (entry.gated === true && !entry.agent ? "sessionless" : "unresolved");
  for (const entry of pending) {
    if (!snapshot) {
      results.set(entry.id, unresolved(entry));
      continue;
    }
    const owner = classify(entry.owner, snapshot.processes.get(entry.owner.pid), { kind: "owner", platform: ops.platform });
    if (owner !== "gone") {
      // A DeskPet that is still running (or might be) owns these; never touch them.
      results.set(entry.id, "unresolved");
      continue;
    }
    const parent = entry.guard ?? entry.owner;
    const guardExpect = entry.guard ? { kind: "guard", token: entry.guard.token, platform: ops.platform } : null;
    const guardState = entry.guard ? classify(entry.guard, snapshot.processes.get(entry.guard.pid), guardExpect) : "gone";
    if (!entry.agent) {
      // The agent's PID was never recorded: only a verified guard's children can be proven its own.
      const outcome = await endUnrecordedAgents(entry.guard, ops);
      results.set(entry.id, outcome === "gone" ? "gone" : unresolved(entry));
      continue;
    }
    const agents = [entry.agent];
    let resolved = true;
    const agentExpect = { kind: "agent", platform: ops.platform, parentPid: parent.pid, notBefore: parent.at };
    for (const agent of agents) {
      const state = classify(agent, snapshot.processes.get(agent.pid) ?? agentInfo(snapshot, entry, agent), agentExpect);
      if (state === "gone") continue;
      if (state !== "ours") {
        resolved = false;
        continue;
      }
      const outcome = await terminateVerified(agent, agentExpect, ops);
      if (outcome !== "gone") resolved = false;
    }
    // The guard is ended only once every agent it may hold is confirmed gone.
    if (resolved && entry.guard) {
      if (guardState === "ours") resolved = (await terminateVerified(entry.guard, guardExpect, ops)) === "gone";
      else if (guardState !== "gone") resolved = false;
    }
    results.set(entry.id, resolved ? "gone" : "unresolved");
  }
  return results;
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
 */
export async function endUnrecordedAgents(guard, ops) {
  const platform = ops.platform;
  if (platform !== "win32" || !guard) return "unprovable";
  const clock = typeof ops.clock === "function" ? ops.clock : Date.now;
  const tolerance = clockTolerance(platform);
  const agentExpect = { kind: "agent", platform, parentPid: guard.pid, notBefore: guard.at };
  const guardExpect = { kind: "guard", token: guard.token, platform };
  const look = async () => {
    const startedAt = clock();
    const snapshot = await ops.query({ pids: [guard.pid], parentPids: [guard.pid] });
    return { startedAt, holder: snapshot.processes.get(guard.pid), children: snapshot.children?.get(guard.pid) ?? [] };
  };
  // Proven agents are always ended; an uncertain child still keeps the result unconfirmed.
  const endAll = async (found) => {
    if (!found) return false;
    let ok = found.uncertain === 0;
    for (const agent of found.agents) {
      if ((await terminateVerified(agent, agentExpect, ops)) !== "gone") ok = false;
    }
    return ok;
  };
  try {
    const first = await look();
    const state = classify(guard, first.holder, guardExpect);
    if (state === "unverifiable") return "unconfirmed";
    if (state !== "ours") {
      // Not this guard any more: no child of that PID can be proven its own. Nothing is terminated.
      const found = discoverAgents(guard, first.children, { platform, skipBefore: guard.at - tolerance });
      return found.uncertain > 0 ? "unprovable" : "gone";
    }
    // The PID was this guard's from its own creation (same clock as its children's) until this look.
    const created = first.holder.createdAt;
    const proven = (until) => ({ platform, skipBefore: created, from: created, until });
    if (!(await endAll(discoverAgents(guard, first.children, proven(first.startedAt - tolerance))))) return "unconfirmed";
    // Stop the guard, so it cannot start anything after the final look.
    let lastVerified = first.startedAt;
    const stopped = await terminateVerified(guard, guardExpect, { ...ops, onVerified: (at) => { lastVerified = at; } });
    if (stopped !== "gone") return "unconfirmed";
    const second = await look();
    // Whatever holds the PID now was created after ours ended; its children are not ours.
    let until = lastVerified - tolerance;
    if (second.holder) {
      if (second.holder.createdAt == null) return "unconfirmed";
      until = Math.min(until, second.holder.createdAt - 1);
    }
    return (await endAll(discoverAgents(guard, second.children, proven(until)))) ? "gone" : "unconfirmed";
  } catch {
    return "unconfirmed";
  }
}

/**
 * In this run, the guard exited before reporting its agent. Until that "exit" this process held the
 * guard's handle, so no other process could have the guard's PID: a child of that PID created after
 * the guard was recorded and before the exit was observed is the guard's agent. The guard starts
 * its agent only after `start`, so nothing created before `authorizedAt` is. Children in the clock
 * tolerance bands stay unproven. Never rejects.
 */
export async function endAgentsOfExitedGuard(guard, ops, { authorizedAt, guardExitAt }) {
  const platform = ops.platform;
  if (platform !== "win32" || !guard || !Number.isFinite(authorizedAt) || !Number.isFinite(guardExitAt)) return "unconfirmed";
  const tolerance = clockTolerance(platform);
  const agentExpect = { kind: "agent", platform, parentPid: guard.pid, notBefore: guard.at };
  try {
    const snapshot = await ops.query({ pids: [], parentPids: [guard.pid] });
    const found = discoverAgents(guard, snapshot.children?.get(guard.pid) ?? [], {
      platform,
      skipBefore: authorizedAt - tolerance,
      from: guard.at,
      until: guardExitAt - tolerance,
    });
    if (!found) return "unconfirmed";
    // Proven agents are always ended; an uncertain child still keeps the result unconfirmed.
    let outcome = found.uncertain > 0 ? "unconfirmed" : "gone";
    for (const agent of found.agents) {
      if ((await terminateVerified(agent, agentExpect, ops)) !== "gone") outcome = "unconfirmed";
    }
    return outcome;
  } catch {
    return "unconfirmed";
  }
}

/** A discovered agent's own process row (it came from the children listing, not the PID list). */
function agentInfo(snapshot, entry, agent) {
  return snapshot.children?.get(entry.guard?.pid)?.find((info) => info.pid === agent.pid);
}

/**
 * A corrupt ledger is kept as evidence next to the ledger, named
 * `<ledger>.corrupt-<detected ms>-<boot tag>`. Its records are unknown, so while any such file
 * exists, Continue stays refused, across any number of restarts. It is resolved (renamed to
 * `<ledger>.resolved-corrupt-…`, still kept) only when the machine has restarted since it was
 * detected (a different boot id: no process of the earlier boot can still run), or by the owner by
 * hand after checking that no DeskPet process is left (docs/design.md, "Agent processes"). A bare
 * `<ledger>.corrupt` (from an earlier build) has an unknown boot and needs the manual step.
 */
const EVIDENCE = /^\.corrupt(?:-(\d+)-([A-Za-z0-9-]{1,80}))?$/;

function bootTag(bootId) {
  return typeof bootId === "string" && /^[A-Za-z0-9-]{1,80}$/.test(bootId) ? bootId : "unknown";
}

/**
 * Starts, records and recovers DeskPet's Cursor processes. `guard` is `{ runtime, script,
 * runAsNode }` (the guard script run by DeskPet's own executable) or null to start `agent acp`
 * directly (still recorded and swept, but nothing ends it the moment DeskPet dies).
 */
export class ProcessOwnership {
  /**
   * @param {object} options
   * @param {string} options.file the ledger file
   * @param {{ runtime: string, script: string, runAsNode?: boolean } | null} [options.guard]
   * @param {(cwd: string) => { command: string, args: string[], env: object, launch?: object }} [options.spec]
   * @param {Function} [options.spawnImpl]
   * @param {object} [options.processes] replacements for the platform process operations (tests)
   * @param {string} [options.platform]
   * @param {() => number} [options.now]
   * @param {(message: string) => void} [options.log]
   * @param {number} [options.graceMs] how long the guard waits after stdin EOF before ending its agent
   * @param {object} [options.guardTimings] GuardedProcess timing overrides (tests)
   */
  constructor({
    file,
    guard = null,
    spec = agentSpawnSpec,
    spawnImpl = nodeSpawn,
    processes = {},
    platform = process.platform,
    now = Date.now,
    log = () => {},
    graceMs = 5_000,
    guardTimings = {},
    readDir = readdirSync,
  } = {}) {
    if (typeof file !== "string" || !file) throw new Error("ProcessOwnership needs a ledger file.");
    this.file = file;
    this.guard = guard;
    this.spec = spec;
    this.spawnImpl = spawnImpl;
    this.processes = { ...systemProcesses, ...processes };
    this.platform = platform;
    this.now = now;
    this.log = log;
    this.graceMs = graceMs;
    this.guardTimings = guardTimings;
    this.runId = randomUUID();
    this.owner = { pid: process.pid, at: now(), start: readStartKey(process.pid, { platform }) };
    /** Every entry the ledger holds: earlier runs' unresolved ones and this run's live ones. */
    this.entries = [];
    /** Earlier runs' entries not yet confirmed gone. */
    this.previous = new Set();
    /** Set while the ledger could not be read, so earlier runs' processes are unknown. */
    this.unreadable = false;
    /** The ledger was found invalid in this run (its evidence file blocks later runs too). */
    this.corrupt = false;
    /** Unresolved corrupt-ledger evidence files: earlier records nobody could read. */
    this.evidence = [];
    /** The ledger's folder could not be listed, so evidence may exist unseen: blocks until it can. */
    this.evidenceUnknown = false;
    this.readDir = readDir;
    /** This boot's id, or null when the platform cannot say. */
    this.bootId = null;
    /** Earlier runs' records that may leak a process but cannot hold a session (see sweepEntries). */
    this.sessionless = new Set();
    /** The invalid ledger could not be moved aside, so it must not be overwritten. */
    this.corruptKept = false;
    this.recovered = false;
    this.recovering = null;
    this.retrying = null;
  }

  note(message) {
    try {
      this.log(message);
    } catch {
      // Logging must never change what happens next.
    }
  }

  persist() {
    // Never replace a ledger whose earlier records were not read: they would be lost, and a later
    // retry would then find nothing to stop. Read and merge it first, or refuse to write.
    if (this.unreadable && !this.loadPrevious()) {
      this.note("ledger write refused: the existing ledger could not be read.");
      return false;
    }
    if (this.corruptKept) {
      this.note("ledger write refused: the invalid ledger could not be moved aside.");
      return false;
    }
    try {
      writeLedger(this.file, this.entries);
      return true;
    } catch (error) {
      this.note(`ledger write failed${typeof error?.code === "string" ? ` (${error.code})` : ""}.`);
      return false;
    }
  }

  /** The startup sweep. Shared by every caller; never rejects. */
  recover() {
    this.recovering ??= this.runRecovery().finally(() => {
      this.recovered = true;
    });
    return this.recovering;
  }

  loadPrevious() {
    const loaded = readLedger(this.file);
    if (loaded.error) {
      this.unreadable = true;
      this.note(`ledger unreadable${typeof loaded.error?.code === "string" ? ` (${loaded.error.code})` : ""}.`);
      return false;
    }
    if (loaded.corrupt) {
      // Keep the evidence, start a new ledger, and refuse Continue for this run.
      const evidence = `${this.file}.corrupt-${this.now()}-${bootTag(this.bootId)}`;
      try {
        renameSync(this.file, evidence);
        this.evidence.push(basename(evidence));
      } catch {
        // It stays in place, so the next start sees it again and refuses again. It is never
        // overwritten this run (`persist` refuses), so nothing new can be recorded either.
        this.corruptKept = true;
      }
      this.corrupt = true;
      this.note("ledger was invalid; it is kept as evidence and Continue stays unavailable until it is resolved.");
      return false;
    }
    this.unreadable = false;
    const known = new Set(this.entries.map((entry) => entry.id));
    for (const entry of loaded.entries) {
      if (entry.run === this.runId || known.has(entry.id)) continue;
      this.entries.push(entry);
      this.previous.add(entry.id);
    }
    return true;
  }

  /** List unresolved corrupt-ledger evidence; resolve any from an earlier boot. */
  checkEvidence() {
    const base = basename(this.file);
    let names;
    try {
      names = this.readDir(dirname(this.file));
    } catch (error) {
      if (error?.code === "ENOENT") names = [];
      else {
        // Unknown means unresolved, independently of whether the ledger itself can be read.
        this.evidenceUnknown = true;
        this.note(`ledger folder could not be listed${typeof error?.code === "string" ? ` (${error.code})` : ""}.`);
        return;
      }
    }
    this.evidenceUnknown = false;
    const unresolved = [];
    for (const name of names) {
      if (!name.startsWith(base)) continue;
      const match = EVIDENCE.exec(name.slice(base.length));
      if (!match) continue;
      const tag = match[2] ?? "unknown";
      if (tag !== "unknown" && this.bootId && tag !== this.bootId) {
        // Every process of that earlier boot has ended. Keep the evidence, resolved.
        try {
          renameSync(join(dirname(this.file), name), join(dirname(this.file), `${base}.resolved-${name.slice(base.length + 1)}`));
          this.note("corrupt ledger evidence from an earlier boot resolved.");
          continue;
        } catch {
          // Still in place: still unresolved.
        }
      }
      unresolved.push(name);
    }
    this.evidence = unresolved;
  }

  async runRecovery() {
    try {
      try {
        this.bootId = (await this.processes.bootId?.()) ?? null;
      } catch {
        this.bootId = null;
      }
      this.checkEvidence();
      if (!this.loadPrevious() && this.entries.length === 0) return this.status();
      await this.sweepPrevious();
    } catch {
      this.note("process recovery failed.");
    }
    return this.status();
  }

  async sweepPrevious() {
    const targets = this.entries.filter((entry) => this.previous.has(entry.id));
    if (targets.length === 0) return;
    const results = await sweepEntries(targets, { ...this.processes, platform: this.platform });
    let cleaned = 0;
    for (const [id, result] of results) {
      if (result === "sessionless") this.sessionless.add(id);
      else this.sessionless.delete(id);
      if (result !== "gone") continue;
      this.previous.delete(id);
      this.entries = this.entries.filter((entry) => entry.id !== id);
      cleaned += 1;
    }
    if (cleaned > 0) this.persist();
    const left = this.previous.size;
    this.note(`recovery: ${cleaned} earlier process record(s) confirmed gone, ${left} unresolved`
      + `${this.sessionless.size ? ` (${this.sessionless.size} without a session, kept and not terminated)` : ""}.`);
  }

  /** Try earlier runs' unresolved records again (Continue does this before refusing). */
  retry() {
    if (!this.recovered) return this.recover();
    if (this.previous.size === 0 && !this.unreadable && this.evidence.length === 0 && !this.evidenceUnknown) {
      return Promise.resolve(this.status());
    }
    this.retrying ??= (async () => {
      try {
        if (this.evidence.length > 0 || this.evidenceUnknown) this.checkEvidence();
        if (this.unreadable && !this.loadPrevious()) return this.status();
        await this.sweepPrevious();
      } catch {
        this.note("process recovery retry failed.");
      }
      return this.status();
    })().finally(() => {
      this.retrying = null;
    });
    return this.retrying;
  }

  status() {
    return {
      unresolved: this.blocking(),
      unreadable: this.unreadable || this.corrupt || this.evidence.length > 0 || this.evidenceUnknown,
    };
  }

  /** Earlier records that keep a restore refused (a sessionless one cannot conflict with it). */
  blocking() {
    let count = 0;
    for (const id of this.previous) if (!this.sessionless.has(id)) count += 1;
    return count;
  }

  /** Why a restore must wait, or null. A restore may load a session an old process still holds. */
  blockedReason() {
    if (!this.recovered) return RECOVERY_PENDING;
    return this.blocking() > 0 || this.unreadable || this.corrupt || this.evidence.length > 0 || this.evidenceUnknown
      ? RECOVERY_UNCONFIRMED
      : null;
  }

  add(entry) {
    this.entries.push(entry);
    return this.persist();
  }

  remove(id) {
    const before = this.entries.length;
    this.entries = this.entries.filter((entry) => entry.id !== id);
    if (this.entries.length !== before) this.persist();
  }

  /** Start `agent acp` in `cwd`, recorded in the ledger before it is used. */
  spawn(cwd) {
    if (!this.recovered) throw new Error(RECOVERY_PENDING);
    const spec = this.spec(cwd);
    return this.guard ? this.spawnGuarded(cwd, spec) : this.spawnDirect(cwd, spec);
  }

  spawnDirect(cwd, spec) {
    const child = this.spawnImpl(spec.command, spec.args, {
      cwd,
      env: spec.env,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.launch = spec.launch;
    if (!validPid(child.pid)) return child;
    const entry = {
      id: randomUUID(),
      run: this.runId,
      owner: this.owner,
      guard: null,
      agent: { pid: child.pid, at: this.now(), start: readStartKey(child.pid, { platform: this.platform }) },
    };
    child.once("exit", () => this.remove(entry.id));
    if (!this.add(entry)) {
      queueMicrotask(() => {
        const error = new Error(RECORD_FAILED);
        error.transportError = true;
        if (child.listenerCount("error") > 0) child.emit("error", error);
        try {
          child.kill();
        } catch {
          // Already gone.
        }
      });
    }
    return child;
  }

  spawnGuarded(cwd, spec) {
    const token = randomBytes(16).toString("hex");
    const payload = Buffer.from(JSON.stringify({
      command: spec.command,
      args: spec.args,
      graceMs: this.graceMs,
      stripRunAsNode: this.guard.runAsNode === true,
    }), "utf8").toString("base64");
    const env = { ...spec.env };
    if (this.guard.runAsNode) env.ELECTRON_RUN_AS_NODE = "1";
    const guardChild = this.spawnImpl(
      this.guard.runtime,
      [this.guard.script, `--deskpet-guard=${token}`, `--parent=${process.pid}`, `--spec=${payload}`],
      { cwd, env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe", "ipc"] },
    );
    const entry = { id: randomUUID(), run: this.runId, owner: this.owner, guard: null, agent: null, gated: true };
    const guarded = new GuardedProcess({
      guard: guardChild,
      now: this.now,
      ...this.guardTimings,
      terminateAgent: (agent, context) => this.terminateAgent(entry, agent, context),
      hooks: {
        agent: (agent) => {
          entry.agent = { pid: agent.pid, at: agent.at, start: readStartKey(agent.pid, { platform: this.platform }) };
          // Phase 2: ACP reaches the agent only once its PID is durably recorded.
          if (!this.persist() || !guarded.open()) guarded.fail(new Error(RECORD_FAILED));
        },
        settled: () => this.remove(entry.id),
        unresolved: () => this.note("a Cursor process could not be confirmed stopped; its record is kept."),
      },
    });
    guarded.launch = spec.launch;
    if (validPid(guardChild.pid)) {
      entry.guard = { pid: guardChild.pid, at: this.now(), start: readStartKey(guardChild.pid, { platform: this.platform }), token };
      // Phase 1: the guard starts its agent only once the guard itself is durably recorded. If the
      // record fails, it is never authorized, so it is ended with nothing started.
      if (!this.add(entry) || !guarded.start(token)) guarded.fail(new Error(RECORD_FAILED));
    }
    return guarded;
  }

  /** The guard could not end its agent (or is gone): end it by recorded PID, verified. */
  async terminateAgent(entry, agent, context = {}) {
    const expect = { kind: "agent", platform: this.platform, parentPid: entry.guard?.pid, notBefore: entry.guard?.at };
    if (agent) return terminateVerified(entry.agent ?? { ...agent, start: null }, expect, this.processes);
    if (!entry.guard) return "unconfirmed";
    const ops = { ...this.processes, platform: this.platform };
    // The guard never reported its agent. If it already exited, its PID was ours until then (we held
    // its handle); otherwise it is verified alive, stopped, and its children are checked again.
    const outcome = Number.isFinite(context.guardExitAt)
      ? await endAgentsOfExitedGuard(entry.guard, ops, context)
      : await endUnrecordedAgents(entry.guard, ops);
    return outcome === "gone" ? "gone" : "unconfirmed";
  }
}
