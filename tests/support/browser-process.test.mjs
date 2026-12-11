import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";
import test from "node:test";
import { closeBrowser, endBrowser, startBrowserProcess } from "./browser-process.mjs";

/*
 * Starting and ending the browser process, with Node scripts standing in for a browser: one that
 * names a debugger address as Chromium does, one that exits first, one that never names one.
 * No real browser is needed.
 */

/** The address a stand-in names, in the form Chromium writes it to stderr. */
const FAKE_DEBUGGER_URL = "ws://127.0.0.1:9/devtools/browser/stand-in";
/** What the stand-ins write before anything else; a failure must show it. */
const FIRST_OUTPUT = "stand-in browser starting";
const EARLY_EXIT_CODE = 3;
/** A start bound far longer than a stand-in that fails at once needs, to tell "at once" from "after the bound". */
const LONG_START_MS = 30_000;
/** A failure "at once" comes well inside the long bound, even with a slow first Node start on CI. */
const AT_ONCE_MS = 10_000;
const SHORT_START_MS = 300;
const SHORT_EXIT_MS = 50;
const SHORT_CLOSE_MS = 300;
/** How much earlier than its delay a timer can appear to fire, measured with `performance.now()`. */
const TIMER_SLACK_MS = 5;
const MISSING_BROWSER = path.join(import.meta.dirname, "no-such-browser");
/** The code `process.kill(pid, 0)` throws once a process no longer exists. */
const NO_SUCH_PROCESS = "ESRCH";

/** Writes its pid and first output, then keeps running and ignores SIGTERM, as a busy browser might. */
const KEEPS_RUNNING = `process.on("SIGTERM", () => {});
process.stderr.write("pid " + process.pid + "\\n${FIRST_OUTPUT}\\n");
setInterval(() => {}, 1000);`;
const NAMES_ITS_DEBUGGER = `${KEEPS_RUNNING}
process.stderr.write("\\nDevTools listening on ${FAKE_DEBUGGER_URL}\\n");`;
const EXITS_EARLY = `process.stderr.write("${FIRST_OUTPUT}\\n"); process.exit(${EARLY_EXIT_CODE});`;

/**
 * The pid a stand-in wrote in its output, as an error message repeats it.
 * @param {string} message
 */
function pidIn(message) {
  const match = /pid (\d+)/.exec(message);
  assert.ok(match, `the output names the stand-in's pid: ${message}`);
  return Number(match[1]);
}

/**
 * Checks that no process has this pid any more.
 * @param {number} pid
 */
function assertGone(pid) {
  assert.throws(() => process.kill(pid, 0), { code: NO_SUCH_PROCESS }, `process ${pid} has exited`);
}

/**
 * Runs `start` and returns what it rejected with, and how long that took.
 * @param {() => Promise<unknown>} start
 * @returns {Promise<{ error: Error, elapsedMs: number }>}
 */
async function failureOf(start) {
  const began = performance.now();
  const error = await start().then(() => assert.fail("the start should have failed"), (/** @type {Error} */ reason) => reason);
  return { error, elapsedMs: performance.now() - began };
}

test("the debugger address is the one the browser names in its own output", async () => {
  const { proc, webSocketDebuggerUrl, output } = await startBrowserProcess(process.execPath, ["-e", NAMES_ITS_DEBUGGER], LONG_START_MS);
  try {
    assert.equal(webSocketDebuggerUrl, FAKE_DEBUGGER_URL);
    assert.match(output(), new RegExp(FIRST_OUTPUT));
  } finally {
    await endBrowser(proc);
  }
});

test("ending a browser resolves only once its process has exited", async () => {
  const { proc } = await startBrowserProcess(process.execPath, ["-e", NAMES_ITS_DEBUGGER], LONG_START_MS);
  await endBrowser(proc);
  assert.ok(proc.exitCode !== null || proc.signalCode !== null, "the exit was seen before endBrowser resolved");
  assertGone(/** @type {number} */ (proc.pid));
});

test("a browser that closes when asked is not waited on for the bound", async () => {
  const { proc } = await startBrowserProcess(process.execPath, ["-e", NAMES_ITS_DEBUGGER], LONG_START_MS);
  let asked = 0;
  const began = performance.now();
  await closeBrowser(proc, () => {
    asked += 1;
    proc.kill("SIGKILL");
  }, LONG_START_MS);
  assert.equal(asked, 1);
  assert.ok(performance.now() - began < AT_ONCE_MS, "it resolved on the exit, not after the bound");
  assertGone(/** @type {number} */ (proc.pid));
});

test("a browser that does not close when asked is ended by force after the bound", async () => {
  const { proc } = await startBrowserProcess(process.execPath, ["-e", NAMES_ITS_DEBUGGER], LONG_START_MS);
  const began = performance.now();
  let asked = 0;
  await closeBrowser(proc, () => { asked += 1; }, SHORT_CLOSE_MS);
  assert.equal(asked, 1);
  assert.ok(performance.now() - began >= SHORT_CLOSE_MS - TIMER_SLACK_MS, "it waited for the browser to close itself first");
  assertGone(/** @type {number} */ (proc.pid));
});

test("a browser that exits before naming its debugger fails at once, with its exit code and output", async () => {
  const { error, elapsedMs } = await failureOf(() => startBrowserProcess(process.execPath, ["-e", EXITS_EARLY], LONG_START_MS));
  assert.match(error.message, /exited before its debugger started/);
  assert.match(error.message, new RegExp(`exit code ${EARLY_EXIT_CODE}`));
  assert.match(error.message, new RegExp(FIRST_OUTPUT));
  assert.ok(elapsedMs < AT_ONCE_MS, `failed after ${Math.round(elapsedMs)} ms, not at once`);
});

test("a browser that never names its debugger fails after the bound, with its output, and is ended", async () => {
  const { error } = await failureOf(() => startBrowserProcess(process.execPath, ["-e", KEEPS_RUNNING], SHORT_START_MS));
  assert.match(error.message, new RegExp(`did not name its debugger address within ${SHORT_START_MS} ms`));
  assert.match(error.message, new RegExp(FIRST_OUTPUT));
  assertGone(pidIn(error.message));
});

test("a browser that cannot be started fails at once, with the reason", async () => {
  const { error, elapsedMs } = await failureOf(() => startBrowserProcess(MISSING_BROWSER, [], LONG_START_MS));
  assert.match(error.message, /could not be started \(ENOENT\)/);
  assert.ok(elapsedMs < AT_ONCE_MS, `failed after ${Math.round(elapsedMs)} ms, not at once`);
});

test("a browser that does not exit after being ended is reported, not waited on forever", async () => {
  // A process that ignores being ended cannot be made portably; this one never reports an exit.
  const stuck = Object.assign(new EventEmitter(), { pid: undefined, exitCode: null, signalCode: null, stderr: null, kill: () => true });
  await assert.rejects(
    endBrowser(/** @type {import("node:child_process").ChildProcess} */ (/** @type {unknown} */ (stuck)), SHORT_EXIT_MS),
    { message: new RegExp(`did not exit within ${SHORT_EXIT_MS} ms`) },
  );
});
