/**
 * Dinosaurio's close-up faces (docs/interface.md 7.3). Files live in ./portraits, copied from the
 * approved art by scripts/build-dinosaurio.mjs: `<use>-<face>.png` at 1×, `<use>-<face>@2x.png`
 * at 2×, and the tray's `tray-<face>-<size>.png`. They are shown at exactly their size.
 */
import { LiveStatus } from "../app/live-status.mjs";

export const Face = Object.freeze({
  NEUTRAL: "neutral",
  CURIOUS: "curious",
  HAPPY: "happy",
  GRUMPY: "grumpy",
  SURPRISED: "surprised",
  SLEEPY: "sleepy",
});

/** Only live session rows use these portraits: one per live status, named after it. */
export const RowFace = LiveStatus;

/** Where a face is shown; each use has its own crop and size. */
export const PortraitUse = Object.freeze({ HEAD: "head", ROW: "row", BUBBLE: "bub", TRAY: "tray" });

/** @param {string} use */
export function facesFor(use) {
  return use === PortraitUse.ROW ? [...Object.values(Face), ...Object.values(RowFace)] : Object.values(Face);
}

/** Each use's size at 1×, in CSS pixels. */
export const PORTRAIT_SIZE = Object.freeze({
  [PortraitUse.HEAD]: { width: 58, height: 52 },
  [PortraitUse.ROW]: { width: 30, height: 27 },
  [PortraitUse.BUBBLE]: { width: 26, height: 23 },
  [PortraitUse.TRAY]: { width: 24, height: 22 },
});

/** Square tray icon sizes made from the 2× tray face at build time. */
export const TRAY_SIZES = Object.freeze([16, 20, 32]);

/**
 * @param {string} use
 * @param {string} face
 * @param {string} [suffix] "" for 1×, the retina suffix for 2×
 */
export function portraitFile(use, face, suffix = "") {
  return `${use}-${face}${suffix}.png`;
}

/** @param {string} face @param {number} size */
export function trayFile(face, size) {
  return `${PortraitUse.TRAY}-${face}-${size}.png`;
}

/** The tray is neutral, and surprised while something needs you (docs/interface.md 7.2). */
export function trayFace(/** @type {boolean} */ needsYou) {
  return needsYou ? Face.SURPRISED : Face.NEUTRAL;
}
