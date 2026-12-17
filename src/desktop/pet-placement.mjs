import { nearestReachable, samePoint, sameRect } from "./geometry.mjs";
import { nearRect } from "./pet-window-layout.mjs";
import { defaultCatPosition, resolvePlacement } from "./placement.mjs";

/**
 * Where Dinosaurio is: his start from the remembered placement, drags, display changes and
 * reset, and moving the pet window to match. `PetPresence` owns the state; these change it.
 */

/** @typedef {import("./presence.mjs").PetPresence} PetPresence */
/** @typedef {import("./geometry.mjs").Point} Point */
/** @typedef {import("./geometry.mjs").Rect} Rect */
/** @typedef {import("./pet-window-layout.mjs").PetWindow} PetWindow */
/** @typedef {import("./pet-window-layout.mjs").PlacementRecord} PlacementRecord */

/**
 * Moves the window to `bounds` when they changed, or, with `force` (recovery, display changes),
 * when something else moved it. A native move or resize is skipped when nothing changed,
 * because resizing a transparent window can show a stale frame at the new origin.
 * @param {PetPresence} presence
 * @param {PetWindow} win
 * @param {{ bounds: Rect, force: boolean }} target
 */
export function placeWindow(presence, win, { bounds, force }) {
  const changed = presence.appliedWindow !== win || !sameRect(presence.appliedBounds, bounds);
  let displaced = false;
  if (force && !changed) {
    try {
      displaced = !nearRect(win.getBounds(), bounds);
    } catch {
      displaced = true;
    }
  }
  if (changed || displaced) {
    win.setBounds(bounds);
    presence.appliedWindow = win;
    presence.appliedBounds = { ...bounds };
  }
}

/**
 * @param {PetPresence} presence
 * @param {PlacementRecord | null | undefined} record
 */
export function restorePlacement(presence, record) {
  presence.hidden = record?.hidden === true;
  if (record) {
    presence.intent = { cat: { ...record.cat }, displayId: record.displayId, relative: { ...record.relative } };
  } else {
    presence.intent = presence.intentFor(defaultCatPosition(presence.screen.getPrimaryDisplay().workArea));
  }
  const placed = resolvePlacement(presence.intent, presence.displays());
  presence.cat = placed.cat;
  presence.displaced = placed.displaced;
  if (!placed.displaced) presence.intent.displayId = placed.displayId;
  presence.layout = presence.computeLayout();
  return { ...presence.layout.bounds };
}

/**
 * Drag target from the renderer. Clamped so the cat body stays on screen.
 * @param {PetPresence} presence
 * @param {Point} desired
 */
export function moveCat(presence, desired) {
  // Dragging him while the panel is docked does nothing (docs/interface.md 6.12).
  if (presence.docked && presence.cat) return { ...presence.cat };
  const next = nearestReachable(desired, presence.displays());
  presence.cat = next;
  presence.intent = presence.intentFor(next);
  presence.displaced = false;
  presence.apply();
  presence.persist();
  return { ...next };
}

/**
 * Display layout, resolution, scale, or work area changed.
 * @param {PetPresence} presence
 * @param {string} reason
 */
export function reconcilePlacement(presence, reason) {
  if (!presence.intent || !presence.cat) return { moved: false, displaced: presence.displaced };
  // A display change undocks: he goes back to his remembered placement on today's displays.
  presence.docked = null;
  const placed = resolvePlacement(presence.intent, presence.displays());
  const moved = !samePoint(placed.cat, presence.cat);
  presence.cat = placed.cat;
  presence.displaced = placed.displaced;
  if (!placed.displaced && placed.displayId !== presence.intent.displayId) {
    presence.intent = { ...presence.intent, displayId: placed.displayId };
    presence.persist();
  }
  presence.apply({ force: true });
  if (moved) {
    presence.log(`Moved Dinosaurio after ${reason}${placed.displaced ? " (his monitor is unavailable)" : ""}.`);
    presence.onCatMoved({ ...presence.cat });
  }
  return { moved, displaced: placed.displaced };
}

/**
 * Bottom-right of the primary work area, remembered as the new placement.
 * @param {PetPresence} presence
 */
export function resetPlacement(presence) {
  const cat = defaultCatPosition(presence.screen.getPrimaryDisplay().workArea);
  presence.docked = null;
  const moved = !samePoint(cat, presence.cat);
  presence.cat = cat;
  presence.intent = presence.intentFor(cat);
  presence.displaced = false;
  presence.apply();
  presence.persist();
  if (moved) presence.onCatMoved({ ...cat });
  return { ...cat };
}
