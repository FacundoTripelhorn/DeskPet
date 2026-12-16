import { spawn as nodeSpawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, renameSync } from "node:fs";
import { basename } from "node:path";
import { agentSpawnSpec } from "../providers/cursor/launch.mjs";
import { readStartKey } from "../providers/cursor/process-facts.mjs";
import { systemProcesses } from "../providers/cursor/process-identity.mjs";
import { codeSuffix, evidenceFile, unresolvedEvidence } from "./ledger-evidence.mjs";
import { readLedger, writeLedger } from "./process-ledger.mjs";
import { spawnDirect, spawnGuarded, terminateAgent } from "./process-spawn.mjs";
import { SweepResult, sweepEntries } from "./process-sweep.mjs";

export { LEDGER_VERSION, PROCESS_LEDGER_FILE, readLedger, validEntry, writeLedger } from "./process-ledger.mjs";
export { endAgentsOfExitedGuard, endUnrecordedAgents, queryInBatches, sweepEntries } from "./process-sweep.mjs";

/**
 * Process ownership across runs.
 *
 * Every Cursor process DeskPet starts is written to a small ledger in `userData` before it is
 * used (process-ledger.mjs), and removed only once its exit is confirmed. After a crash or End
 * Task, the records are still there. At the next start, before anything can spawn, run Check
 * again or Continue, the sweep (process-sweep.mjs) ends each recorded process that is still
 * running and verifiably the same process (process-identity.mjs), and confirms it is gone. A
 * record it cannot decide stays, and Continue stays refused (a restore would `session/load` a
 * session that may still be live in the old process).
 */

export const RECOVERY_PENDING = "DeskPet is still checking for Cursor processes from its last run. Try again in a moment.";

export const RECOVERY_UNCONFIRMED =
  "DeskPet could not confirm that Cursor processes from its last run have stopped, so it will not restore a Cursor session yet. Local history is intact. Try again in a moment.";

const DEFAULT_GRACE_MS = 5_000;

/**
 * @typedef {import("./process-ledger.mjs").LedgerEntry} LedgerEntry
 * @typedef {import("./process-ledger.mjs").LedgerRecord} LedgerRecord
 * @typedef {import("./process-spawn.mjs").SpawnSpec} SpawnSpec
 * @typedef {import("../providers/cursor/process-identity.mjs").ProcessOps} ProcessOps
 * @typedef {{ runtime: string, script: string, runAsNode?: boolean }} GuardLaunch
 * @typedef {{ unresolved: number, unreadable: boolean }} RecoveryStatus
 * @typedef {{
 *   file: string, guard?: GuardLaunch | null, spec?: (cwd: string) => SpawnSpec, spawnImpl?: typeof nodeSpawn,
 *   processes?: Partial<ProcessOps>, platform?: NodeJS.Platform, now?: () => number, log?: (message: string) => void,
 *   graceMs?: number, guardTimings?: Partial<import("../providers/cursor/guard-protocol.mjs").GuardedProcessOptions>,
 *   readDir?: (folder: string) => string[],
 * }} OwnershipOptions
 */

/**
 * Starts, records and recovers DeskPet's Cursor processes. `guard` is `{ runtime, script,
 * runAsNode }` (the guard script run by DeskPet's own executable) or null to start `agent acp`
 * directly (still recorded and swept, but nothing ends it the moment DeskPet dies). `graceMs` is
 * how long the guard waits after stdin EOF before ending its agent; `processes` and
 * `guardTimings` are replacements for tests.
 */
export class ProcessOwnership {
  /** @param {OwnershipOptions} options */
  constructor({
    file, guard = null, spec = agentSpawnSpec, spawnImpl = nodeSpawn, processes = {}, platform = process.platform,
    now = Date.now, log = () => {}, graceMs = DEFAULT_GRACE_MS, guardTimings = {}, readDir = readdirSync,
  }) {
    if (typeof file !== "string" || !file) throw new Error("ProcessOwnership needs a ledger file.");
    this.file = file;
    this.guard = guard;
    this.spec = spec;
    this.spawnImpl = spawnImpl;
    /** @type {ProcessOps} */
    this.processes = { ...systemProcesses, ...processes };
    this.platform = platform;
    this.now = now;
    this.log = log;
    this.graceMs = graceMs;
    this.guardTimings = guardTimings;
    this.runId = randomUUID();
    /** @type {LedgerRecord} */
    this.owner = { pid: process.pid, at: now(), start: readStartKey(process.pid, { platform }) };
    /** @type {LedgerEntry[]} Every entry the ledger holds: earlier runs' unresolved ones and this run's live ones. */
    this.entries = [];
    /** @type {Set<string>} Earlier runs' entries not yet confirmed gone. */
    this.previous = new Set();
    /** Set while the ledger could not be read, so earlier runs' processes are unknown. */
    this.unreadable = false;
    /** The ledger was found invalid in this run (its evidence file blocks later runs too). */
    this.corrupt = false;
    /** @type {string[]} Unresolved corrupt-ledger evidence files: earlier records nobody could read. */
    this.evidence = [];
    /** The ledger's folder could not be listed, so evidence may exist unseen: blocks until it can. */
    this.evidenceUnknown = false;
    this.readDir = readDir;
    /** @type {string | null} This boot's id, or null when the platform cannot say. */
    this.bootId = null;
    /** @type {Set<string>} Earlier runs' records that may leak a process but cannot hold a session (see sweepEntries). */
    this.sessionless = new Set();
    /** The invalid ledger could not be moved aside, so it must not be overwritten. */
    this.corruptKept = false;
    this.recovered = false;
    /** @type {Promise<RecoveryStatus> | null} */
    this.recovering = null;
    /** @type {Promise<RecoveryStatus> | null} */
    this.retrying = null;
  }

