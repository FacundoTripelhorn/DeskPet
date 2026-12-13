import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from "node:path";

/** A project folder whose identity cannot be established. Starts are refused (`docs/design.md`, "Workspace locks"). */
export const WORKSPACE_UNKNOWN = "DeskPet couldn't check whether another session uses this folder.";

const MAX_GIT_WALK = 64;

/**
 * @typedef {{ lstatSync: typeof lstatSync, realpathSync: typeof realpathSync, statSync: typeof statSync }} LockFs
 * @typedef {{ pathKey: string, fileKey: string | null, folder: string }} WorkspaceIdentity
 * @typedef {Error & { workspace: true, code?: string | null }} WorkspaceError
 */

/**
 * A refused start, marked so callers can tell it from other failures.
 * @param {string} message
 * @param {string | null} [code] the file system's error code, when one caused it
 * @returns {WorkspaceError}
 */
function workspaceError(message, code) {
  const error = /** @type {WorkspaceError} */ (new Error(message));
  error.workspace = true;
  if (code !== undefined) error.code = code;
  return error;
}

/**
 * Whether `error` is a refused start from the writer locks.
 * @param {unknown} error
 * @returns {error is WorkspaceError}
 */
export function isWorkspaceError(error) {
  return error instanceof Error && /** @type {WorkspaceError} */ (error).workspace === true;
}

/** @param {string} directory */
function stripTrailing(directory) {
  const root = parse(directory).root;
  let path = directory;
  while (path.length > root.length && (path.endsWith("/") || path.endsWith("\\"))) path = path.slice(0, -1);
  return path;
}

/**
 * Path key: resolved, NFC, and case-folded on Windows. Never a raw string prefix.
 * @param {string} directory
 */
export function pathKey(directory) {
  let key = stripTrailing(resolve(directory));
  key = key.normalize("NFC");
  if (process.platform === "win32") key = key.toLowerCase();
  return key;
}

const nodeFs = { lstatSync, realpathSync, statSync };

/**
 * @param {LockFs | null | undefined} fs
 * @returns {LockFs}
 */
function filesystem(fs) {
  return fs ?? nodeFs;
}

/**
 * @param {LockFs} fs
 * @param {string} directory
 */
function realpathNative(fs, directory) {
  const realpath = fs.realpathSync?.native ?? fs.realpathSync;
  return realpath(directory);
}

/**
 * `.git` as a directory or a file (a linked worktree). ENOENT means there is no entry.
 * Any other error — permission, I/O, or an unexpected code — means the scope cannot be
 * known. Treating that as "no .git" would lock a child folder on its own and split one repo.
 * @param {string} directory
 * @param {LockFs} fs
 */
function gitEntry(directory, fs) {
  try {
    const stat = fs.lstatSync(join(directory, ".git"));
    return stat.isDirectory() || stat.isFile();
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error)?.code;
    if (code === "ENOENT") return false;
    throw workspaceError(WORKSPACE_UNKNOWN, code ?? null);
  }
}

/**
 * Nearest ancestor (inclusive, at most 64 levels, stop at the volume root) that contains a
 * `.git` directory or file. A linked worktree's `.git` file is its own root. No `git` binary.
 * @param {string} real
 * @param {LockFs} fs
 */
function gitScope(real, fs) {
  let current = real;
  for (let depth = 0; depth < MAX_GIT_WALK; depth += 1) {
    if (gitEntry(current, fs)) return current;
    const parent = dirname(current);
    if (parent === current) return real;
    current = parent;
  }
  return real;
}

/**
 * @param {string} parentKey
 * @param {string} childKey
 */
