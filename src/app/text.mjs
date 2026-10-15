import { redact } from "../providers/cursor/connection.mjs";

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

export function redactTranscript(value) {
  return redact(String(value ?? ""))
    .replace(EMAIL, "[REDACTED]")
    .replaceAll("\u0000", "");
}

export function sanitizeUserText(value) {
  return redactTranscript(value).replace(/\s+/g, " ").trim().slice(0, 500);
}
