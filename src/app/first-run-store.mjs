import { promises as fsPromises } from "node:fs";
import { dirname } from "node:path";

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
 * reset the file.
 *
 * It never holds a credential, a path, a message, or anything about Cursor.
 * Writes go to a temporary file first and are renamed into place, one at a time.
 * Neither `load` nor `save` throws: a first-run preference must never be able to
 * stop DeskPet from starting or from chatting.
 */
export class FirstRunStore {
  /**
   * @param {{ file: string, fs?: any, log?: (message: string) => void }} options
   */
  constructor({ file, fs = fsPromises, log = () => {} }) {
    this.file = file;
    this.fs = fs;
    this.log = log;
    /** @type {Promise<unknown>} */
    this.writing = Promise.resolve();
  }

  async load() {
    let text;
    try {
      const stat = await this.fs.stat(this.file);
      if (stat.size > MAX_FILE_BYTES) {
        this.log("Saved first-run state is too large; showing the welcome help again.");
        return { status: "invalid", record: null };
      }
      text = await this.fs.readFile(this.file, "utf8");
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error)?.code;
      if (code === "ENOENT") return { status: "missing", record: null };
      this.log(`Saved first-run state could not be read (${code ?? "error"}); showing the welcome help again.`);
      return { status: "unreadable", record: null };
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.log("Saved first-run state is not valid JSON; showing the welcome help again.");
      return { status: "corrupt", record: null };
    }
    const record = parseFirstRunRecord(parsed);
    if (!record) {
      this.log("Saved first-run state has an unexpected shape; showing the welcome help again.");
      return { status: "invalid", record: null };
    }
    return { status: "ok", record };
  }

  /**
   * Resolves true once the record is on disk, and false when it could not be written.
   * @param {unknown} record
   * @returns {Promise<boolean>}
   */
  save(record) {
    const valid = parseFirstRunRecord(record);
    if (!valid) return Promise.resolve(false);
    const next = this.writing.then(() => this.write(valid));
    this.writing = next;
    return next;
  }

  /** @param {FirstRunRecord} record */
  async write(record) {
    const temp = `${this.file}.tmp`;
    try {
      await this.fs.mkdir(dirname(this.file), { recursive: true });
      await this.fs.writeFile(temp, `${JSON.stringify(record)}\n`, "utf8");
      await this.fs.rename(temp, this.file);
      return true;
    } catch (error) {
      this.log(`First-run state could not be saved (${/** @type {NodeJS.ErrnoException} */ (error)?.code ?? "error"}).`);
      return false;
    }
  }
}
