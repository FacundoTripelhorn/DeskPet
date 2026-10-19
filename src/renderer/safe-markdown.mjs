/**
 * Deliberately small, inert Markdown parser for untrusted Cursor text.
 * Outputs data only: no HTML, remote images, URLs or embedded components.
 * Unsupported syntax remains visible as text; never use dangerouslySetInnerHTML.
 */
export function parseInline(value) {
  const text = String(value ?? "");
  const tokens = [];
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|_[^_\n]+_|\[[^\]\n]+\]\([^\n)]*\))/g;
  let pos = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index;
    if (index > pos) tokens.push({ type: "text", text: text.slice(pos, index) });
    const raw = match[0];
    if (raw[0] === "`") tokens.push({ type: "code", text: raw.slice(1, -1) });
    else if (raw.startsWith("**") || raw.startsWith("__")) tokens.push({ type: "strong", text: raw.slice(2, -2) });
    else if (raw[0] === "*" || raw[0] === "_") tokens.push({ type: "em", text: raw.slice(1, -1) });
    else {
      // Links are intentionally plain readable labels. Do not follow their URL.
      tokens.push({ type: "text", text: raw.slice(1, raw.indexOf("](")) });
    }
    pos = index + raw.length;
  }
  if (pos < text.length || !tokens.length) tokens.push({ type: "text", text: text.slice(pos) });
  return tokens;
}

/** Split pipe table rows, respecting escaped pipes and inline code. */
function tableCells(line) {
  const raw = line.trim();
  const cells = [];
  let current = "";
  let inCode = false;
  let separators = 0;
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];
    if (char === "\\" && raw[i + 1] === "|") { current += "|"; i++; }
    else if (char === "`") { inCode = !inCode; current += char; }
    else if (char === "|" && !inCode) { cells.push(current.trim()); current = ""; separators++; }
    else current += char;
  }
  cells.push(current.trim());
  if (raw.startsWith("|")) cells.shift();
  if (raw.endsWith("|")) cells.pop();
  return separators ? cells : null;
}

function tableStart(lines, index) {
  if (index + 1 >= lines.length) return null;
  const headers = tableCells(lines[index]);
  const marks = tableCells(lines[index + 1]);
  if (!headers || !marks || headers.length < 2 || headers.length > 12
    || marks.length !== headers.length || !marks.every((cell) => /^:?-{3,}:?$/.test(cell))) return null;
  return {
    headers: headers.map(parseInline),
    align: marks.map((cell) => cell.startsWith(":") && cell.endsWith(":") ? "center"
      : cell.endsWith(":") ? "right" : "left"),
  };
}
/** Stable blocks for completed and incremental streamed replies. */
export function parseMarkdown(source) {
  const lines = String(source ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  const special = (s) => /^\s*```|^#{1,3}\s|^\s*([-*+] |\d+\. )|^> /.test(s);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const open = line.match(/^\s*```([^\n`]*)$/);
    if (open) {
      const info = open[1].trim().split(/\s+/).filter(Boolean);
      const code = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i++]);
      if (i < lines.length) i++;
      blocks.push({ type: "code", language: (info[0] ?? "").slice(0, 40), filename: (info[1] ?? "").slice(0, 120), text: code.join("\n") });
      continue;
    }
    const table = tableStart(lines, i);
    if (table) {
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim()) {
        const cells = tableCells(lines[i]);
        if (!cells) break;
        rows.push(Array.from({ length: table.headers.length }, (_, col) => parseInline(cells[col] ?? "")));
        i++;
      }
      blocks.push({ type: "table", ...table, rows });
      continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length, inline: parseInline(heading[2]) });
      i++;
      continue;
    }
    if (/^> /.test(line)) {
      const quoted = [];
      while (i < lines.length && /^> /.test(lines[i])) quoted.push(lines[i++].slice(2));
      blocks.push({ type: "quote", inline: parseInline(quoted.join("\n")) });
      continue;
    }
    const list = line.match(/^\s*([-*+] |\d+\. )(.+)$/);
    if (list) {
      const ordered = /\d/.test(list[1][0]);
      const items = [];
      while (i < lines.length) {
        const match = lines[i].match(/^\s*([-*+] |\d+\. )(.+)$/);
        if (!match || /\d/.test(match[1][0]) !== ordered) break;
        items.push(parseInline(match[2]));
        i++;
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }
    const paragraph = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !special(lines[i]) && !tableStart(lines, i)) paragraph.push(lines[i++]);
    blocks.push({ type: "paragraph", inline: parseInline(paragraph.join("\n")) });
  }
  return blocks;
}