  /** @param {string} message */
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
      this.note(`ledger write failed${codeSuffix(error)}.`);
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

  /** Keep a corrupt ledger as evidence, start a new ledger, and refuse Continue for this run. */
  keepCorrupt() {
    const evidence = evidenceFile(this.file, this.now(), this.bootId);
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
  }

  loadPrevious() {
    const loaded = readLedger(this.file);
    if ("error" in loaded) {
      this.unreadable = true;
      this.note(`ledger unreadable${codeSuffix(loaded.error)}.`);
      return false;
    }
    if ("corrupt" in loaded) {
      this.keepCorrupt();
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
    const found = unresolvedEvidence({ file: this.file, bootId: this.bootId, readDir: this.readDir, note: (message) => this.note(message) });
    // Unknown means unresolved, independently of whether the ledger itself can be read.
    this.evidenceUnknown = found === null;
    if (found) this.evidence = found;
  }

  async runRecovery() {
    try {
      try {
        this.bootId = (await this.processes.bootId?.()) ?? null;
      } catch {
        // No boot id: evidence from an earlier boot then needs the manual step.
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
      if (result === SweepResult.SESSIONLESS) this.sessionless.add(id);
      else this.sessionless.delete(id);
      if (result !== SweepResult.GONE) continue;
      this.previous.delete(id);
      this.entries = this.entries.filter((entry) => entry.id !== id);
      cleaned += 1;
    }
    if (cleaned > 0) this.persist();
    const left = this.previous.size;
    this.note(`recovery: ${cleaned} earlier process record(s) confirmed gone, ${left} unresolved`
      + `${this.sessionless.size ? ` (${this.sessionless.size} without a session, kept and not terminated)` : ""}.`);
  }

  get unknownRecords() {
    return this.unreadable || this.corrupt || this.evidence.length > 0 || this.evidenceUnknown;
  }

  /** Try earlier runs' unresolved records again (Continue does this before refusing). @returns {Promise<RecoveryStatus>} */
  retry() {
    if (!this.recovered) return this.recover();
    if (this.previous.size === 0 && !this.unreadable && this.evidence.length === 0 && !this.evidenceUnknown) {
      return Promise.resolve(this.status());
    }
    this.retrying ??= this.runRetry().finally(() => {
      this.retrying = null;
    });
    return this.retrying;
  }

  async runRetry() {
    try {
      if (this.evidence.length > 0 || this.evidenceUnknown) this.checkEvidence();
      if (this.unreadable && !this.loadPrevious()) return this.status();
      await this.sweepPrevious();
    } catch {
      this.note("process recovery retry failed.");
    }
    return this.status();
  }

  /** @returns {RecoveryStatus} */
  status() {
    return { unresolved: this.blocking(), unreadable: this.unknownRecords };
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
    return this.blocking() > 0 || this.unknownRecords ? RECOVERY_UNCONFIRMED : null;
  }

  /** @param {LedgerEntry} entry */
  add(entry) {
    this.entries.push(entry);
    return this.persist();
  }

  /** @param {string} id */
  remove(id) {
    const before = this.entries.length;
    this.entries = this.entries.filter((entry) => entry.id !== id);
    if (this.entries.length !== before) this.persist();
  }

  /** Start `agent acp` in `cwd`, recorded in the ledger before it is used. @param {string} cwd */
  spawn(cwd) {
    if (!this.recovered) throw new Error(RECOVERY_PENDING);
    const spec = this.spec(cwd);
    return this.guard ? spawnGuarded(this, cwd, spec) : spawnDirect(this, cwd, spec);
  }

  /**
   * The guard could not end its agent (or is gone): end it by recorded PID, verified.
   * @param {LedgerEntry} entry @param {import("./process-spawn.mjs").AgentRecord | null} agent
   * @param {Partial<import("./process-spawn.mjs").TerminateContext>} [context]
   */
  terminateAgent(entry, agent, context = {}) {
    return terminateAgent(this, entry, { agent, context });
  }
}
