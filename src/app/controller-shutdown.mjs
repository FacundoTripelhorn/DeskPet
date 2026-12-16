/**
 * Quit: write every tracked conversation (interrupted when a turn was still running or queued),
 * stop every Cursor process DeskPet started, then wait briefly for the writes. Every wait is
 * bounded, so Quit never hangs on a stalled disk or process.
 */
import { Settle } from "../providers/cursor/adapter-permissions.mjs";
import { ConversationStatus } from "./conversation-status.mjs";

/** Why a pending Continue is dropped; only for the reader of the code. */
const SHUTDOWN = "shutdown";

/**
 * @typedef {import("./controller.mjs").DeskPetController} Controller
 * @typedef {import("./conversation-runtime.mjs").ConversationRuntime} ConversationRuntime
 */

/**
 * A conversation still active ends now, interrupted when a turn was still running.
 * @param {ConversationRuntime} runtime
 */
function endActive(runtime) {
  if (runtime.conversation.status !== ConversationStatus.ACTIVE) return;
  const interrupted = runtime.turnInFlight();
  if (interrupted) runtime.markInterrupted();
  runtime.conversation.status = interrupted ? ConversationStatus.INTERRUPTED : ConversationStatus.ENDED;
  runtime.touch();
}

/**
 * Write a log line; logging must never change what happens next.
 * @param {Controller} controller
 * @param {string} line
 */
function logQuietly(controller, line) {
  try {
    controller.log(line);
  } catch {
    // A broken log has nowhere to report to.
  }
}

/**
 * Let pending writes (History, the first-run preference saved when the first conversation
 * started, and any settings change still being saved) reach the disk, for at most `shutdownWaitMs`.
 * @param {Controller} controller
 */
async function flushWrites(controller) {
  const store = controller.store;
  const writes = [controller.firstRunWrite];
  // A failed settings write was already reported in the snapshot; Quit only waits for it.
  if (controller.prefs.store) writes.push(controller.prefs.store.writing.then(() => undefined, () => undefined));
  // A store that fails to close keeps its files; there is nothing more Quit can do about it.
  if (store) writes.push(Promise.resolve().then(() => store.close()).then(() => undefined, () => undefined));
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const late = new Promise((resolveLate) => {
    timer = setTimeout(resolveLate, controller.shutdownWaitMs);
    timer.unref?.();
  });
  await Promise.race([Promise.all(writes), late]);
  clearTimeout(timer);
}

/**
 * @param {Controller} controller
 */
export async function shutdown(controller) {
  if (controller.closed) return controller.snapshot();
  controller.closed = true;
  controller.abandonResume(SHUTDOWN);
  controller.quickBubbleOpen = false;
  controller.clearSpeechPreview();
  const runtimes = controller.trackedRuntimes();
  for (const runtime of runtimes) endActive(runtime);
  // A read still being confirmed decides the last copy, so wait for it (bounded, like the writes
  // below): one that lands is saved read, one that fails stays unread. Writing the last copy
  // first would let it overwrite a read that succeeded a moment later. History mark-read and
  // rename are bounded the same way so a stalled disk write cannot hang Quit.
  for (const runtime of runtimes) await runtime.settleReads(controller.shutdownWaitMs);
  await controller.settleHistoryWrites(controller.shutdownWaitMs);
  // A request still waiting is answered before the last copy is written, so it records why.
  for (const runtime of runtimes) {
    runtime.denyApprovals(Settle.CLOSED);
    // Anything still unconfirmed after that is not promised: it is saved as unread.
    runtime.saveActive(true, { settledOnly: true });
  }
  // Every process DeskPet started: this conversation's, a restore in flight, a status probe.
  // One whose exit could not be confirmed stays tracked; it is logged, never reported stopped.
  const { unresolved } = await controller.manager.disposeAll();
  if (unresolved > 0) logQuietly(controller, `Cursor shutdown: ${unresolved} process(es) did not confirm exit.`);
  for (const runtime of runtimes) {
    for (const session of runtime.sessions) session.active = false;
  }
  await flushWrites(controller);
  controller.publish();
  return controller.snapshot();
}
