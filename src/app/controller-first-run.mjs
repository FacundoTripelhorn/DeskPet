/**
 * The optional first-run help: read the stored preference, remember when it is no longer
 * needed, and the panel's own dismiss control. Nothing here starts Cursor.
 */
import { SHUTTING_DOWN } from "./controller-messages.mjs";
import { FIRST_RUN_VERSION } from "./first-run-store.mjs";

/** @typedef {import("./controller.mjs").DeskPetController} Controller */

/** Read the stored first-run preference. @param {Controller} controller */
export async function loadFirstRun(controller) {
  if (!controller.firstRunStore) return controller.snapshot();
  const { record } = await controller.firstRunStore.load();
  controller.helpDismissed = record ? record.helpDismissed : false;
  controller.publish();
  return controller.snapshot();
}

/**
 * Remember that the optional help is no longer needed. Safe to repeat; the returned
 * promise never rejects.
 * @param {Controller} controller
 * @returns {Promise<void>}
 */
export function markHelpSeen(controller) {
  if (controller.helpDismissed) return Promise.resolve();
  controller.helpDismissed = true;
  if (!controller.firstRunStore) return Promise.resolve();
  const record = { version: FIRST_RUN_VERSION, helpDismissed: true };
  controller.firstRunWrite = controller.firstRunStore.save(record).then(() => undefined, () => undefined);
  return controller.firstRunWrite;
}

/** The panel's own dismiss control. It changes only the help, never the conversation. @param {Controller} controller */
export async function dismissFirstRunHelp(controller) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  const saved = markHelpSeen(controller);
  controller.publish();
  await saved;
  return controller.snapshot();
}
