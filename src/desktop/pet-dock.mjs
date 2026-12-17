import { dockLayout } from "./dock-layout.mjs";
import { reconcilePlacement } from "./pet-placement.mjs";

/**
 * Docking the panel moves Dinosaurio to the panel's inner bottom corner (docs/interface.md 6.12)
 * without touching his remembered placement: the docked spot is never saved, so undocking,
 * quitting, hiding him or a display change puts him back where the person left him.
 */

/** @typedef {import("./presence.mjs").PetPresence} PetPresence */
/** @typedef {import("./dock-layout.mjs").DockLayout} DockLayout */

/**
 * Who asked for the docked panel and has not undocked it since. Closing the panel undocks it,
 * but it opens docked again until the person undocks it or DeskPet quits. Held in memory only.
 * @type {WeakSet<PetPresence>}
 */
const dockWanted = new WeakSet();

/** @param {PetPresence} presence */
export function wantsDock(presence) {
  return dockWanted.has(presence);
}

/**
 * The person undocked the panel: the next open floats it beside Dinosaurio again.
 * @param {PetPresence} presence
 */
export function forgetDock(presence) {
  dockWanted.delete(presence);
}

/**
 * Dock on the work area he is on. Refused while he is hidden or has no place yet.
 * @param {PetPresence} presence
 * @returns {DockLayout | null}
 */
export function dockPet(presence) {
  if (presence.hidden || !presence.cat) return null;
  const workArea = presence.displayFor(presence.cat)?.workArea;
  if (!workArea) return null;
  const layout = dockLayout(presence.docked ? presence.intent?.cat ?? presence.cat : presence.cat, workArea);
  presence.docked = layout;
  dockWanted.add(presence);
  presence.cat = { ...layout.cat };
  presence.apply();
  presence.log(`Docked the panel to the ${layout.edge} edge.`);
  presence.onCatMoved({ ...presence.cat });
  return layout;
}

/**
 * Undock and put him back on his remembered placement. Does nothing when not docked.
 * @param {PetPresence} presence
 * @param {string} reason
 */
export function undockPet(presence, reason) {
  if (!presence.docked) return false;
  presence.docked = null;
  presence.log(`Undocked the panel (${reason}).`);
  reconcilePlacement(presence, reason);
  return true;
}
