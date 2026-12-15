import { createInterface } from "node:readline";
import { killQuietly } from "./acp-stop.mjs";

/**
 * The listeners `AcpConnection` puts on each agent process: errors and the exit become one loss
 * notice, stderr is drained, and stdout is read line by line.
 * @typedef {import("./acp-stop.mjs").AgentChild} AgentChild
 * @typedef {{
 *   exitSettled: boolean, exitPromise: Promise<{ code: number | null, signal: string | null }> | null,
 *   lines: import("node:readline").Interface | null, notifyLoss: (error: unknown) => void,
 *   detachIo: () => void, onLine: (line: string) => void,
 * }} ChildHost
 */

/** @param {ChildHost} host @param {AgentChild} child */
export function wireChild(host, child) {
  child.on("error", (/** @type {unknown} */ error) => {
    host.notifyLoss(error);
    // Spawn failures may not have a live process; killQuietly allows for that.
    if (!host.exitSettled) killQuietly(child);
  });
  // EPIPE after exit must not crash the host; the exit itself reports the loss.
  child.stdin?.on("error", () => {});
  child.stderr?.on("error", () => {});
  // Drain stderr so a chatty agent cannot fill the pipe and stall.
  child.stderr?.on("data", () => {});
  child.stdout?.on("error", (error) => host.notifyLoss(error));
  host.exitPromise = new Promise((resolveExit) => {
    child.once("exit", (/** @type {number | null} */ code, /** @type {string | null} */ signal) => {
      host.exitSettled = true;
      host.detachIo();
      resolveExit({ code, signal });
      host.notifyLoss(new Error(`agent acp exited code=${code ?? ""} signal=${signal ?? ""}`));
    });
  });
  if (!child.stdout) return;
  const lines = createInterface({ input: child.stdout });
  host.lines = lines;
  lines.on("line", (line) => host.onLine(line));
  // readline re-emits stdout errors on the interface; the stdout listener above already
  // reports the loss, and an unheard "error" here would crash DeskPet's main process.
  lines.on("error", () => {});
}