function containsKey(parentKey, childKey) {
  if (parentKey === childKey) return true;
  const rel = relative(parentKey, childKey);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * @param {WorkspaceIdentity} left
 * @param {WorkspaceIdentity} right
 */
function identitiesConflict(left, right) {
  if (left.pathKey === right.pathKey || containsKey(left.pathKey, right.pathKey) || containsKey(right.pathKey, left.pathKey)) return true;
  return Boolean(left.fileKey && right.fileKey && left.fileKey === right.fileKey);
}

/**
 * Canonical identity of a project folder, used only for the writer lock.
 * The ACP `cwd` stays the path DeskPet recorded (`docs/design.md`, "Workspace locks").
 * @param {string} dir
 * @param {LockFs | null} [fs] injected `{ lstatSync, realpathSync, statSync }` for tests
 * @returns {WorkspaceIdentity}
 */
export function workspaceIdentity(dir, fs = null) {
  const io = filesystem(fs);
  let real;
  try {
    real = stripTrailing(realpathNative(io, dir));
  } catch {
    throw workspaceError(WORKSPACE_UNKNOWN);
  }
  let scope;
  let stat;
  try {
    scope = gitScope(real, io);
    stat = io.statSync(scope, { bigint: true });
  } catch (error) {
    if (/** @type {WorkspaceError} */ (error)?.workspace === true) throw error;
    throw workspaceError(WORKSPACE_UNKNOWN);
  }
  const fileKey = typeof stat.ino === "bigint" && stat.ino !== 0n ? `${stat.dev}:${stat.ino}` : null;
  return {
    pathKey: pathKey(scope),
    fileKey,
    folder: basename(scope) || basename(real) || "this folder",
  };
}

/**
 * Refusal when another live conversation holds the folder's scope. A start can go to General
 * instead; a restore must `session/load` in the folder it recorded, so only ending the holder helps.
 * @param {string} title the holding conversation's title
 * @param {string} folder the held scope's folder name, never a full path
 * @param {boolean} restoring whether the refused request is a Continue in Cursor
 */
export function heldFolderMessage(title, folder, restoring) {
  if (restoring) return `“${title}” already has a Cursor session in ${folder}. End it in History (Active now) to continue this conversation.`;
  return `**${title}** already has a Cursor session in **${folder}**. End it, or ask in General.`;
}

/**
 * One live writer per workspace scope (`docs/design.md`, "Workspace locks"). Overlapping scopes — the same folder,
 * an ancestor, or a descendant — conflict, by canonical path and by volume/file id.
 */
export class WorkspaceLocks {
  /**
   * @param {LockFs | null} [fs] injected filesystem. Production uses `node:fs`.
   */
  constructor(fs = null) {
    this.fs = fs;
    /** @type {Map<object, { identity: { pathKey: string, fileKey: string|null, folder: string }, title: string }>} */
    this.held = new Map();
  }

  /**
   * Reserve `dir` for `owner`. Synchronous. The same owner renewing the same scope is a no-op.
   * @param {object} owner
   * @param {string} dir recorded working directory, not yet canonicalized
   * @param {{ title?: string, restoring?: boolean }} [meta] `restoring`: the request is a Continue
   *   in Cursor, so a refusal says what lets this conversation continue in its own folder
   */
  acquire(owner, dir, meta = {}) {
    const identity = workspaceIdentity(dir, this.fs);
    const current = this.held.get(owner);
    if (current) {
      if (identitiesConflict(current.identity, identity)) return current;
      throw workspaceError(WORKSPACE_UNKNOWN);
    }
    for (const held of this.held.values()) {
      if (!identitiesConflict(held.identity, identity)) continue;
      throw workspaceError(heldFolderMessage(held.title || "A conversation", held.identity.folder, meta.restoring === true));
    }
    const title = typeof meta.title === "string" && meta.title.trim() ? meta.title.trim() : "A conversation";
    this.held.set(owner, { identity, title });
    return this.held.get(owner);
  }

  /** @param {object} owner */
  release(owner) {
    this.held.delete(owner);
  }

  /** @param {object} owner */
  has(owner) {
    return this.held.has(owner);
  }
}
