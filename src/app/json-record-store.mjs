import { promises as fsPromises } from "node:fs";
import { dirname } from "node:path";

/** What `load` found. Only `ok` and `missing` mean the file may be written later. */
export const LoadStatus = Object.freeze({
  OK: "ok",
  MISSING: "missing",
  UNREADABLE: "unreadable",
  CORRUPT: "corrupt",
  INVALID: "invalid",
});

/**
 * @template T
 * @typedef {{
 *   file: string,
 *   parse: (value: unknown) => T | null,
 *   maxBytes: number,
 *   label: string,
 *   fallback: string,
 *   fs?: JsonFs,
 *   log?: (message: string) => void,
 * }} JsonRecordStoreOptions
 */

/**
 * The file operations a store uses: Node's `fs.promises`, or a stand-in in tests.
 * @typedef {{
 *   stat(file: string): Promise<{ size: number }>,
 *   readFile(file: string, encoding: "utf8"): Promise<string>,
 *   mkdir(dir: string, options: { recursive: true }): Promise<unknown>,
 *   writeFile(file: string, text: string, encoding: "utf8"): Promise<void>,
 *   rename(from: string, to: string): Promise<void>,
 * }} JsonFs
 */

/**
 * @param {unknown} error
 * @returns {string | undefined}
 */
const errorCode = (error) => /** @type {NodeJS.ErrnoException} */ (error)?.code;

/**
 * One small validated JSON record in a file under Electron's `userData`, read and
 * written only by the main process. `label` names it in the log ("first-run state"),
 * and `fallback` says what DeskPet does when it cannot be read.
 *
 * It never holds a credential, a path or a message. Writes go to a temporary file
 * first and are renamed into place, one at a time. Neither `load` nor `save` throws,
 * and the log names failure codes only, never the user's folder.
 * @template T
 */
export class JsonRecordStore {
  /** @param {JsonRecordStoreOptions<T>} options */
  constructor({ file, parse, maxBytes, label, fallback, fs = fsPromises, log = () => {} }) {
    this.file = file;
    this.parse = parse;
    this.maxBytes = maxBytes;
    this.label = label;
    this.fallback = fallback;
    this.fs = fs;
    this.log = log;
    /** @type {Promise<unknown>} */
    this.writing = Promise.resolve();
  }

  /** @returns {Promise<{ status: typeof LoadStatus[keyof typeof LoadStatus], record: T | null }>} */
  async load() {
    let text;
    try {
      const stat = await this.fs.stat(this.file);
      if (stat.size > this.maxBytes) return this.failed(LoadStatus.INVALID, "is too large");
      text = await this.fs.readFile(this.file, "utf8");
    } catch (error) {
      const code = errorCode(error);
      if (code === "ENOENT") return { status: LoadStatus.MISSING, record: null };
      return this.failed(LoadStatus.UNREADABLE, `could not be read (${code ?? "error"})`);
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return this.failed(LoadStatus.CORRUPT, "is not valid JSON");
    }
    const record = this.parse(parsed);
    if (!record) return this.failed(LoadStatus.INVALID, "has an unexpected shape");
    return { status: LoadStatus.OK, record };
  }

  /**
   * @param {typeof LoadStatus[keyof typeof LoadStatus]} status
   * @param {string} problem
   */
  failed(status, problem) {
    this.log(`Saved ${this.label} ${problem}; ${this.fallback}.`);
    return { status, record: null };
  }

  /**
   * Resolves true once the record is on disk, and false when it is invalid or could not be written.
   * @param {unknown} record
   * @returns {Promise<boolean>}
   */
  save(record) {
    const valid = this.parse(record);
    if (!valid) return Promise.resolve(false);
    const next = this.writing.then(() => this.write(valid));
    this.writing = next;
    return next;
  }

  /** @param {T} record */
  async write(record) {
    const temp = `${this.file}.tmp`;
    try {
      await this.fs.mkdir(dirname(this.file), { recursive: true });
      await this.fs.writeFile(temp, `${JSON.stringify(record)}\n`, "utf8");
      await this.fs.rename(temp, this.file);
      return true;
    } catch (error) {
      const label = this.label.charAt(0).toUpperCase() + this.label.slice(1);
      this.log(`${label} could not be saved (${errorCode(error) ?? "error"}).`);
      return false;
    }
  }
}
