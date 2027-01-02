/**
 * Whether Dinosaurio is out for a walk, and which way he faces (docs/interface.md 7.2, walking).
 * The main process's walker (src/desktop/pet-walk.mjs) sets it while it moves his window, and
 * the snapshot carries it so the pet page plays his walk, mirrored when he goes left.
 */

import { Facing, PetAnimation } from "../pet/catalog.mjs";

export { Facing };

/** @typedef {import("../pet/catalog.mjs").FacingValue} FacingValue */

/** @typedef {import("../pet/catalog.mjs").Gait} Gait */
/** @type {WeakMap<object, { facing: FacingValue, gait: Gait }>} */
const walks = new WeakMap();

/** @param {object} controller */
export function walkFacing(controller) {
  return walks.get(controller)?.facing ?? null;
}

/** @param {object} controller */
export function walkGait(controller) {
  return walks.get(controller)?.gait ?? null;
}

/**
 * Publish facing and gait together so a run never starts with a walking frame.
 * @param {{ publish(): void }} controller
 * @param {FacingValue | null} facing
 * @param {Gait | null} gait
 */
export function setWalkFacing(controller, facing, gait = facing ? PetAnimation.WALKING : null) {
  const next = facing && gait ? { facing, gait } : null;
  const current = walks.get(controller);
  if (current?.facing === next?.facing && current?.gait === next?.gait) return;
  if (next) walks.set(controller, next);
  else walks.delete(controller);
  controller.publish();
}
