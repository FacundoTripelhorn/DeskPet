/**
 * The browser process behind `openBrowser`: starting it, reading its debugger address from its
 * own output, and closing it. Every way a start can go wrong fails with a reason and the
 * browser's last output, and a browser is only reported closed once its process has exited.
 */
import { spawn } from "node:child_process";
import { NO_SUCH_PROCESS } from "./process-state.mjs";

/**
 * How long a browser may take to name its debugger address. The first start on a fresh Linux
 * runner reads the browser from a cold disk: measured at 20 s there, against 0.2 s for the next.
 */
export const DEBUGGER_START_MS = 45_000;
/** How long a browser asked to close may take to end its own processes and exit: up to 1.5 s measured on Windows. */
export const BROWSER_CLOSE_MS = 5_000;
/** How long a browser ended by force may take to exit. */
export const BROWSER_EXIT_MS = 5_000;
/** How long the output of a browser that exited may take to arrive, before its failure is reported. */
const OUTPUT_DRAIN_MS = 1_000;
/** How much of the browser's output is kept to explain a failure: its last characters. */
const OUTPUT_TAIL_CHARS = 8_192;
/**
 * The line a Chromium browser writes to stderr once its debugger listens, on every platform. Its
 * address is read only once the line has ended (LF, or CRLF on Windows): a pipe can deliver the
 * line in pieces, and an address read before its end would be cut short.
 */
const DEVTOOLS_LISTENING = /DevTools listening on (ws:\/\/\S+)\r?\n/;
/** The browser's stdin, stdout and stderr: only stderr is read, for its debugger address and failures. */
/** @type {import("node:child_process").StdioOptions} */
const STDERR_ONLY = ["ignore", "ignore", "pipe"];
/** The signal that ends a browser by force on POSIX: it cannot be ignored. */
export const FORCE_SIGNAL = "SIGKILL";
/** Shown in place of the browser's output when it wrote none. */
const NO_OUTPUT = "(none)";

/** The process events these helpers listen to, as Node names them. */
const ProcessEvent = Object.freeze({ EXIT: "exit", CLOSE: "close", ERROR: "error" });
/** The stream event that carries the browser's output, as Node names it. */
const DATA_EVENT = "data";

/**
 * @typedef {import("node:child_process").ChildProcess} ChildProcess
 * @typedef {{ proc: ChildProcess, webSocketDebuggerUrl: string, output: () => string }} StartedBrowser
 */

/**
 * The last `OUTPUT_TAIL_CHARS` characters the browser wrote to stderr, read for as long as it runs
 * so that a full pipe never blocks it.
 * @param {ChildProcess} proc
 * @param {() => void} onOutput called after each piece of output
 * @returns {() => string}
 */
function collectOutput(proc, onOutput) {
  let tail = "";
  proc.stderr?.setEncoding("utf8");
  proc.stderr?.on(DATA_EVENT, (/** @type {string} */ chunk) => {
    tail = (tail + chunk).slice(-OUTPUT_TAIL_CHARS);
    onOutput();
  });
  return () => tail;
}

/**
 * Whether the process has exited (`exit` was emitted).
 * @param {ChildProcess} proc
 */
function hasExited(proc) {
  return proc.exitCode !== null || proc.signalCode !== null;
}

/**
 * Resolves `true` once the process has exited, or `false` after `ms`.
 * @param {ChildProcess} proc
 * @param {number} ms
 * @returns {Promise<boolean>}
 */
function exitWithin(proc, ms) {
  if (hasExited(proc)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      proc.off(ProcessEvent.EXIT, onExit);
      resolve(false);
    }, ms);
    function onExit() {
      clearTimeout(timer);
      resolve(true);
    }
    proc.once(ProcessEvent.EXIT, onExit);
  });
}

/**
 * Ends the browser and everything it started: on POSIX its whole process group, which can outlive
 * the browser itself, so it is signalled even after the browser has exited. A group with no
 * process left is already ended; any other failure to signal it is thrown.
 * @param {ChildProcess} proc
 */
export function killBrowser(proc) {
  if (process.platform === "win32" || proc.pid === undefined) {
    proc.kill();
    return;
  }
  try {
    process.kill(-proc.pid, FORCE_SIGNAL);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== NO_SUCH_PROCESS) throw error;
  }
}

/**
 * Ends the browser and everything it started, whether or not the browser has already exited, and
 * resolves only once its process has exited, so its profile folder can be removed. Rejects with a
 * reason when it has not exited within `exitMs`.
 * @param {ChildProcess} proc
 * @param {number} [exitMs]
 * @returns {Promise<void>}
 */
