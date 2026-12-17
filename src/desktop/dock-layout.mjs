import { CAT_BODY, clamp } from "./geometry.mjs";

/**
 * The docked panel (docs/interface.md 6.12): pinned to the work-area edge nearest Dinosaurio,
 * full work-area height, with him sitting at its inner bottom corner. Pure and in DIP, so it is
 * the same on every monitor and scale factor.
 */

/** @typedef {import("./geometry.mjs").Point} Point */
/** @typedef {import("./geometry.mjs").Rect} Rect */

/** Which work-area edge the panel is docked to. */
export const DockEdge = Object.freeze({ LEFT: "left", RIGHT: "right" });

/** @typedef {typeof DockEdge[keyof typeof DockEdge]} DockEdgeName */
/** @typedef {{ edge: DockEdgeName, panel: Rect, cat: Point }} DockLayout */

/** The docked panel's width, when the work area is wide enough. */
export const DOCK_WIDTH = 420;
/** Space between his body and the panel's inner edge, so neither window covers the other. */
export const DOCK_CAT_GAP = 4;

/**
 * The edge nearest his body's centre; a tie docks to the right, where the tray is.
 * @param {Point} cat
 * @param {Rect} workArea
 * @returns {DockEdgeName}
 */
export function nearestDockEdge(cat, workArea) {
  const bodyCenter = cat.x + CAT_BODY.x + CAT_BODY.width / 2;
  return bodyCenter < workArea.x + workArea.width / 2 ? DockEdge.LEFT : DockEdge.RIGHT;
}

/**
 * Where the docked panel and Dinosaurio go on the work area he is on. His body stands on the
 * work area's bottom, just outside the panel's inner edge, and always stays inside the work area
 * so he can still be clicked; on a work area too narrow for both, the panel gives up its width.
 * @param {Point} cat
 * @param {Rect} workArea
 * @returns {DockLayout}
 */
export function dockLayout(cat, workArea) {
  const edge = nearestDockEdge(cat, workArea);
  const right = workArea.x + workArea.width;
  const room = Math.max(1, workArea.width - CAT_BODY.width - DOCK_CAT_GAP);
  const width = Math.min(DOCK_WIDTH, room);
  const panelX = edge === DockEdge.RIGHT ? right - width : workArea.x;
  const panel = { x: Math.round(panelX), y: workArea.y, width: Math.round(width), height: workArea.height };
  const bodyX = edge === DockEdge.RIGHT
    ? panel.x - DOCK_CAT_GAP - CAT_BODY.width
    : panel.x + panel.width + DOCK_CAT_GAP;
  const x = clamp(bodyX, workArea.x, right - CAT_BODY.width) - CAT_BODY.x;
  const y = workArea.y + workArea.height - CAT_BODY.y - CAT_BODY.height;
  return { edge, panel, cat: { x: Math.round(x), y: Math.round(y) } };
}


/** The one field of the Dock button's request. */
export const DOCK_REQUEST_KEY = "docked";

/**
 * The panel's Dock button sends `{ docked: boolean }` and nothing else.
 * @param {unknown} payload
 * @returns {boolean}
 */
export function readDockRequest(payload) {
  const request = /** @type {Record<string, unknown> | null} */ (payload);
  if (!request || typeof request !== "object" || Array.isArray(request)) throw new Error("Invalid dock request.");
  const keys = Object.keys(request);
  const docked = request[DOCK_REQUEST_KEY];
  if (keys.length !== 1 || keys[0] !== DOCK_REQUEST_KEY || typeof docked !== "boolean") throw new Error("Invalid dock request.");
  return docked;
}
