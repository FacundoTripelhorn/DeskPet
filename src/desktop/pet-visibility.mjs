import { bodyRect, isReachable, nearestReachable, samePoint, visibleArea } from "./geometry.mjs";
import { undockPet } from "./pet-dock.mjs";
import { catFromBounds } from "./pet-window-layout.mjs";
import { defaultCatPosition } from "./placement.mjs";

/**
 * Hiding Dinosaurio, and summoning him from the tray, the global shortcut or a second launch.
 * `PetPresence.summon` shares one summon between concurrent requests.
 */

/** @typedef {import("./presence.mjs").PetPresence} PetPresence */
/** @typedef {import("./pet-window-layout.mjs").PetWindow} PetWindow */
/** @typedef {import("./pet-window-layout.mjs").SummonResult} SummonResult */

const HIDE = "hide";
const STARTUP = "startup";

/**
 * Puts Dinosaurio away without quitting. Display changes and bubble resizes
 * still update the hidden window's bounds, but nothing here shows it again.
 * @param {PetPresence} presence
 * @param {string} source
 */
export function hidePet(presence, source) {
  const changed = !presence.hidden;
  // Hiding him undocks first, so he comes back to his remembered placement.
  undockPet(presence, HIDE);
  presence.hidden = true;
  const win = presence.liveWindow();
  if (win?.isVisible()) win.hide();
  if (changed) {
    presence.persist();
    presence.log(`Hid Dinosaurio (${source}).`);
    presence.onHiddenChange(true, source);
  }
  return { ok: true, action: HIDE, source, changed };
}

/**
 * Clears a remembered hidden state before the window is first shown.
 * @param {PetPresence} presence
 * @param {string} reason
 */
export function forgetHidden(presence, reason) {
  if (!presence.hidden) return false;
  presence.hidden = false;
  presence.persist();
  presence.log(`Showing Dinosaurio although he was hidden last time: ${reason}.`);
  presence.onHiddenChange(false, STARTUP);
  return true;
}

/**
 * Whether the shortcut should put him away. Windows offers no supported
 * "is this window covered" query, so a visible, unminimized pet whose body
 * is on a display counts as shown even if another window covers him.
 * @param {PetPresence} presence
 */
export function shownAndReachable(presence) {
  if (presence.hidden) return false;
  const win = presence.liveWindow();
  if (!win || !win.isVisible() || win.isMinimized()) return false;
  const displays = presence.displays();
  if (displays.length === 0) return true;
  return isReachable(catFromBounds(win.getBounds()), displays)
    && (presence.cat === null || isReachable(presence.cat, displays));
}

/**
 * Where a summon puts him: his tracked spot, unless no display can reach it.
 * @param {PetPresence} presence
 * @param {PetWindow} win
 */
function summonSpot(presence, win) {
  const displays = presence.displays();
  // The tracked spot wins over the window's reported bounds. If something
  // else moved the window, the forced apply puts it back.
  const windowOffscreen = displays.length > 0 && !isReachable(catFromBounds(win.getBounds()), displays);
  const tracked = presence.cat ?? catFromBounds(win.getBounds());
  if (displays.length === 0 || isReachable(tracked, displays)) return { cat: tracked, relocated: false, windowOffscreen };
  if (visibleArea(bodyRect(tracked), displays) > 0) return { cat: nearestReachable(tracked, displays), relocated: true, windowOffscreen };
  const display = presence.screen.getDisplayNearestPoint(presence.screen.getCursorScreenPoint());
  return { cat: defaultCatPosition(display.workArea), relocated: true, windowOffscreen };
}

/**
 * The one recovery action: make sure the pet window exists, bring him back on a display he can
 * be reached on, show him above other windows, and say what that took.
 * @param {PetPresence} presence
 * @param {string} source
 * @param {boolean} activate
 * @returns {Promise<SummonResult>}
 */
export async function runSummon(presence, source, activate) {
  const win = await presence.ensureWindow();
  if (!win || win.isDestroyed()) {
    presence.log(`Could not summon Dinosaurio (${source}): the pet window is unavailable.`);
    return { ok: false, source };
  }
  if (win.isMinimized()) win.restore();
  const { cat, relocated, windowOffscreen } = summonSpot(presence, win);
  const moved = !samePoint(cat, presence.cat);
  const wasHidden = presence.hidden;
  presence.cat = cat;
  presence.hidden = false;
  // A docked spot is never remembered as his placement.
  if ((moved || relocated) && !presence.docked) {
    presence.intent = presence.intentFor(cat);
    presence.displaced = false;
  }
  if (moved || relocated || wasHidden) presence.persist();

  const topmostBefore = win.isAlwaysOnTop();
  win.setAlwaysOnTop(true, presence.topmostLevel);
  if (activate) win.show();
  else if (!win.isVisible()) win.showInactive();
  presence.apply({ force: true });
  win.moveTop();
  if (moved) presence.onCatMoved({ ...cat });
  if (wasHidden) presence.onHiddenChange(false, source);

  const result = { ok: true, source, moved, relocated, wasHidden, windowOffscreen, topmostBefore, topmostAfter: win.isAlwaysOnTop(), visible: win.isVisible() };
  presence.log(
    `Summoned Dinosaurio (${source}): wasHidden=${wasHidden} moved=${moved} relocated=${relocated} windowOffscreen=${windowOffscreen} `
    + `alwaysOnTop ${topmostBefore}->${result.topmostAfter} visible=${result.visible}.`,
  );
  return result;
}
