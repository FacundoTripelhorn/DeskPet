/**
 * Whether a process is still there, for the tests that check a browser and its children ended.
 */
import { readFileSync } from "node:fs";

/** The code `process.kill(pid, 0)` throws once no process has the pid. */
export const NO_SUCH_PROCESS = "ESRCH";
/** The state Linux gives, in `/proc/<pid>/stat`, a process that exited and is not yet collected. */
const ZOMBIE_STATE = "Z";

/**
 * Whether any process, even one that exited and is not yet collected, still has this pid.
 * @param {number} pid
 */
export function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === NO_SUCH_PROCESS) return false;
    throw error;
  }
}

/**
 * Whether a process with this pid is still running. On Linux an exited child of an exited browser
 * stays a zombie until init collects it: it runs nothing and holds no file, so it is not running.
 * @param {number} pid
 */
export function isRunning(pid) {
  if (!processExists(pid)) return false;
  if (process.platform !== "linux") return true;
  try {
    return readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)?.[0] !== ZOMBIE_STATE;
  } catch {
    // It was collected between the two checks.
    return false;
  }
}
