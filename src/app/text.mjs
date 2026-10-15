import { redact } from "../providers/cursor/connection.mjs";

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const EMAIL_TAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]*$/;
const COMPLETE_EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export function redactTranscript(value) {
  const text = String(value ?? "").replaceAll("\u0000", "");
  return redact(text).replace(EMAIL, "[REDACTED]");
}

/**
 * Status, tool, and error text stays single-line and bounded.
 * A user instruction uses userInstructionText instead.
 */
export function sanitizeUserText(value) {
  return redactTranscript(value).replace(/\s+/g, " ").trim().slice(0, 500);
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
