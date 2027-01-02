/**
 * Which of Dinosaurio's faces a surface shows (docs/interface.md 6.1 and 7.2): the header follows
 * its status tone, Active now rows their live status, the bubbles their kind.
 */
import { Face, RowFace } from "../pet/portraits.mjs";
import { StatusTone } from "./connection.mjs";

/** Faces for the header status line's tones (connection.mjs `panelStatus`). */
const TONE_FACE = Object.freeze({
  [StatusTone.WORKING]: Face.CURIOUS,
  [StatusTone.NEEDS]: Face.SURPRISED,
  [StatusTone.COMPLETED]: Face.HAPPY,
  [StatusTone.STALLED]: Face.SLEEPY,
  [StatusTone.ERROR]: Face.GRUMPY,
  [StatusTone.DISCONNECTED]: Face.GRUMPY,
});

/** @param {string} tone a status tone; setup, idle, cancelled and problems with Cursor stay neutral */
export function faceForTone(tone) {
  return Object.hasOwn(TONE_FACE, tone) ? TONE_FACE[/** @type {keyof typeof TONE_FACE} */ (tone)] : Face.NEUTRAL;
}

const ROW_FACES = new Set(Object.values(RowFace));

/** @param {string} status a `LiveStatus` value: each has its own row portrait; anything else stays neutral */
export function faceForLiveStatus(status) {
  return ROW_FACES.has(/** @type {(typeof RowFace)[keyof typeof RowFace]} */ (status))
    ? /** @type {(typeof RowFace)[keyof typeof RowFace]} */ (status)
    : Face.NEUTRAL;
}

export { Face };
