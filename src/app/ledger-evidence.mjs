import { renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { SystemError, errorCode } from "../providers/cursor/process-facts.mjs";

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
const BOOT_TAG = /^[A-Za-z0-9-]{1,80}$/;
const UNKNOWN_BOOT = "unknown";

/** @param {string | null} bootId */
export function bootTag(bootId) {
  return typeof bootId === "string" && BOOT_TAG.test(bootId) ? bootId : UNKNOWN_BOOT;
}

/** The evidence file name for a corrupt ledger found now. @param {string} file @param {number} at @param {string | null} bootId */
export function evidenceFile(file, at, bootId) {
  return `${file}.corrupt-${at}-${bootTag(bootId)}`;
}

/** @param {unknown} error */
export function codeSuffix(error) {
  const code = errorCode(error);
  return typeof code === "string" ? ` (${code})` : "";
}

/**
 * Unresolved evidence next to `file`, after resolving any from an earlier boot. Null when the
 * folder could not be listed: unknown means unresolved.
 * @param {{ file: string, bootId: string | null, readDir: (folder: string) => string[], note: (message: string) => void }} context
 * @returns {string[] | null}
 */
export function unresolvedEvidence({ file, bootId, readDir, note }) {
  const base = basename(file);
  const folder = dirname(file);
  /** @type {string[]} */
  let names;
  try {
    names = readDir(folder);
  } catch (error) {
    if (errorCode(error) !== SystemError.NO_SUCH_FILE) {
      note(`ledger folder could not be listed${codeSuffix(error)}.`);
      return null;
    }
    names = [];
  }
  /** @type {string[]} */
  const unresolved = [];
  for (const name of names) {
    const match = name.startsWith(base) ? EVIDENCE.exec(name.slice(base.length)) : null;
    if (!match) continue;
    const tag = match[2] ?? UNKNOWN_BOOT;
    if (tag !== UNKNOWN_BOOT && bootId && tag !== bootId) {
      // Every process of that earlier boot has ended. Keep the evidence, resolved.
      try {
        renameSync(join(folder, name), join(folder, `${base}.resolved-${name.slice(base.length + 1)}`));
        note("corrupt ledger evidence from an earlier boot resolved.");
        continue;
      } catch {
        // Still in place: it stays unresolved below.
      }
    }
    unresolved.push(name);
  }
  return unresolved;
}
