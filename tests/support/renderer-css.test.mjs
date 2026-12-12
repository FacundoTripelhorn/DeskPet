import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { featureImports, readRendererStyles, STYLES_ENTRY, TOKENS_IMPORT } from "./renderer-css.mjs";

const FEATURE_DIR = path.join(path.dirname(STYLES_ENTRY), "styles");
const CSS_EXTENSION = ".css";

test("the entry point holds only imports, tokens first", () => {
  // Split on CRLF too: Git may check the file out with Windows line endings.
  const lines = readFileSync(STYLES_ENTRY, "utf8").split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  assert.equal(lines[0], TOKENS_IMPORT);
  assert.deepEqual(lines.slice(1), featureImports().map((file) => `@import "${file}";`));
});

test("every feature stylesheet is imported exactly once", () => {
  const onDisk = readdirSync(FEATURE_DIR).filter((name) => name.endsWith(CSS_EXTENSION)).map((name) => `./styles/${name}`);
  const imported = featureImports();
  assert.equal(new Set(imported).size, imported.length, "a feature stylesheet is imported twice");
  assert.deepEqual([...imported].sort(), onDisk.sort());
});

test("feature stylesheets import nothing themselves", () => {
  for (const file of featureImports()) {
    const css = readFileSync(path.join(path.dirname(STYLES_ENTRY), file), "utf8");
    assert.doesNotMatch(css, /@import/, file);
  }
});

test("the inlined styles keep the tokens import and every feature's rules", () => {
  const css = readRendererStyles();
  assert.ok(css.startsWith(TOKENS_IMPORT));
  assert.doesNotMatch(css, /@import\s+"\.\/styles\//);
  assert.match(css, /\.panel-card\s*\{/);
  assert.match(css, /\.qb-entry/);
});
