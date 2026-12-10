import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/*
 * Shared by the process-ownership tests (fake process tables and real processes): a temporary
 * ledger folder and a bounded wait.
 */

/** How long `until` waits by default before it fails with its label. */
const UNTIL_DEFAULT_MS = 10_000;
const POLL_MS = 10;

/**
 * A temporary folder removed after the test.
 * @param {{ after(fn: () => void): void }} t
 * @returns {string}
 */
export function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "deskpet-ownership-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

/**
 * Wait until `predicate` holds; fail with `label` after `ms`.
 * @param {() => unknown} predicate
 * @param {string} label
 * @param {number} [ms]
 * @returns {Promise<void>}
 */
export async function until(predicate, label, ms = UNTIL_DEFAULT_MS) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > ms) throw new Error(`timed out waiting for ${label}`);
    await sleep(POLL_MS);
  }
}
