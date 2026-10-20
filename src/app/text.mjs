import { redact } from "../providers/cursor/connection.mjs";

// The lookbehind starts a match only at the beginning of a run, so a long run
// without "@" is scanned once instead of once per character.
const EMAIL = /(?<![A-Z0-9._%+-])[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const EMAIL_TAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]*$/;
const COMPLETE_EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export function redactTranscript(value) {
  const text = String(value ?? "").replaceAll("\u0000", "");
  return redact(text).replace(EMAIL, "[REDACTED]");
}

const STORAGE_PATTERNS = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, "[REDACTED PRIVATE KEY]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "[REDACTED]"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "[REDACTED]"],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "[REDACTED]"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[REDACTED]"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "[REDACTED]"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, "[REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[REDACTED]"],
];

/**
 * Text written to the local conversation files. It adds a few well-known
 * token shapes to the transcript redaction. Pattern matching cannot catch
 * every secret, so a saved transcript can still contain sensitive text.
 */
export function redactForStorage(value) {
  return STORAGE_PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), redactTranscript(value));
}

/**
 * Status, tool, and error text stays single-line and bounded.
 * A user instruction uses userInstructionText instead.
 */
export function sanitizeUserText(value) {
  return redactTranscript(value).replace(/\s+/g, " ").trim().slice(0, 500);
}

// A folder name can hold spaces ("Jane Doe"), so a path segment may be up to four
// words, as long as a separator follows it. The last segment ends at a space,
// because words after it are usually the message ("... agent.cmd ENOENT").
const WORD = String.raw`[^\\/\s"'<>|*?:]+`;
const SEGMENT = String.raw`${WORD}(?: ${WORD}){0,3}`;
const LAST = String.raw`[^\\/\s"'<>|*?:]*`;
const QUOTED_PATH = /(["'`])(?:(?:[A-Za-z]:[\\/]|\\\\)[^"'`\r\n]*|\/(?:[^"'`\r\n/]+\/)+[^"'`\r\n]*)\1/g;
const UNC_PATH = new RegExp(String.raw`\\\\(?:${SEGMENT}[\\/])+${LAST}`, "g");
const WINDOWS_PATH = new RegExp(String.raw`(?<![A-Za-z0-9])[A-Za-z]:[\\/](?:${SEGMENT}[\\/])*${LAST}`, "g");
// A path starts at a slash that is not part of a URL, a word, or a longer path.
const POSIX_PATH = new RegExp(String.raw`(?<![\w:./~-])\/(?:${SEGMENT}\/)+${LAST}`, "g");

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Replace local file-system paths with `<path>`. A path can carry a user name,
 * so diagnostics about the CLI, the handshake and session start show the fact,
 * not the location. This is for setup diagnostics only: tool steps keep the
 * file names they report.
 *
 * Quoted paths are replaced whole, whatever they contain. `identity` is the
 * running user's home folder and user name; they are removed wherever they
 * appear as a path, which covers a profile folder with spaces or a last folder
 * name that has a space in it.
 *
 * @param {unknown} value
 * @param {{ home?: string, user?: string }} [identity]
 */
export function redactPaths(value, identity = {}) {
  let text = String(value ?? "");
  const home = typeof identity.home === "string" ? identity.home.replace(/[\\/]+$/, "") : "";
  if (home.length > 3) {
    const pattern = home.split(/[\\/]+/).map(escapeRegex).join("[\\\\/]+");
    text = text.replace(new RegExp(String.raw`${pattern}(?:[\\/](?:${SEGMENT}[\\/])*${LAST})?`, "gi"), "<path>");
  }
  text = text
    .replace(QUOTED_PATH, "$1<path>$1")
    .replace(UNC_PATH, "<path>")
    .replace(WINDOWS_PATH, "<path>")
    .replace(POSIX_PATH, "<path>");
  // Whatever name is left inside a path-like fragment the patterns did not cover.
  const user = typeof identity.user === "string" ? identity.user.trim() : "";
  if (user.length >= 3) {
    text = text.replace(new RegExp(`(?<=[\\\\/])${escapeRegex(user)}(?=[\\\\/"'\`\\s]|$)`, "gi"), "<user>");
  }
  return text;
}

/**
 * The conversation shows the instruction forwarded to Cursor.
 * Line breaks stay, and the validated prompt is not shortened here.
 */
export function userInstructionText(value) {
  return typeof value === "string" ? value : String(value ?? "");
}

/**
 * Assistant text safe to show while more deltas may arrive.
 * A finished secret is redacted. An email that has started but does not yet
 * match the pattern stays out of the result until it is complete or flushed.
 */
export function streamingAssistantText(raw) {
  const text = String(raw ?? "").replaceAll("\u0000", "");
  return redactTranscript(text.slice(0, incompleteEmailCut(text)));
}

function incompleteEmailCut(text) {
  const match = EMAIL_TAIL.exec(text);
  if (!match) return text.length;
  if (COMPLETE_EMAIL.test(match[0])) return text.length;
  return match.index;
}
