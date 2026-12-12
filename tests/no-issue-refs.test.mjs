import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

/*
 * Code, tests and docs say what is true and why, never which issue or PR changed them: the
 * commit history already links each change to its issue (AGENTS.md, "Code").
 */

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Folders scanned recursively, and single files, relative to the repository root. */
const SCANNED_DIRS = ["src", "scripts", "tests", ".github/workflows"];
const SCANNED_FILES = ["README.md", "docs/interface.md", "docs/VISUAL_TESTING.md", "docs/DINOSAURIO.md"];

/** Folders inside those that hold no text we write: dependencies and screenshot baselines. */
const SKIPPED_DIRS = new Set(["node_modules", "__screenshots__", "test-results", "playwright-report"]);

/** Only text files are read; images and other binaries are skipped. */
const TEXT_EXTENSIONS = new Set([".mjs", ".cjs", ".js", ".ts", ".tsx", ".css", ".html", ".md", ".yml", ".yaml", ".json"]);

/** "Issue", "PR" or "pull request" (any case, singular or plural), then an optional "#" and a number. */
const NAMED_REF = /\b(?:issues?|PRs?|pull requests?)\s+#?\d+\b/gi;

/** A bare "#12" (up to five digits, so six- and eight-digit hex colours never match). */
const BARE_REF = /#\d{1,5}(?![\w-])/g;

/** A "#" glued to one of these is a colour, an anchor or an identifier, not a reference. */
const GLUED_BEFORE = /[\w"'`&/#=-]$/;

/** A "#" after a colon (spaces allowed) is a CSS or JSON colour value. */
const COLON_BEFORE = /:\s*$/;

/**
 * Every issue or PR reference in one text, as "line: match".
 * @param {string} text
 * @returns {string[]}
 */
export function findIssueRefs(text) {
  const found = [];
  text.split("\n").forEach((line, index) => {
    for (const match of line.matchAll(NAMED_REF)) found.push(`${index + 1}: ${match[0]}`);
    for (const match of line.matchAll(BARE_REF)) {
      const before = line.slice(0, match.index);
      if (!GLUED_BEFORE.test(before) && !COLON_BEFORE.test(before)) found.push(`${index + 1}: ${match[0]}`);
    }
  });
  return found;
}

/**
 * @param {string} dir absolute path
 * @returns {string[]} absolute paths of the text files under it
 */
function textFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return SKIPPED_DIRS.has(name) ? [] : textFiles(path);
    return TEXT_EXTENSIONS.has(extname(name)) ? [path] : [];
  });
}

// The samples are built from pieces so this file does not contain the references it forbids.
const HASH = "#";

test("the matcher finds named and bare references", () => {
  assert.notDeepEqual(findIssueRefs(`see Issue ${HASH}52`), []);
  assert.notDeepEqual(findIssueRefs(`Issues ${HASH}19 and ${HASH}26`), []);
  assert.notDeepEqual(findIssueRefs(`(Codex review on ${HASH}45)`), []);
  assert.notDeepEqual(findIssueRefs(`PR ${3} added it`), []);
  assert.notDeepEqual(findIssueRefs(`pull request ${HASH}7`), []);
  assert.notDeepEqual(findIssueRefs(`(${HASH}18)`), []);
});

test("the matcher ignores colours, anchors and identifiers", () => {
  assert.deepEqual(findIssueRefs(`--dp-bg: ${HASH}111723;`), []);
  assert.deepEqual(findIssueRefs(`color: ${HASH}000;`), []);
  assert.deepEqual(findIssueRefs(`backgroundColor: "${HASH}00000000"`), []);
  assert.deepEqual(findIssueRefs(`[link](docs/interface.md${HASH}6)`), []);
  assert.deepEqual(findIssueRefs("a private field: this.#count"), []);
  assert.deepEqual(findIssueRefs("Approved design E, stage 4, phase 2"), []);
});

test("code, tests and docs reference no issue or PR", () => {
  const files = [...SCANNED_DIRS.flatMap((dir) => textFiles(join(ROOT, dir))), ...SCANNED_FILES.map((file) => join(ROOT, file))];
  assert.ok(files.length > 100, "the scan found the repository's files");
  const offenders = files.flatMap((file) => findIssueRefs(readFileSync(file, "utf8")).map((ref) => `${relative(ROOT, file)}:${ref}`));
  assert.deepEqual(offenders, [], "write the reason itself, not the issue or PR number");
});
