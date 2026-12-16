import { isAbsolute, resolve } from "node:path";

/**
 * ACP session/list helpers.
 * Spec: https://agentclientprotocol.com/protocol/v1/session-list
 * Listing is discovery only — it must never imply session/new or session/load.
 */

/**
 * @typedef {{ sessionId: string, cwd: string, title?: string, updatedAt?: string, additionalDirectories?: string[] }} SessionInfo
 * @typedef {{ sessions: SessionInfo[], nextCursor?: string }} SessionListResult
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isObject = (value) => value != null && typeof value === "object" && !Array.isArray(value);

/**
 * True when initialize advertised `sessionCapabilities.list` (even as `{}`).
 * @param {{ sessionCapabilities?: { list?: unknown } } | null | undefined} agentCapabilities
 */
export function sessionListAdvertised(agentCapabilities) {
  return agentCapabilities?.sessionCapabilities?.list != null;
}

/**
 * Build request params. `cwd` must be absolute when provided. `cursor` is an opaque token.
 * Empty object is a valid first-page request.
 * @param {{ cwd?: unknown, cursor?: unknown }} [options]
 * @returns {{ cwd?: string, cursor?: string }}
 */
export function sessionListParams({ cwd = null, cursor = null } = {}) {
  /** @type {{ cwd?: string, cursor?: string }} */
  const params = {};
  if (cwd != null && cwd !== "") {
    if (typeof cwd !== "string" || !isAbsolute(cwd)) {
      throw new Error("session/list cwd must be an absolute path.");
    }
    params.cwd = resolve(cwd);
  }
  if (cursor != null && cursor !== "") {
    if (typeof cursor !== "string") {
      throw new Error("session/list cursor must be a string.");
    }
    params.cursor = cursor;
  }
  return params;
}

/**
 * Keep only well-formed SessionInfo rows; drop junk instead of inventing sessions.
 * @param {unknown} row
 * @returns {SessionInfo | null}
 */
export function normalizeSessionInfo(row) {
  if (!isObject(row)) return null;
  if (typeof row.sessionId !== "string" || row.sessionId.length === 0) return null;
  if (typeof row.cwd !== "string" || row.cwd.length === 0 || !isAbsolute(row.cwd)) return null;
  /** @type {SessionInfo} */
  const info = {
    sessionId: row.sessionId,
    cwd: resolve(row.cwd),
  };
  if (typeof row.title === "string") info.title = row.title;
  if (typeof row.updatedAt === "string") info.updatedAt = row.updatedAt;
  if (Array.isArray(row.additionalDirectories)) {
    const dirs = row.additionalDirectories.filter((entry) => typeof entry === "string" && isAbsolute(entry)).map((entry) => resolve(/** @type {string} */ (entry)));
    if (dirs.length) info.additionalDirectories = dirs;
  }
  return info;
}

/**
 * Validate a session/list result. Requires a `sessions` array. Invalid rows are skipped.
 * `nextCursor` is kept only when it is a non-empty string.
 * @param {unknown} result
 * @returns {SessionListResult}
 */
export function normalizeSessionListResult(result) {
  if (!isObject(result)) {
    throw new Error("session/list returned a malformed result.");
  }
  if (!Array.isArray(result.sessions)) {
    throw new Error("session/list result is missing sessions.");
  }
  const sessions = [];
  for (const row of result.sessions) {
    const info = normalizeSessionInfo(row);
    if (info) sessions.push(info);
  }
  /** @type {SessionListResult} */
  const out = { sessions };
  if (typeof result.nextCursor === "string" && result.nextCursor.length > 0) {
    out.nextCursor = result.nextCursor;
  }
  return out;
}
