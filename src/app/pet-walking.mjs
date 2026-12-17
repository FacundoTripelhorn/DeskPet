/**
 * Whether Dinosaurio is out for a walk, and which way he faces (docs/interface.md 7.2, walking).
 * The main process's walker (src/desktop/pet-walk.mjs) sets it while it moves his window, and
 * the snapshot carries it so the pet page plays his walk, mirrored when he goes left.
 */

import { Facing } from "../pet/catalog.mjs";

export { Facing };

/** @typedef {import("../pet/catalog.mjs").FacingValue} FacingValue */

/** Controllers whose pet is walking now, and his facing. @type {WeakMap<object, FacingValue>} */
const walks = new WeakMap();

/**
 * @param {object} controller
 * @returns {FacingValue | null}
 */
export function walkFacing(controller) {
  return walks.get(controller) ?? null;
}

/**
 * Starts, turns or ends his walk, publishing only when that changes what the page shows.
 * @param {{ publish(): void }} controller
 * @param {FacingValue | null} facing
 */
export function setWalkFacing(controller, facing) {
  if (walkFacing(controller) === facing) return;
  if (facing) walks.set(controller, facing);
  else walks.delete(controller);
  controller.publish();
}
