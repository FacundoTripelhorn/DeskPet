const PREVIEW_LIMIT = 90;

/**
 * Short desktop preview of a real assistant message.
 * The text is only a trimmed excerpt. It never adds a greeting or other dialogue.
 */
/**
 * A desktop bubble is a short plain-text preview, never a Markdown renderer.
 * @param {unknown} content
 */
function readablePreview(content) {
  const lines = String(content ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();
    if (!line || /^`{3,}/.test(line)) continue;
    if (/^\|?\s*:?-{3,}:?(?:\s*\|\s*:?-{3,}:?)+\s*\|?$/.test(line)) continue;
    // Skip table column names when followed by the Markdown separator row.
    if (line.includes("|") && /^\|?\s*:?-{3,}/.test((lines[i + 1] ?? "").trim())) continue;
    if (/^\|/.test(line) || /\s\|\s/.test(line)) {
      const cells = line.replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((cell) => cell.trim());
      if (cells.length >= 2) line = cells.filter(Boolean).join(" · ");
    }
    line = line.replace(/^#{1,6}\s+/, "").replace(/^>\s+/, "").replace(/^(?:[-*+] |\d+\. )/, "");
    line = line.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
    line = line.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
    line = line.replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_match, a, b) => a ?? b);
    line = line.replace(/\*([^*]+)\*|_([^_]+)_/g, (_match, a, b) => a ?? b);
    line = line.replace(/`([^`]+)`/g, "$1");
    if (line) out.push(line);
    if (out.join(" ").length > PREVIEW_LIMIT + 40) break;
  }
  return out.join(" ").replace(/\s+/g, " ").trim();
}

/** @param {unknown} content */
export function speechPreviewText(content) {
  const text = readablePreview(content);
  if (!text) return "";
  if (text.length <= PREVIEW_LIMIT) return text;
  const cut = text.slice(0, PREVIEW_LIMIT - 1).trimEnd();
  return `${cut}…`;
}

/** The activity line while a request waits for the person. */
export const WAITING_FOR_PERMISSION = "Waiting for permission";

/**
 * Compact activity line from a normalized event.
 * Tool and permission events are real session events. Silence stays unlabeled.
 * @param {Record<string, any> | null | undefined} event
 */
export function activityLabel(event) {
  if (!event) return null;
  if (event.type === "permission_requested") return WAITING_FOR_PERMISSION;
  if (event.type !== "tool_started" && event.type !== "tool_updated") return null;
  const kind = String(event.kind || "").toLowerCase();
  if (kind === "read" || kind === "search") return "Reading files";
  return "Running tool";
}