export async function endBrowser(proc, exitMs = BROWSER_EXIT_MS) {
  // Node reports an exit only on a later turn, so the exit cannot be missed between these two.
  killBrowser(proc);
  if (!(await exitWithin(proc, exitMs))) throw new Error(`The browser (pid ${proc.pid}) did not exit within ${exitMs} ms of being ended`);
  // Its children may still hold the pipe: stop reading it, so it keeps no test process alive.
  proc.stderr?.destroy();
}

/**
 * Asks the browser to close (`askToClose`) and resolves once its process has exited. A browser
 * that closes itself ends its child processes first; one ended by force can leave a child that
 * still holds files in its profile on Windows. So force is the fallback, after `closeMs`. Either
 * way, anything it left in its process group is then ended.
 * @param {ChildProcess} proc
 * @param {() => void} askToClose
 * @param {number} [closeMs]
 * @returns {Promise<void>}
 */
export async function closeBrowser(proc, askToClose, closeMs = BROWSER_CLOSE_MS) {
  const exited = exitWithin(proc, closeMs);
  askToClose();
  if (!(await exited)) process.emitWarning(`The browser (pid ${proc.pid}) did not close within ${closeMs} ms of being asked, so it is ended by force`);
  await endBrowser(proc);
}

/**
 * Waits for the browser to name its debugger address. Settles with the address, or with the
 * reason it never will: it could not start, it exited, or `startMs` passed.
 * @param {ChildProcess} proc
 * @param {number} startMs
 * @returns {Promise<{ url: string, output: () => string } | { failure: string, cause?: Error, output: () => string }>}
 */
function debuggerAddress(proc, startMs) {
  return new Promise((resolve) => {
    /** @type {NodeJS.Timeout | undefined} */
    let drain;
    let settled = false;
    const output = collectOutput(proc, () => {
      const listening = settled ? null : DEVTOOLS_LISTENING.exec(output());
      if (listening) settle({ url: listening[1], output });
    });
    const timer = setTimeout(() => settle({ failure: `did not name its debugger address within ${startMs} ms`, output }), startMs);
    /** @param {{ url: string, output: () => string } | { failure: string, cause?: Error, output: () => string }} outcome */
    function settle(outcome) {
      settled = true;
      clearTimeout(timer);
      clearTimeout(drain);
      proc.off(ProcessEvent.EXIT, onExit);
      proc.off(ProcessEvent.CLOSE, onClosed);
      proc.off(ProcessEvent.ERROR, onError);
      resolve(outcome);
    }
    const exitedEarly = () => settle({ failure: `exited before its debugger started (exit code ${proc.exitCode}, signal ${proc.signalCode})`, output });
    function onExit() {
      // Its last output may still be in the pipe: wait for the pipe to close, for a bounded time.
      drain = setTimeout(exitedEarly, OUTPUT_DRAIN_MS);
    }
    function onClosed() {
      if (hasExited(proc)) exitedEarly();
    }
    /** @param {Error & { code?: string }} error */
    function onError(error) {
      settle({ failure: `could not be started (${error.code ?? error.message})`, cause: error, output });
    }
    proc.once(ProcessEvent.EXIT, onExit);
    proc.once(ProcessEvent.CLOSE, onClosed);
    proc.once(ProcessEvent.ERROR, onError);
  });
}

/**
 * Starts the browser and waits until its own output names its debugger address. A browser that
 * cannot start or exits first fails at once; one that never names an address fails after
 * `startMs`. Either way it is ended, and the error says why and ends with its last output.
 * @param {string} command
 * @param {string[]} args
 * @param {number} [startMs]
 * @returns {Promise<StartedBrowser>}
 */
export async function startBrowserProcess(command, args, startMs = DEBUGGER_START_MS) {
  const proc = spawn(command, args, { stdio: STDERR_ONLY, detached: true });
  const started = await debuggerAddress(proc, startMs);
  if ("url" in started) return { proc, webSocketDebuggerUrl: started.url, output: started.output };
  const reason = new Error(`The browser ${started.failure}. Its last output: ${started.output().trim() || NO_OUTPUT}`, { cause: started.cause });
  if (proc.pid === undefined) {
    proc.stderr?.destroy();
    throw reason;
  }
  // A failed start still ends the browser before the error is reported, and says so if it cannot.
  try {
    await endBrowser(proc);
  } catch (endError) {
    throw new AggregateError([reason, endError], `${reason.message}\n${/** @type {Error} */ (endError).message}`);
  }
  throw reason;
}
