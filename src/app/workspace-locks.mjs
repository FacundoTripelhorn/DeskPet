// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from "node:path";

/** A project folder whose identity cannot be established. Starts are refused (architecture §7.3). */
export const WORKSPACE_UNKNOWN = "DeskPet couldn't check whether another session uses this folder.";

const MAX_GIT_WALK = 64;

function stripTrailing(directory) {
  const root = parse(directory).root;
  let path = directory;
  while (path.length > root.length && (path.endsWith("/") || path.endsWith("\\"))) path = path.slice(0, -1);
  return path;
}

/**
 * Platforms whose default file system ignores case (NTFS; APFS as macOS formats it). Folding there
 * can only make two folders that differ in case share one lock on a case-sensitive volume, which
 * refuses a start; it never lets two sessions write one folder.
 */
const CASE_INSENSITIVE_PLATFORMS = new Set(["win32", "darwin"]);

/** Path key: resolved, NFC, and case-folded where the file system ignores case. Never a raw string prefix. */
export function pathKey(directory, platform = process.platform) {
  let key = stripTrailing(resolve(directory));
  key = key.normalize("NFC");
  if (CASE_INSENSITIVE_PLATFORMS.has(platform)) key = key.toLowerCase();
  return key;
}

const nodeFs = { lstatSync, realpathSync, statSync };

function filesystem(fs) {
  return fs ?? nodeFs;
}

function realpathNative(fs, directory) {
  const realpath = fs.realpathSync?.native ?? fs.realpathSync;
  return realpath(directory);
}

/**
 * `.git` as a directory or a file (a linked worktree). ENOENT means there is no entry.
 * Any other error — permission, I/O, or an unexpected code — means the scope cannot be
 * known. Treating that as "no .git" would lock a child folder on its own and split one repo.
 */
function gitEntry(directory, fs) {
  try {
    const stat = fs.lstatSync(join(directory, ".git"));
    return stat.isDirectory() || stat.isFile();
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    const refused = new Error(WORKSPACE_UNKNOWN);
    refused.workspace = true;
    refused.code = error?.code ?? null;
    throw refused;
  }
}

/**
 * Nearest ancestor (inclusive, at most 64 levels, stop at the volume root) that contains a
 * `.git` directory or file. A linked worktree's `.git` file is its own root. No `git` binary.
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

function containsKey(parentKey, childKey) {
  if (parentKey === childKey) return true;
  const rel = relative(parentKey, childKey);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function identitiesConflict(left, right) {
  if (left.pathKey === right.pathKey || containsKey(left.pathKey, right.pathKey) || containsKey(right.pathKey, left.pathKey)) return true;
  return Boolean(left.fileKey && right.fileKey && left.fileKey === right.fileKey);
}

/**
 * Canonical identity of a project folder, used only for the writer lock.
 * The ACP `cwd` stays the path DeskPet recorded (architecture §7.4).
 * @param {string} dir
 * @param {object | null} [fs] injected `{ lstatSync, realpathSync, statSync }` for tests
 */
export function workspaceIdentity(dir, fs = null) {
  const io = filesystem(fs);
  let real;
  try {
    real = stripTrailing(realpathNative(io, dir));
  } catch {
    const error = new Error(WORKSPACE_UNKNOWN);
    error.workspace = true;
    throw error;
  }
  let scope;
  let stat;
  try {
    scope = gitScope(real, io);
    stat = io.statSync(scope, { bigint: true });
  } catch (error) {
    if (error?.workspace === true) throw error;
    const refused = new Error(WORKSPACE_UNKNOWN);
    refused.workspace = true;
    throw refused;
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
 * One live writer per workspace scope (architecture §7). Overlapping scopes — the same folder,
 * an ancestor, or a descendant — conflict, by canonical path and by volume/file id.
 */
export class WorkspaceLocks {
  /**
   * @param {object | null} [fs] injected filesystem. Production uses `node:fs`.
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
      const error = new Error(WORKSPACE_UNKNOWN);
      error.workspace = true;
      throw error;
    }
    for (const held of this.held.values()) {
      if (!identitiesConflict(held.identity, identity)) continue;
      const error = new Error(heldFolderMessage(held.title || "A conversation", held.identity.folder, meta.restoring === true));
      error.workspace = true;
      throw error;
    }
    const title = typeof meta.title === "string" && meta.title.trim() ? meta.title.trim() : "A conversation";
    this.held.set(owner, { identity, title });
    return this.held.get(owner);
  }

  release(owner) {
    this.held.delete(owner);
  }

  has(owner) {
    return this.held.has(owner);
  }
}
