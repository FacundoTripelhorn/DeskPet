/**
 * Shareable redaction for `scripts/probe-session-list.mjs` acceptance evidence.
 * Never emit full paths, session ids, titles, credentials, or raw provider text.
 */

const PATH_LIKE = /([A-Za-z]:\\|\\\\|\/(?:Users|home|home\/|var\/|tmp\/|opt\/|Users\/))[^\s"',}]*/gi;
const SECRET_LIKE = /(Bearer\s+[A-Za-z0-9._~+/-]+=*|(?:api[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|secret|password|authorization)(["']?\s*[:=]\s*["']?)[^\s"',}]+)/gi;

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
 * @returns {{ kind: string, code: string|number|null }}
 */
export function categorizeProbeError(error) {
  const code = error?.rpc?.code ?? error?.code ?? null;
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

/** Ignore noisy agent chatter; only acknowledge known notification method names. */
export function formatNotify(method) {
  if (typeof method !== "string" || !method) return null;
  if (method.startsWith("session/") || method.startsWith("cursor/") || method === "notifications/message") {
    return `notify ${method}`;
  }
  return "notify (other)";
}

/** Never echo stderr contents — only that stderr activity occurred. */
export function formatStderrActivity(byteLength) {
  const n = Number(byteLength) || 0;
  if (n <= 0) return null;
  return `stderr=bytes:${n > 400 ? "400+" : n}`;
}
