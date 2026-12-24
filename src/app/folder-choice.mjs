/**
 * Whether the native folder picker is open, so Dinosaurio can search his box while the person
 * chooses (docs/interface.md 7.2, folder change). The real event is the picker itself: the flag
 * is set only while a choice is pending and always cleared, picked, cancelled or failed.
 */

/** Controllers whose folder picker is open now. @type {WeakMap<object, number>} */
const open = new WeakMap();

/** @param {object} controller */
export function choosingFolder(controller) {
  return (open.get(controller) ?? 0) > 0;
}

/**
 * Run the picker with the flag set, publishing the change both ways.
 * @template T
 * @param {{ publish(): void }} controller
 * @param {() => Promise<T>} choose
 * @returns {Promise<T>}
 */
export async function withFolderChoice(controller, choose) {
  open.set(controller, (open.get(controller) ?? 0) + 1);
  controller.publish();
  try {
    return await choose();
  } finally {
    open.set(controller, (open.get(controller) ?? 1) - 1);
    controller.publish();
  }
}
