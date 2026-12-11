import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { BROWSER_TEST_TIMEOUT_MS, CdpMethod, findBrowser, openBrowser, removeBrowserFolder, withBrowser } from "./chromium.mjs";
import { isRunning, processExists } from "./process-state.mjs";

/*
 * How the browser tests end their browser: close() asks it to close, which ends its own child
 * processes too, and returns only once the browser's process has exited; withBrowser removes the
 * profile folder after that, or says why it could not. On Windows, a browser ended by force left
 * a child (its storage service) running, which held the profile folder.
 */

/** The process type `SystemInfo.getProcessInfo` gives the browser's own process. */
const BROWSER_PROCESS_TYPE = "browser";
const TEMP_PREFIX = "deskpet-chromium-close-";
/** A start that fails "at once" does so well inside the debugger's start bound. */
const AT_ONCE_MS = 5_000;
const REMOVE_FAILURE_CODE = "ENOTEMPTY";

/** @typedef {{ pid: number, dir: string }} Seen what a test saw of its browser: its pid and its folder */

/**
 * The pid of the browser's own process, as the browser reports it.
 * @param {import("./chromium.mjs").Cdp} cdp
 */
async function browserPid(cdp) {
  const { processInfo } = await cdp.send(CdpMethod.SYSTEM_INFO_GET_PROCESS_INFO);
  const own = processInfo.find((info) => info.type === BROWSER_PROCESS_TYPE);
  assert.ok(own, "the browser reports its own process");
  return own.id;
}

/**
 * Checks that no process has this pid any more: it exited and was collected.
 * @param {number} pid
 */
function assertGone(pid) {
  assert.equal(processExists(pid), false, `the browser (pid ${pid}) has exited`);
}

const browser = findBrowser();
const needsBrowser = { timeout: BROWSER_TEST_TIMEOUT_MS, skip: browser ? false : "no Chromium browser on PATH" };

test("close resolves only once the browser and every process it started have exited", needsBrowser, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX));
  try {
    const session = await openBrowser(/** @type {string} */ (browser), dir);
    const pid = await browserPid(session.cdp);
    const { processInfo } = await session.cdp.send(CdpMethod.SYSTEM_INFO_GET_PROCESS_INFO);
    await session.close();
    assertGone(pid);
    assert.deepEqual(processInfo.filter(({ id }) => isRunning(id)).map(({ type, id }) => `${type} ${id}`), []);
  } finally {
    removeBrowserFolder(dir);
  }
});

test("withBrowser ends the browser, removes its folder and returns what the test returned", needsBrowser, async () => {
  /** @type {Seen[]} */
  const seen = [];
  const result = await withBrowser(/** @type {string} */ (browser), TEMP_PREFIX, async ({ cdp, dir }) => {
    const pid = await browserPid(cdp);
    seen.push({ pid, dir });
    return pid;
  });
  assert.equal(seen.length, 1);
  const [{ pid, dir }] = seen;
  assert.equal(result, pid);
  assertGone(pid);
  assert.equal(existsSync(dir), false);
});

test("when the test fails, withBrowser still ends the browser and removes its folder, and reports that failure", needsBrowser, async () => {
  const failure = new Error("the page check failed");
  /** @type {Seen[]} */
  const seen = [];
  await assert.rejects(withBrowser(/** @type {string} */ (browser), TEMP_PREFIX, async ({ cdp, dir }) => {
    seen.push({ pid: await browserPid(cdp), dir });
    throw failure;
  }), (error) => error === failure);
  assert.equal(seen.length, 1);
  const [{ pid, dir }] = seen;
  assertGone(pid);
  assert.equal(existsSync(dir), false);
});

test("a browser that exits before its debugger starts fails at once, with its exit code and output", async () => {
  // Node is not a browser: it exits at once on the first browser flag, and says so on stderr.
  const dir = mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX));
  const began = performance.now();
  try {
    await assert.rejects(openBrowser(process.execPath, dir), (/** @type {Error} */ error) => {
      assert.match(error.message, /exited before its debugger started \(exit code \d+/);
      assert.match(error.message, /--headless/);
      return true;
    });
    assert.ok(performance.now() - began < AT_ONCE_MS, "it did not wait out the start bound");
  } finally {
    removeBrowserFolder(dir);
  }
});

test("a temp folder that cannot be removed is reported with the folder and the reason", () => {
  const dir = path.join(os.tmpdir(), `${TEMP_PREFIX}held`);
  const held = Object.assign(new Error("directory not empty"), { code: REMOVE_FAILURE_CODE });
  assert.throws(() => removeBrowserFolder(dir, () => { throw held; }), (/** @type {Error} */ error) => {
    assert.ok(error.message.includes(dir), error.message);
    assert.ok(error.message.includes(REMOVE_FAILURE_CODE), error.message);
    assert.equal(error.cause, held);
    return true;
  });
});
