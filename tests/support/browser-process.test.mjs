import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";
import test from "node:test";
import { closeBrowser, endBrowser, FORCE_SIGNAL, startBrowserProcess } from "./browser-process.mjs";
import { isRunning, NO_SUCH_PROCESS, processExists } from "./process-state.mjs";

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

/** Writes its pid and first output, then keeps running and ignores SIGTERM, as a busy browser might. */
const KEEPS_RUNNING = `process.on("SIGTERM", () => {});
process.stderr.write("pid " + process.pid + "\\n${FIRST_OUTPUT}\\n");
setInterval(() => {}, 1000);`;
const NAMES_ITS_DEBUGGER = `${KEEPS_RUNNING}
process.stderr.write("\\nDevTools listening on ${FAKE_DEBUGGER_URL}\\n");`;
const EXITS_EARLY = `process.stderr.write("${FIRST_OUTPUT}\\n"); process.exit(${EARLY_EXIT_CODE});`;
/** Starts a long-lived child in its own process group and names it, as a browser starts its helpers. */
const STARTS_A_CHILD = `const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
process.stderr.write("child " + child.pid + "\\n${FIRST_OUTPUT}\\n");`;
/** Exits before naming its debugger, and leaves its child running. */
const EXITS_EARLY_LEAVING_A_CHILD = `${STARTS_A_CHILD}
process.exit(${EARLY_EXIT_CODE});`;
/** Names its debugger and keeps running with its child. */
const NAMES_ITS_DEBUGGER_WITH_A_CHILD = `${STARTS_A_CHILD}
setInterval(() => {}, 1000);
process.stderr.write("DevTools listening on ${FAKE_DEBUGGER_URL}\\n");`;
/** How long a stand-in waits between the two pieces of its announcement, as a pipe can split a write. */
const SPLIT_GAP_MS = 100;
/** Where a split announcement is cut: inside its debugger address, after the port's colon. */
const SPLIT_AT = FAKE_DEBUGGER_URL.indexOf(":", "ws://".length) + 1;
/** Names its debugger in two writes, cut inside the address, and keeps running. */
const NAMES_ITS_DEBUGGER_IN_TWO_PIECES = `${KEEPS_RUNNING}
process.stderr.write("DevTools listening on ${FAKE_DEBUGGER_URL.slice(0, SPLIT_AT)}");
setTimeout(() => process.stderr.write("${FAKE_DEBUGGER_URL.slice(SPLIT_AT)}\\n"), ${SPLIT_GAP_MS});`;
/** Names its debugger on a line ended by CRLF, as Windows writes it, and keeps running. */
const NAMES_ITS_DEBUGGER_WITH_CRLF = `${KEEPS_RUNNING}
process.stderr.write("\\r\\nDevTools listening on ${FAKE_DEBUGGER_URL}\\r\\n");`;
/** Writes its announcement without ending the line, then exits. */
const EXITS_MID_ANNOUNCEMENT = `process.stderr.write("${FIRST_OUTPUT}\\nDevTools listening on ${FAKE_DEBUGGER_URL}", () => process.exit(${EARLY_EXIT_CODE}));`;
/** How long a child left in the browser's process group may take to be ended. */
const CHILD_END_MS = 5_000;
const CHILD_POLL_MS = 20;
/** Only POSIX ends a browser by its process group; on Windows only the browser itself is ended. */
const POSIX_GROUPS = { skip: process.platform === "win32" ? "Windows ends the browser, not a process group" : false };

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
 * The pid of the child a stand-in started, as its output names it.
 * @param {string} output
 */
function childPidIn(output) {
  const match = /child (\d+)/.exec(output);
  assert.ok(match, `the output names the stand-in's child: ${output}`);
  return Number(match[1]);
}

/**
 * Resolves `true` once the process is no longer running, or `false` after `ms`.
 * @param {number} pid
 * @param {number} ms
 */
async function endsWithin(pid, ms) {
  const deadline = performance.now() + ms;
  while (isRunning(pid)) {
    if (performance.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, CHILD_POLL_MS));
  }
  return true;
}

/**
 * Ends a child a stand-in left, if the code under test did not, so that no test leaks it.
 * @param {number | undefined} pid
 */
function endLeftChild(pid) {
  if (pid === undefined) return;
  try {
    process.kill(pid, FORCE_SIGNAL);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== NO_SUCH_PROCESS) throw error;
  }
}

/**
 * Checks that no process has this pid any more.
 * @param {number} pid
 */
function assertGone(pid) {
  assert.equal(processExists(pid), false, `process ${pid} has exited`);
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

for (const [how, standIn] of [["in two pieces", NAMES_ITS_DEBUGGER_IN_TWO_PIECES], ["on a CRLF line", NAMES_ITS_DEBUGGER_WITH_CRLF]]) {
  test(`the debugger address is read whole when the browser names it ${how}`, async () => {
    const { proc, webSocketDebuggerUrl } = await startBrowserProcess(process.execPath, ["-e", standIn], LONG_START_MS);
    try {
      assert.equal(webSocketDebuggerUrl, FAKE_DEBUGGER_URL);
    } finally {
      await endBrowser(proc);
    }
  });
}

test("a browser that exits before ending its announcement line fails, with its output", async () => {
  const { error } = await failureOf(() => startBrowserProcess(process.execPath, ["-e", EXITS_MID_ANNOUNCEMENT], LONG_START_MS));
  assert.match(error.message, /exited before its debugger started/);
  assert.match(error.message, new RegExp(FIRST_OUTPUT));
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
    proc.kill(FORCE_SIGNAL);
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

test("a browser that exits before naming its debugger has the children it started ended", POSIX_GROUPS, async () => {
  /** @type {number | undefined} */
  let child;
  try {
    const { error } = await failureOf(() => startBrowserProcess(process.execPath, ["-e", EXITS_EARLY_LEAVING_A_CHILD], LONG_START_MS));
    assert.match(error.message, /exited before its debugger started/);
    child = childPidIn(error.message);
    assert.equal(await endsWithin(child, CHILD_END_MS), true, `the browser's child (pid ${child}) was ended`);
  } finally {
    endLeftChild(child);
  }
});

test("a browser that exits by itself when asked to close has the children it left ended", POSIX_GROUPS, async () => {
  const { proc, output } = await startBrowserProcess(process.execPath, ["-e", NAMES_ITS_DEBUGGER_WITH_A_CHILD], LONG_START_MS);
  const child = childPidIn(output());
  try {
    // The browser alone exits, as one that closes but leaves a helper behind.
    await closeBrowser(proc, () => { proc.kill(FORCE_SIGNAL); }, LONG_START_MS);
    assert.equal(await endsWithin(child, CHILD_END_MS), true, `the browser's child (pid ${child}) was ended`);
  } finally {
    endLeftChild(child);
    proc.stderr?.destroy();
  }
});
