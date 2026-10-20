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

const PATH_MARKERS = [
  /\bfile:[\\/]/i, // file:///Users/name/x, file:/home/name/x, file://server/share
  /(?<![A-Za-z0-9])[A-Za-z]:[\\/]/, // C:\ or C:/
  /\\\\[^\s\\]/, // \\server\share
  /[\w.)]\\[\w.]/, // folder\file
  // A slash that is not part of a URL or a word, followed by a folder: /home/name
  /(?<![\w:./~-])\/[^\s/]+\//,
  /~[\\/]/,
  // ./private/key.json, ../customer/project.json (backslash forms are caught above)
  /(?:^|[\s"'`(=:,[{<])\.{1,2}\/[^\s/]/,
  /%[A-Za-z_]+%/, // %USERPROFILE%
  /\$\{?HOME\b/,
];

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Whether error text appears to name a place on this computer.
 *
 * Telling a path from the words around it is not reliable: a folder can be
 * called "My Very Long Folder Name", and the last folder can be followed by a
 * sentence. So callers do not try to cut a path out of a message. When this
 * returns true, they show a fixed message instead (see `safeDiagnostic`).
 * It errs toward true; losing an error's detail is better than showing a user
 * name or a folder.
 *
 * @param {unknown} value
 * @param {{ home?: string, user?: string }} [identity] the running user's home folder and name
 */
export function hasLocalPath(value, identity = {}) {
  const text = String(value ?? "");
  if (PATH_MARKERS.some((marker) => marker.test(text))) return true;
  const home = typeof identity.home === "string" ? identity.home.replace(/[\\/]+$/, "") : "";
  if (home.length > 3) {
    const pattern = home.split(/[\\/]+/).map(escapeRegex).join("[\\\\/]+");
    if (new RegExp(pattern, "i").test(text)) return true;
  }
  const user = typeof identity.user === "string" ? identity.user.trim() : "";
  if (user.length >= 3 && new RegExp(String.raw`(?<=[\\/])${escapeRegex(user)}(?=[\\/"'\s]|$)`, "i").test(text)) return true;
  return false;
}

/**
 * Error text from Cursor, the operating system or the launcher, made safe for the
 * renderer: one bounded line with secrets redacted, or `fallback` when it appears
 * to name a local file or folder. A fixed message cannot leak a path.
 *
 * @param {unknown} value
 * @param {string} fallback a safe, fixed message
 * @param {{ home?: string, user?: string }} [identity]
 */
export function safeDiagnostic(value, fallback, identity = {}) {
  const text = String(value ?? "");
  if (hasLocalPath(text, identity)) return fallback;
  return sanitizeUserText(text) || fallback;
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
