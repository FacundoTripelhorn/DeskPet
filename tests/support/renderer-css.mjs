import { readFileSync } from "node:fs";
import path from "node:path";

/** The renderer's stylesheet entry point: tokens first, then one file per feature. */
export const STYLES_ENTRY = path.resolve(import.meta.dirname, "../../src/renderer/styles.css");

/** A feature stylesheet import in the entry point: `@import "./styles/<name>.css";`. */
export const FEATURE_IMPORT = /^@import\s+"(\.\/styles\/[\w-]+\.css)";$/;

/** The one import that stays as written: the shared design tokens. */
export const TOKENS_IMPORT = '@import "./tokens.css";';

/**
 * The relative paths of the feature stylesheets, in the order the entry point imports them.
 * @param {string} [entry]
 * @returns {string[]}
 */
export function featureImports(entry = readFileSync(STYLES_ENTRY, "utf8")) {
  return entry
    .split(/\r?\n/)
    .map((line) => FEATURE_IMPORT.exec(line.trim())?.[1])
    .filter((file) => file !== undefined);
}

/**
 * The renderer's styles as the browser applies them, minus tokens.css: the entry point with
 * every feature import replaced by that file's text, so a test can read or slice one stylesheet.
 * @returns {string}
 */
export function readRendererStyles() {
  const entry = readFileSync(STYLES_ENTRY, "utf8");
  const dir = path.dirname(STYLES_ENTRY);
  return entry
    .split(/\r?\n/)
    .map((line) => {
      const file = FEATURE_IMPORT.exec(line.trim())?.[1];
      return file === undefined ? line : readFileSync(path.join(dir, file), "utf8");
    })
    .join("\n");
}
