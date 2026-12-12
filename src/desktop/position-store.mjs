import { promises as fsPromises } from "node:fs";
import { dirname } from "node:path";

const MAX_COORD = 100_000;
const MAX_FILE_BYTES = 4096;

/**
 * @typedef {{ x: number, y: number }} Point
 * @typedef {{ version: 1, cat: Point, relative: Point, displayId: number | null, hidden: boolean }} PositionRecord
 */

/**
 * @param {unknown} value
 * @returns {value is number}
 */
const finite = (value) => typeof value === "number" && Number.isFinite(value);

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isObject = (value) => value != null && typeof value === "object" && !Array.isArray(value);

/**
 * Validates a saved placement. Anything unexpected returns null so the caller
 * falls back to a default spot. The file is a hint about the user's choice,
 * never a source of truth about the current displays.
 * @param {unknown} value
 * @returns {PositionRecord | null}
 */
export function parsePositionRecord(value) {
  if (!isObject(value)) return null;
  if (value.version !== 1) return null;
  const { cat, relative, displayId } = value;
  if (!isObject(cat) || !finite(cat.x) || !finite(cat.y)) return null;
  if (Math.abs(cat.x) > MAX_COORD || Math.abs(cat.y) > MAX_COORD) return null;
  if (!isObject(relative) || !finite(relative.x) || !finite(relative.y)) return null;
  if (relative.x < 0 || relative.x > 1 || relative.y < 0 || relative.y > 1) return null;
  if (displayId !== null && !finite(displayId)) return null;
  return {
    version: 1,
    cat: { x: Math.round(cat.x), y: Math.round(cat.y) },
    relative: { x: relative.x, y: relative.y },
    displayId,
    // Older files have no flag; anything but `true` means he is shown.
    hidden: value.hidden === true,
  };
}

/**
 * Last meaningful pet placement in one small JSON file under userData.
 * Saves are debounced, so a drag writes once after the pointer settles.
 * Writes go to a temporary file first and are renamed into place.
 */
export class PositionStore {
  /**
   * @param {{
   *   file: string,
   *   fs?: any,
   *   delayMs?: number,
   *   setTimer?: (fn: () => void, ms: number) => any,
   *   clearTimer?: (timer: any) => void,
   *   log?: (message: string) => void,
   * }} options
   */
  constructor({
    file,
    fs = fsPromises,
    delayMs = 500,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    log = () => {},
  }) {
    this.file = file;
    this.fs = fs;
    this.delayMs = delayMs;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.log = log;
    /** @type {PositionRecord | null} */
    this.pending = null;
    /** @type {{ unref?: () => void } | null} */
    this.timer = null;
    /** @type {Promise<void>} */
    this.writing = Promise.resolve();
    /** @type {string | null} */
    this.lastWritten = null;
    this.closed = false;
  }

  async load() {
    let text;
    try {
      const stat = await this.fs.stat(this.file);
      if (stat.size > MAX_FILE_BYTES) {
        this.log("Saved pet position is too large; using the default position.");
        return { status: "invalid", record: null };
      }
      text = await this.fs.readFile(this.file, "utf8");
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error)?.code;
      if (code === "ENOENT") return { status: "missing", record: null };
      this.log(`Saved pet position could not be read (${code ?? "error"}); using the default position.`);
      return { status: "unreadable", record: null };
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.log("Saved pet position is not valid JSON; using the default position.");
      return { status: "corrupt", record: null };
    }
    const record = parsePositionRecord(parsed);
    if (!record) {
      this.log("Saved pet position has an unexpected shape; using the default position.");
      return { status: "invalid", record: null };
    }
    this.lastWritten = JSON.stringify(record);
    return { status: "ok", record };
  }

  /** @param {unknown} record */
  save(record) {
    if (this.closed) return;
    const valid = parsePositionRecord(record);
    if (!valid) return;
    this.pending = valid;
    if (this.timer) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.flush();
    }, this.delayMs);
    this.timer?.unref?.();
  }

  async flush() {
    if (this.timer) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    const record = this.pending;
    this.pending = null;
    if (record) {
      this.writing = this.writing.then(() => this.write(record));
    }
    await this.writing;
  }

  async close() {
    await this.flush();
    this.closed = true;
  }

  /** @param {PositionRecord} record */
  async write(record) {
    const text = JSON.stringify(record);
    if (text === this.lastWritten) return;
    const temp = `${this.file}.tmp`;
    try {
      await this.fs.mkdir(dirname(this.file), { recursive: true });
      await this.fs.writeFile(temp, `${text}\n`, "utf8");
      await this.fs.rename(temp, this.file);
      this.lastWritten = text;
    } catch (error) {
      this.log(`Pet position could not be saved (${/** @type {NodeJS.ErrnoException} */ (error)?.code ?? "error"}).`);
    }
  }
}
