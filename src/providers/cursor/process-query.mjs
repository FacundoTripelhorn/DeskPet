import { spawn } from "node:child_process";

/**
 * What the platform process queries share: the error that means "cannot be decided", PID
 * validation, and one bounded run of a fixed system command whose output is parsed in full.
 */

export const QUERY_TIMEOUT_MS = 8_000;
/** The most output one query may produce before it is abandoned. */
export const MAX_QUERY_OUTPUT = 1_000_000;

export class IdentityUnavailable extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.identityUnavailable = true;
  }
}

/** @param {unknown} pid @returns {pid is number} */
export function validPid(pid) {
  return typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0;
}

/**
 * @typedef {object} QueryRun
 * @property {string} command absolute path of a system tool; never a shell
 * @property {string[]} args fixed argv built from integers and constants only
 * @property {NodeJS.ProcessEnv} [env]
 * @property {(output: string, code: number | null) => any} parse called once with the full stdout
 * @property {typeof spawn} [spawnImpl]
 * @property {number} [timeoutMs]
 */

/**
 * Run one query command and resolve to what `parse` returns. Rejects with `IdentityUnavailable`
 * when the command cannot start, times out, writes too much, or `parse` throws.
 * @param {QueryRun} run
 * @returns {Promise<any>}
 */
export function runQuery({ command, args, env, parse, spawnImpl = spawn, timeoutMs = QUERY_TIMEOUT_MS }) {
  return new Promise((resolveQuery, rejectQuery) => {
    /** @type {import("node:child_process").ChildProcess} */
    let child;
    try {
      child = spawnImpl(command, args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "ignore"], env });
    } catch {
      rejectQuery(new IdentityUnavailable("Process query could not start."));
      return;
    }
    let output = "";
    let done = false;
    /** @param {Error | null} error @param {any} [value] */
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (error) rejectQuery(error);
      else resolveQuery(value);
    };
    const stop = () => {
      try {
        child.kill();
      } catch (error) {
        // Our own query process; it may have exited already. Nothing else to end.
        if (/** @type {NodeJS.ErrnoException} */ (error)?.code !== "ESRCH") finish(new IdentityUnavailable("Process query could not be stopped."));
      }
    };
    const timer = setTimeout(() => {
      stop();
      finish(new IdentityUnavailable("Process query timed out."));
    }, timeoutMs);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (text) => {
      output += text;
      if (output.length > MAX_QUERY_OUTPUT) {
        stop();
        finish(new IdentityUnavailable("Process query output was too large."));
      }
    });
    child.on("error", () => finish(new IdentityUnavailable("Process query could not start.")));
    child.on("close", (code) => {
      try {
        finish(null, parse(output, code));
      } catch (error) {
        finish(error instanceof IdentityUnavailable ? error : new IdentityUnavailable("Process query output was malformed."));
      }
    });
  });
}
