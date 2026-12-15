import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { SystemError, errorCode, validPid } from "../providers/cursor/process-facts.mjs";

/**
 * The process ledger's format and its atomic file (process-ownership.mjs explains what it is for).
 * It holds PIDs, record times, start tokens and the guard's random token. No paths, prompts,
 * conversation or session ids. Writes are atomic (temporary file, fsync, rename).
 */

export const LEDGER_VERSION = 1;
/** The ledger's file name under Electron's `userData`. */
export const PROCESS_LEDGER_FILE = "cursor-processes.json";
const WRITE_ATTEMPTS = 4;
const WRITE_RETRY_MS = 25;
/** Windows: a scanner or indexer can hold the file for a moment. */
const TRANSIENT_WRITE_ERRORS = Object.freeze(["EPERM", "EBUSY", "EACCES"]);
const START_KEY_PATTERN = /^\d+$/;
const TOKEN_PATTERN = /^[a-f0-9]{32}$/;
const PRIVATE_FOLDER = 0o700;
const PRIVATE_FILE = 0o600;

/**
 * @typedef {{ pid: number, at: number, start: string | null }} LedgerRecord
 * @typedef {LedgerRecord & { token: string }} GuardRecord
 * @typedef {{
 *   id: string, run: string, owner: LedgerRecord, guard: GuardRecord | null, agent: LedgerRecord | null, gated?: boolean,
 * }} LedgerEntry
 * @typedef {{ entries: LedgerEntry[], missing?: true } | { corrupt: true } | { error: unknown }} LedgerRead
 * @typedef {Pick<typeof import("node:fs"), "mkdirSync" | "openSync" | "writeSync" | "fsyncSync" | "closeSync" | "renameSync" | "rmSync">} LedgerFs
 */

/** @param {number} ms */
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // Without Atomics.wait the retry simply happens sooner.
  }
}

/** @param {unknown} value @returns {Record<string, unknown> | null} */
function fields(value) {
  return value && typeof value === "object" ? /** @type {Record<string, unknown>} */ (value) : null;
}

/** @param {unknown} input @param {{ token?: boolean }} [options] */
function validRecord(input, { token = false } = {}) {
  const value = fields(input);
  if (!value || !validPid(value.pid) || !Number.isFinite(value.at)) return false;
  if (value.start != null && !START_KEY_PATTERN.test(String(value.start))) return false;
  return !token || TOKEN_PATTERN.test(typeof value.token === "string" ? value.token : "");
}

/** @param {unknown} input @returns {input is LedgerEntry} */
export function validEntry(input) {
  const entry = fields(input);
  if (!entry || typeof entry.id !== "string" || typeof entry.run !== "string") return false;
  if (!validRecord(entry.owner)) return false;
  if (entry.guard != null && !validRecord(entry.guard, { token: true })) return false;
  if (entry.agent != null && !validRecord(entry.agent)) return false;
  if (entry.gated != null && typeof entry.gated !== "boolean") return false;
  return entry.guard != null || entry.agent != null;
}

/** @param {{ pid: number, at: number, start?: string | number | null } | null | undefined} value @returns {LedgerRecord | null} */
function pickRecord(value) {
  return value ? { pid: value.pid, at: value.at, start: value.start == null ? null : String(value.start) } : null;
}

/** @param {GuardRecord | null | undefined} value @returns {GuardRecord | null} */
function pickGuard(value) {
  const record = pickRecord(value);
  return record && value ? { ...record, token: value.token } : null;
}

/** Only the fields the ledger allows, so nothing else can ever be written to it. @param {LedgerEntry} entry @returns {LedgerEntry} */
function serializeEntry(entry) {
  return {
    id: entry.id,
    run: entry.run,
    owner: /** @type {LedgerRecord} */ (pickRecord(entry.owner)),
    guard: pickGuard(entry.guard),
    agent: pickRecord(entry.agent),
    // The guard was started with the two-phase handshake: an agent whose PID this record lacks never
    // received a request (agent-guard.mjs), so it cannot hold a Cursor session.
    gated: entry.gated === true,
  };
}

/**
 * Read the ledger. `{ entries }`, `{ missing: true }`, `{ corrupt: true }`, or `{ error }` (unreadable now).
 * @param {string} file @param {{ readFile?: (file: string, encoding: "utf8") => string }} [options] @returns {LedgerRead}
 */
export function readLedger(file, { readFile = readFileSync } = {}) {
  let text;
  try {
    text = readFile(file, "utf8");
  } catch (error) {
    if (errorCode(error) === SystemError.NO_SUCH_FILE) return { entries: [], missing: true };
    return { error };
  }
  try {
    const value = fields(JSON.parse(text));
    const entries = value?.entries;
    if (value?.version !== LEDGER_VERSION || !Array.isArray(entries) || !entries.every(validEntry)) return { corrupt: true };
    return { entries: entries.map((entry) => serializeEntry(entry)) };
  } catch {
    // Not JSON: the same as any other invalid ledger.
    return { corrupt: true };
  }
}

/** @param {LedgerFs} ops @param {{ file: string, temporary: string, text: string }} write */
function writeOnce(ops, { file, temporary, text }) {
  ops.mkdirSync(dirname(file), { recursive: true, mode: PRIVATE_FOLDER });
  const fd = ops.openSync(temporary, "w", PRIVATE_FILE);
  try {
    ops.writeSync(fd, text);
    ops.fsyncSync(fd);
  } finally {
    ops.closeSync(fd);
  }
  ops.renameSync(temporary, file);
}

/**
 * Atomically replace the ledger: write a private temporary file, fsync it, rename it over.
 * @param {string} file @param {LedgerEntry[]} entries @param {Partial<LedgerFs>} [fs]
 */
export function writeLedger(file, entries, fs = {}) {
  /** @type {LedgerFs} */
  const ops = { mkdirSync, openSync, writeSync, fsyncSync, closeSync, renameSync, rmSync, ...fs };
  const text = `${JSON.stringify({ version: LEDGER_VERSION, entries: entries.map(serializeEntry) })}\n`;
  const temporary = `${file}.${process.pid}.tmp`;
  /** @type {unknown} */
  let lastError = null;
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    try {
      writeOnce(ops, { file, temporary, text });
      return;
    } catch (error) {
      lastError = error;
      try {
        ops.rmSync(temporary, { force: true });
      } catch {
        // Nothing to clean up; the write's own error is the one reported.
      }
      const code = errorCode(error);
      if (typeof code !== "string" || !TRANSIENT_WRITE_ERRORS.includes(code)) break;
      sleepSync(WRITE_RETRY_MS);
    }
  }
  throw lastError;
}
