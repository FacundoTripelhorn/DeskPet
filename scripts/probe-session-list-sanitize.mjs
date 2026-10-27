/**
 * Shareable redaction for `scripts/probe-session-list.mjs` acceptance evidence.
 * Never emit full paths, session ids, titles, credentials, or raw provider text.
 */

const PATH_LIKE = /([A-Za-z]:\\|\\\\|\/(?:Users|home|home\/|var\/|tmp\/|opt\/|Users\/))[^\s"',}]*/gi;
const SECRET_LIKE = /(Bearer\s+[A-Za-z0-9._~+/-]+=*|(?:api[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|secret|password|authorization)(["']?\s*[:=]\s*["']?)[^\s"',}]+)/gi;

/** Known ACP / Cursor agent→client method names that may appear during a list probe. */
const KNOWN_NOTIFY_METHODS = new Set([
  "session/update",
  "session/request_permission",
  "notifications/message",
  "cursor/ask_question",
  "cursor/create_plan",
  "cursor/update_todos",
  "cursor/task",
  "cursor/generate_image",
]);

/** Accept only finite integer JSON-RPC error codes; never pass through strings/objects. */
export function numericRpcCode(value) {
  if (typeof value === "number" && Number.isFinite(value) && Number.isInteger(value)) return value;
  return null;
}

/**
 * Wrap spawn / pipe / launch failures so formatFatal never depends on Node's path-rich
 * Error inspection (error.path, error.spawnargs, etc.).
 */
export function transportFailure(error) {
  const code = typeof error?.code === "string" ? error.code : null;
  const kind = code === "ENOENT" ? "missing"
    : code === "EACCES" || code === "EPERM" ? "denied"
      : code === "EPIPE" ? "pipe"
        : "failed";
  const failure = new Error(`Cursor ACP launch ${kind}`);
  failure.transportError = true;
  if (code) failure.code = code;
  return failure;
}

/** Strip absolute paths and credential-shaped fragments from diagnostic text. */
export function scrubText(value) {
  const text = typeof value === "string" ? value : value == null ? "" : String(value);
  return text
    .replace(SECRET_LIKE, "[REDACTED]")
    .replace(PATH_LIKE, "[path]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

/**
 * Categorize auth / RPC / transport failures without echoing raw provider messages.
 * @returns {{ kind: string, code: number|null }}
 */
export function categorizeProbeError(error) {
  const code = numericRpcCode(error?.rpc?.code) ?? numericRpcCode(error?.code);
  const message = scrubText(error?.message || error?.rpc?.message || "");
  const lower = message.toLowerCase();
  if (/auth|login|not logged|not signed|authentication required/.test(lower) || code === -32000) {
    return { kind: "auth-required", code: code ?? -32000 };
  }
  if (/timeout/.test(lower)) return { kind: "timeout", code };
  if (/method not found|not advertised|unsupported/.test(lower) || code === -32601) {
    return { kind: "unsupported", code: code ?? -32601 };
  }
  if (/malformed|invalid params|parse/.test(lower) || code === -32602 || code === -32700) {
    return { kind: "malformed", code };
  }
  if (error?.transportError === true || /exited|not running|EPIPE|spawn/.test(lower)) {
    return { kind: "transport", code };
  }
  return { kind: "rpc-error", code };
}

/** Launch line: CLI note + whether a cwd was supplied — never the absolute path. */
export function formatLaunchLine({ note, cwdProvided }) {
  const safeNote = scrubText(note || "unknown");
  return `launch=${safeNote} cwd=${cwdProvided ? "provided" : "default"}`;
}

/**
 * Auth method summary for shareable evidence.
 * Never prints arbitrary method ids, names, or provider metadata.
 */
export function formatAuthMethods(authMethods) {
  const methods = Array.isArray(authMethods) ? authMethods : [];
  let cursorLogin = false;
  for (const method of methods) {
    if (method && typeof method === "object" && method.id === "cursor_login") {
      cursorLogin = true;
      break;
    }
  }
  return `authMethods.count=${methods.length} cursor_login=${cursorLogin ? "present" : "absent"}`;
}

/** Sanitize a small sample of session/list rows for shareable evidence. */
export function sanitizeSessionSample(sessions, probeCwd = null) {
  return (Array.isArray(sessions) ? sessions : []).slice(0, 3).map((row) => {
    const cwd = typeof row?.cwd === "string"
      ? (probeCwd && row.cwd === probeCwd ? "probe-cwd" : "other-cwd")
      : typeof row?.cwd;
    return {
      sessionId: typeof row?.sessionId === "string" ? "present" : typeof row?.sessionId,
      cwd,
      title: typeof row?.title === "string" ? (row.title.length > 0 ? "present" : "empty") : typeof row?.title,
      updatedAt: typeof row?.updatedAt === "string" ? "present" : typeof row?.updatedAt,
    };
  });
}

/** Summarize a session/list result without dumping raw rows. */
export function formatListSummary(label, result, probeCwd = null) {
  const count = Array.isArray(result?.sessions) ? result.sessions.length : "MISSING";
  const nextCursor = typeof result?.nextCursor === "string" && result.nextCursor ? "present" : "absent";
  const sample = JSON.stringify(sanitizeSessionSample(result?.sessions, probeCwd));
  return [
    `session/list.${label}.count=${count}`,
    `session/list.${label}.nextCursor=${nextCursor}`,
    `session/list.${label}.sample=${sample}`,
  ];
}

export function formatListError(label, error) {
  const { kind, code } = categorizeProbeError(error);
  return `session/list.${label}=ERROR kind=${kind} code=${code ?? "none"}`;
}

export function formatAuthFailure(error) {
  const { kind, code } = categorizeProbeError(error);
  return `authenticate=failed kind=${kind} code=${code ?? "none"}`;
}

export function formatFatal(error) {
  const { kind, code } = categorizeProbeError(error);
  return `FATAL kind=${kind} code=${code ?? "none"}`;
}

/**
 * Strict allowlist of known notification / agent-request method names.
 * Unknown provider-controlled strings become `notify (other)` — never echoed.
 */
export function formatNotify(method) {
  if (typeof method !== "string" || !method) return null;
  if (KNOWN_NOTIFY_METHODS.has(method)) return `notify ${method}`;
  return "notify (other)";
}

/** Never echo stderr contents — only that stderr activity occurred. */
export function formatStderrActivity(byteLength) {
  const n = Number(byteLength) || 0;
  if (n <= 0) return null;
  return `stderr=bytes:${n > 400 ? "400+" : n}`;
}

/**
 * Assemble a representative shareable probe transcript for regression tests.
 * Mirrors the fields the live script prints after redaction helpers run.
 */
export function assembleShareableProbeLines({
  launchNote = "windows-wrapper-resolution:2026.09.15-d2fe57e",
  cwdProvided = true,
  listAdvertised = true,
  loadSession = true,
  authMethods = [{ id: "cursor_login" }],
  authenticated = false,
  authError = null,
  listResult = null,
  listError = null,
  notifyMethods = [],
  stderrBytes = 0,
} = {}) {
  const lines = [
    formatLaunchLine({ note: launchNote, cwdProvided }),
    `sessionCapabilities.list=${listAdvertised ? "ADVERTISED" : "ABSENT"}`,
    `loadSession=${loadSession === true}`,
    formatAuthMethods(authMethods),
  ];
  if (authenticated) lines.push("authenticate=ok");
  else if (authError) lines.push(formatAuthFailure(authError));
  else lines.push("authenticate=failed kind=auth-required code=-32000");

  if (!listAdvertised) {
    lines.push("VERDICT=session/list NOT ADVERTISED — must not call");
  } else if (listError) {
    lines.push(formatListError("emptyParams", listError));
  } else if (listResult) {
    lines.push(...formatListSummary("emptyParams", listResult));
    lines.push("session/list.emptyParams=ok");
  }

  for (const method of notifyMethods) {
    const note = formatNotify(method);
    if (note) lines.push(note);
  }
  lines.push(`authenticated=${authenticated === true}`);
  const stderrNote = formatStderrActivity(stderrBytes);
  if (stderrNote) lines.push(stderrNote);
  return lines;
}
