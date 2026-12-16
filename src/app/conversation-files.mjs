import { randomUUID } from "node:crypto";
import { dirname } from "node:path";

/*
 * The file operations behind the conversation store: atomic writes (a temporary file, then a
 * rename), and the helpers that look at or set aside a saved file. They never delete a saved
 * conversation. The store passes its own `fs`, so a test can stand in for the disk.
 */

// Windows indexers and antivirus can hold a file for a moment; rename is retried briefly.
const RENAME_RETRY_MS = [40, 120, 300];
const RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const TEMP_SUFFIX = ".tmp";
const CORRUPT_SUFFIX = ".corrupt";

/*
 * The two size limits happen to be equal; they are separate limits on different files, so either
 * can change alone.
 */
/** The largest History index the store reads. */
export const MAX_INDEX_BYTES = 32 * 1024 * 1024;
/** The largest conversation file the store reads or writes. */
export const MAX_CONVERSATION_BYTES = 32 * 1024 * 1024;

/** Why the store could not read or write a conversation file, besides the file system's own codes. */
export const StoreErrorCode = Object.freeze({
  /** Larger than the store reads or writes. */
  TOO_LARGE: "ETOOLARGE",
  /** Not JSON. */
  NOT_JSON: "EJSON",
  /** Written by a newer DeskPet: left as it is. */
  NEWER: "ENEWER",
  /** JSON, but not a conversation (or not the one it is named for). */
  INVALID: "EINVALID",
});

/**
 * The file system calls the store makes: `node:fs` promises, or a test's stand-in.
 * @typedef {Pick<typeof import("node:fs").promises, "mkdir" | "writeFile" | "readFile" | "rename" | "unlink" | "stat" | "readdir">} StoreFs
 * @typedef {{ fs: StoreFs, retryDelay: (ms: number) => Promise<void> }} WriteTarget
 */

/**
 * Not unref'd: a write waiting for its retry is work in progress, and an unref'd timer would let a
 * process with nothing else pending exit mid-write (the retries are bounded: 40 + 120 + 300 ms).
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function wait(ms) {
  return new Promise((resolveWait) => {
    setTimeout(resolveWait, ms);
  });
}

/**
 * @param {unknown} error
 * @returns {string | undefined}
 */
function codeOf(error) {
  return /** @type {NodeJS.ErrnoException | null | undefined} */ (error)?.code;
}

/**
 * @param {WriteTarget} target
 * @param {string} from
 * @param {string} to
 */
async function renameWithRetry({ fs, retryDelay }, from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      const code = codeOf(error);
      if (code === undefined || !RETRY_CODES.has(code) || attempt >= RENAME_RETRY_MS.length) throw error;
      await retryDelay(RENAME_RETRY_MS[attempt]);
    }
  }
}

/**
 * Write `text` and a newline to a temporary file next to `file`, then rename it into place. A
 * failed write removes its temporary file and leaves `file` as it was.
 * @param {WriteTarget} target
 * @param {string} file
 * @param {string} text
 */
export async function atomicWrite(target, file, text) {
  const { fs } = target;
  await fs.mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID().slice(0, 8)}${TEMP_SUFFIX}`;
  try {
    await fs.writeFile(temp, `${text}\n`, { encoding: "utf8", flush: true });
    await renameWithRetry(target, temp, file);
  } catch (error) {
    // Best effort: a temporary file left behind is removed at the next start.
    await fs.unlink(temp).catch(() => {});
    throw error;
  }
}

/**
 * Read a JSON file of at most `maxBytes`. A larger file fails with `StoreErrorCode.TOO_LARGE` and
 * text that is not JSON with `StoreErrorCode.NOT_JSON`; any other error is the file system's own.
 * @param {StoreFs} fs
 * @param {string} file
 * @param {number} maxBytes
 * @returns {Promise<unknown>}
 */
export async function readJson(fs, file, maxBytes) {
  const stat = await fs.stat(file);
  if (stat.size > maxBytes) throw Object.assign(new Error("too large"), { code: StoreErrorCode.TOO_LARGE });
  const text = await fs.readFile(file, "utf8");
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error("not JSON"), { code: StoreErrorCode.NOT_JSON });
  }
}

/**
 * When a file was last changed, or null when that cannot be known.
 * @param {StoreFs} fs
 * @param {string} file
 * @returns {Promise<number | null>}
 */
export async function modifiedTime(fs, file) {
  try {
    const stat = await fs.stat(file);
    return Number.isFinite(stat?.mtimeMs) ? stat.mtimeMs : null;
  } catch {
    // Unknown is answered as unknown; the caller treats it as "not changed".
    return null;
  }
}

/**
 * Rename a damaged file to `<file>.corrupt`. It is never deleted.
 * @param {StoreFs} fs
 * @param {string} file
 */
export async function moveAside(fs, file) {
  try {
    await fs.rename(file, `${file}${CORRUPT_SUFFIX}`);
  } catch {
    // Leaving the damaged file in place is fine; it is skipped again next time.
  }
}

/** @param {string} name */
export function isTempFile(name) {
  return name.endsWith(TEMP_SUFFIX);
}
