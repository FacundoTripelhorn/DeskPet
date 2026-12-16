import { JsonRecordStore } from "./json-record-store.mjs";

export const FIRST_RUN_FILE = "first-run.json";

const MAX_FILE_BYTES = 1024;
/** The only record format DeskPet writes and reads. */
export const FIRST_RUN_VERSION = 1;

/** @typedef {{ version: typeof FIRST_RUN_VERSION, helpDismissed: boolean }} FirstRunRecord */

/**
 * Validates the saved first-run record. Anything unexpected returns null, and the
 * caller treats that as a first run: the optional help is simply offered again.
 * Only the fields DeskPet itself wrote are read, so a hand-edited file cannot
 * add settings.
 * @param {unknown} value
 * @returns {FirstRunRecord | null}
 */
export function parseFirstRunRecord(value) {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return null;
  const fields = /** @type {Record<string, unknown>} */ (value);
  if (fields.version !== FIRST_RUN_VERSION) return null;
  return { version: FIRST_RUN_VERSION, helpDismissed: fields.helpDismissed === true };
}

/**
 * Whether the optional welcome help was already seen, in one tiny JSON file
 * under Electron's `userData` folder. The main process is the only reader and
 * writer. The renderer can ask to dismiss the help, and cannot read, set or
 * reset the file. A first-run preference must never be able to stop DeskPet
 * from starting or from chatting, so neither `load` nor `save` throws.
 * @extends {JsonRecordStore<FirstRunRecord>}
 */
export class FirstRunStore extends JsonRecordStore {
  /**
   * @param {{ file: string, fs?: import("./json-record-store.mjs").JsonFs, log?: (message: string) => void }} options
   */
  constructor({ file, fs, log }) {
    super({
      file,
      fs,
      log,
      parse: parseFirstRunRecord,
      maxBytes: MAX_FILE_BYTES,
      label: "first-run state",
      fallback: "showing the welcome help again",
    });
  }
}
