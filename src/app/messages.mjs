const PREVIEW_LIMIT = 90;

/**
 * Short desktop preview of a real assistant message.
 * The text is only a trimmed excerpt. It never adds a greeting or other dialogue.
 */
export function speechPreviewText(content) {
  const text = String(content ?? "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (text.length <= PREVIEW_LIMIT) return text;
  const cut = text.slice(0, PREVIEW_LIMIT - 1).trimEnd();
  return `${cut}…`;
}

/**
 * Compact activity line from a normalized event.
 * Tool and permission events are real session events. Silence stays unlabeled.
 */
export function activityLabel(event) {
  if (!event) return null;
  if (event.type === "permission_requested") return "Waiting for permission";
  if (event.type !== "tool_started" && event.type !== "tool_updated") return null;
  const kind = String(event.kind || "").toLowerCase();
  if (kind === "read" || kind === "search") return "Reading files";
  return "Running tool";
}
