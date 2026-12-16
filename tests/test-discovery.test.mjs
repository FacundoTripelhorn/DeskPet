import assert from "node:assert/strict";
import { globSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

/*
 * `npm test` finds unit tests by glob. A test file that no glob reaches would never run, and
 * nothing would say so: this checks that every unit test file in the repository is reached.
 */

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Folders with no tests of ours: dependencies, build output and test reports. */
const SKIPPED_DIRS = new Set(["node_modules", "dist", "test-results", ".git"]);

/** The one name a unit test file has: `node --test` runs these. */
const UNIT_TEST = /\.test\.mjs$/;

/** The repository has far more unit test files than this; fewer means the walk missed folders. */
const MIN_EXPECTED_TESTS = 50;

/** This file's own path, which a glob must reach like any other test. */
const THIS_TEST = relative(ROOT, fileURLToPath(import.meta.url)).split(sep).join("/");

/** Any other `.test.` file would look like a test but never run under `node --test`. */
const LOOKS_LIKE_A_TEST = /\.test\.[^.]+$/;

/** The quoted globs in the `test` script, e.g. `"src/**\/*.test.mjs"`. */
const QUOTED_GLOB = /"([^"]*\*[^"]*)"/g;

/**
 * @param {string} dir absolute path
 * @returns {string[]} repository-relative paths of every file under it, with "/" separators
 */
function allFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return SKIPPED_DIRS.has(name) ? [] : allFiles(path);
    return [relative(ROOT, path).split(sep).join("/")];
  });
}

/** @returns {string[]} the globs `npm test` passes to `node --test` */
function testGlobs() {
  const script = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts.test;
  return [...script.matchAll(QUOTED_GLOB)].map((match) => match[1]);
}

test("the test script names its files by glob", () => {
  assert.ok(testGlobs().length > 0, "npm test lists globs, not files");
});

test("every unit test file in the repository is reached by npm test", () => {
  const reached = new Set(testGlobs().flatMap((pattern) => globSync(pattern, { cwd: ROOT }).map((path) => path.split(sep).join("/"))));
  const tests = allFiles(ROOT).filter((path) => UNIT_TEST.test(path));
  assert.ok(tests.length > MIN_EXPECTED_TESTS, "the walk found the repository's tests");
  assert.ok(reached.has(THIS_TEST), "this file runs");
  assert.deepEqual(tests.filter((path) => !reached.has(path)), [], "add a glob to the test script, or move the file");
});

test("no file is named like a test that node --test would not run", () => {
  const misnamed = allFiles(ROOT).filter((path) => LOOKS_LIKE_A_TEST.test(path) && !UNIT_TEST.test(path));
  assert.deepEqual(misnamed, [], "unit tests are *.test.mjs; Playwright specs are *.spec.ts");
});
