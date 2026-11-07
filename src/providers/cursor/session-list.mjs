// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
import { isAbsolute, resolve } from "node:path";

/**
 * ACP session/list helpers (Issue #7).
 * Spec: https://agentclientprotocol.com/protocol/v1/session-list
 * Listing is discovery only — it must never imply session/new or session/load.
 */

/** True when initialize advertised `sessionCapabilities.list` (even as `{}`). */
export function sessionListAdvertised(agentCapabilities) {
  return agentCapabilities?.sessionCapabilities?.list != null;
}

/**
 * Build request params. `cwd` must be absolute when provided. `cursor` is an opaque token.
 * Empty object is a valid first-page request.
 */
export function sessionListParams({ cwd = null, cursor = null } = {}) {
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

/** Keep only well-formed SessionInfo rows; drop junk instead of inventing sessions. */
export function normalizeSessionInfo(row) {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  if (typeof row.sessionId !== "string" || row.sessionId.length === 0) return null;
  if (typeof row.cwd !== "string" || row.cwd.length === 0 || !isAbsolute(row.cwd)) return null;
  const info = {
    sessionId: row.sessionId,
    cwd: resolve(row.cwd),
  };
  if (typeof row.title === "string") info.title = row.title;
  if (typeof row.updatedAt === "string") info.updatedAt = row.updatedAt;
  if (Array.isArray(row.additionalDirectories)) {
    const dirs = row.additionalDirectories.filter((entry) => typeof entry === "string" && isAbsolute(entry)).map((entry) => resolve(entry));
    if (dirs.length) info.additionalDirectories = dirs;
  }
  return info;
}

/**
 * Validate a session/list result. Requires a `sessions` array. Invalid rows are skipped.
 * `nextCursor` is kept only when it is a non-empty string.
 */
export function normalizeSessionListResult(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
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
  const out = { sessions };
  if (typeof result.nextCursor === "string" && result.nextCursor.length > 0) {
    out.nextCursor = result.nextCursor;
  }
  return out;
}
