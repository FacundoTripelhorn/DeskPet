/**
 * Characters that can hide or disguise what a command does (Issue #19): controls (a carriage
 * return can overwrite a line in a terminal), bidirectional overrides and isolates (U+202E can
 * show text in a different order than it runs), zero-width and other invisible format
 * characters, line and paragraph separators, and every space that is not a plain ASCII space.
 * A line feed is not in the list: it stays a real line break.
 *
 * Pure, with no Node imports, so the renderer and the main process share one rule.
 */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}]/u;

/** @param {string} char A single, non-empty code point. */
function codeLabel(char) {
  return `U+${/** @type {number} */ (char.codePointAt(0)).toString(16).toUpperCase().padStart(4, "0")}`;
}

/**
 * The text as segments: plain text, and every hidden character as its own visible `⟨U+XXXX⟩`
 * marker. Nothing is dropped or shortened.
 * @param {unknown} value
 * @returns {Array<{ text: string, hidden: boolean, code?: string }>}
 */
export function commandSegments(value) {
  const text = String(value ?? "");
  const segments = [];
  let plain = "";
  for (const char of text) {
    if (char !== "\n" && char !== " " && HIDDEN.test(char)) {
      if (plain) segments.push({ text: plain, hidden: false });
      plain = "";
      const code = codeLabel(char);
      segments.push({ text: `⟨${code}⟩`, hidden: true, code });
    } else {
      plain += char;
    }
  }
  if (plain) segments.push({ text: plain, hidden: false });
  return segments;
}

/**
 * The same text with every hidden character written as its marker.
 * @param {unknown} value
 */
export function visibleCharacters(value) {
  return commandSegments(value).map((segment) => segment.text).join("");
}
