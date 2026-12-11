/** TEMPORARY diagnostics for the browser-test reliability work; removed before review. */
import { readdirSync, rmSync } from "node:fs";
import path from "node:path";

const GAP_MS = 300;
/** @param {string} text */
export function diag(text) { process.stderr.write(`[diag130] ${text}\n`); console.log(`[diag130] ${text}`); }

/**
 * Logs when the browser's output stalls, and when it names its debugger.
 * @param {import("node:child_process").ChildProcess} proc
 */
export function traceStart(proc) {
  const t0 = performance.now();
  let last = t0;
  let lastLine = "(no output yet)";
  let buffer = "";
  let done = false;
  const ticker = setInterval(() => diag(`pid ${proc.pid} still starting at +${Math.round(performance.now() - t0)} ms; last line: ${lastLine.slice(0, 300)}`), 2000);
  ticker.unref();
  const stop = () => { done = true; clearInterval(ticker); };
  proc.once("error", stop);
  proc.once("exit", (code, signal) => { if (!done) diag(`pid ${proc.pid} exited before DevTools at +${Math.round(performance.now() - t0)} ms (${code}, ${signal})`); stop(); });
  proc.stderr?.on("data", (/** @type {string} */ chunk) => {
    if (done) return;
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      const now = performance.now();
      if (now - last > GAP_MS) diag(`pid ${proc.pid} gap ${Math.round(now - last)} ms ending at +${Math.round(now - t0)} ms | before: ${lastLine.slice(0, 300)} | after: ${line.slice(0, 300)}`);
      last = now;
      lastLine = line;
      if (/DevTools listening/.test(line)) {
        diag(`pid ${proc.pid} DevTools after ${Math.round(now - t0)} ms (${process.platform})`);
        stop();
        return;
      }
    }
  });
}

/**
 * Logs which of the browser's processes are still alive.
 * @param {string} label
 * @param {{ type: string, id: number }[]} processes
 */
export function logAlive(label, processes) {
  const alive = processes.filter(({ id }) => { try { process.kill(id, 0); return true; } catch { return false; } });
  diag(`${label}: ${alive.length}/${processes.length} browser processes alive: ${alive.map(({ type, id }) => `${type}:${id}`).join(", ")}`);
}

/**
 * One removal try without retries, logging what is left if it fails; then the real removal.
 * @param {string} label
 * @param {string} dir
 */
export function tryRemoveOnce(label, dir) {
  const began = performance.now();
  try {
    rmSync(dir, { recursive: true, force: true });
    diag(`${label}: removed at the first try`);
    return;
  } catch (error) {
    const left = [];
    try {
      for (const entry of readdirSync(dir, { recursive: true })) left.push(String(entry));
    } catch (listError) { left.push(`(cannot list: ${/** @type {NodeJS.ErrnoException} */ (listError).code})`); }
    diag(`${label}: first try failed (${/** @type {NodeJS.ErrnoException} */ (error).code}); left: ${left.slice(0, 15).join(", ")}`);
  }
  for (let attempt = 1; attempt <= 40; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true });
      diag(`${label}: removed after ${Math.round(performance.now() - began)} ms (${attempt} retries of 100 ms)`);
      return;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  diag(`${label}: still not removed after ${Math.round(performance.now() - began)} ms in ${path.basename(dir)}`);
}
