/**
 * Which of Dinosaurio's faces a surface shows (docs/interface.md 6.1 and 7.2): the header follows
 * its status tone, Active now rows their live status, the bubbles their kind.
 */
import { LiveStatus } from "../app/live-status.mjs";
import { Face, RowFace } from "../pet/portraits.mjs";

/** Faces for the header status line's tones (connection.mjs `panelStatus`). */
const TONE_FACE = Object.freeze({
  working: Face.CURIOUS,
  needs: Face.SURPRISED,
  completed: Face.HAPPY,
  stalled: Face.SLEEPY,
  error: Face.GRUMPY,
  disconnected: Face.GRUMPY,
});

/** @param {string} tone a status tone; setup, idle, cancelled and problems with Cursor stay neutral */
export function faceForTone(tone) {
  return Object.hasOwn(TONE_FACE, tone) ? TONE_FACE[/** @type {keyof typeof TONE_FACE} */ (tone)] : Face.NEUTRAL;
}

/** Faces for a live conversation's own status: a finished one is happy, unlike a plain ready one. */
const LIVE_FACE = Object.freeze({
  [LiveStatus.WORKING]: RowFace.WORKING,
  [LiveStatus.NEEDS_YOU]: Face.SURPRISED,
  [LiveStatus.COMPLETED]: Face.HAPPY,
  [LiveStatus.FAILED]: Face.GRUMPY,
  [LiveStatus.START_FAILED]: Face.GRUMPY,
  [LiveStatus.DISCONNECTED]: Face.GRUMPY,
});

/** @param {string} status a `LiveStatus` value; starting, restoring, ready and ending stay neutral */
export function faceForLiveStatus(status) {
  return Object.hasOwn(LIVE_FACE, status) ? LIVE_FACE[/** @type {keyof typeof LIVE_FACE} */ (status)] : Face.NEUTRAL;
}

export { Face };
