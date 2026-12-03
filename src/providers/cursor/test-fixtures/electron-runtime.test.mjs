import assert from "node:assert/strict";
import { test } from "node:test";
import { CI_ENV, electronBinary, electronForTest } from "./electron-runtime.mjs";

const BINARY = process.execPath;

/**
 * The part of a node:test context that electronForTest uses, recording each skip.
 * @returns {{ skipped: string[], skip: (reason: string) => void }}
 */
function fakeTest() {
  /** @type {string[]} */
  const skipped = [];
  return { skipped, skip: (reason) => { skipped.push(reason); } };
}

test("a missing Electron binary skips the test outside CI", () => {
  const t = fakeTest();
  assert.equal(electronForTest(t, { env: {}, find: () => null }), null);
  assert.equal(t.skipped.length, 1);
});

test("a missing Electron binary fails the test in CI instead of skipping it", () => {
  const t = fakeTest();
  assert.throws(() => electronForTest(t, { env: { [CI_ENV]: "true" }, find: () => null }), /npx --no install-electron/);
  assert.deepEqual(t.skipped, []);
});

test("an installed Electron binary is returned, in CI or not", () => {
  for (const env of [{}, { [CI_ENV]: "true" }]) {
    const t = fakeTest();
    assert.equal(electronForTest(t, { env, find: () => BINARY }), BINARY);
    assert.deepEqual(t.skipped, []);
  }
});

test("electronBinary is null when loading Electron throws or names no existing file", () => {
  assert.equal(electronBinary(() => { throw new Error("download failed"); }), null);
  assert.equal(electronBinary(() => "/no/such/electron"), null);
  assert.equal(electronBinary(() => BINARY), BINARY);
});
