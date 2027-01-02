/**
 * Dinosaurio's short walks (docs/interface.md 7.2, walking). Now and then, while he is only
 * resting and nothing is open, he walks a little way left or right at his own height and stops.
 * His body box stays inside the work area the whole way, the window moves in small steps (about
 * a dozen moves a second, never more), and anything that needs him (an agent event, a click, a
 * bubble, the panel, a drag, hiding him) ends the walk at once. Where he stops is remembered
 * like a drag. Timers and randomness are injected.
 */
import { CAT_BODY } from "./geometry.mjs";
import { CLIPS, Facing, PetAnimation } from "../pet/catalog.mjs";

/** @typedef {import("./geometry.mjs").Point} Point */
/** @typedef {import("./geometry.mjs").Rect} Rect */
/** @typedef {import("../pet/catalog.mjs").FacingValue} FacingValue */
/** @typedef {import("../pet/catalog.mjs").Gait} Gait */
/** @typedef {{ min: number, max: number }} Range */
/** @typedef {ReturnType<typeof setTimeout>} TimerHandle */

export const WalkPacing = Object.freeze({
  /** How long he stays put between walks. */
  GAP_MS: Object.freeze({ min: 180_000, max: 480_000 }),
  /** How far one walk goes, in DIP. */
  DISTANCE: Object.freeze({ min: 80, max: 240 }),
  /** Only a longer trip has room for two full bounds. */
  RUN_CHANCE: 0.2,
  /** His body keeps this far from the work area's edges. */
  EDGE: 8,
  /** Full running cycles a trip needs before he may run. */
  RUN_CYCLES: 2,
});

/** Each gait's full cycle: how far it goes, in DIP, and in how many window moves. */
export const GaitCycle = Object.freeze({
  WALK: Object.freeze({ DISTANCE: 36, MOVES: 12 }),
  RUN: Object.freeze({ DISTANCE: 80, MOVES: 8 }),
});

/**
 * Match whole-DIP moves to the complete cycle, including its longer contact frames.
 * @param {Gait} gait
 * @param {number} distance DIP per cycle
 * @param {number} moves window moves per cycle
 */
function motion(gait, distance, moves) {
  const duration = CLIPS[gait].frames.reduce((sum, frame) => sum + frame.ms, 0);
  return Object.freeze({ gait, distance, stride: distance / moves, delay: Math.round(duration / moves) });
}

export const WALK = motion(PetAnimation.WALKING, GaitCycle.WALK.DISTANCE, GaitCycle.WALK.MOVES);
export const RUN = motion(PetAnimation.RUNNING, GaitCycle.RUN.DISTANCE, GaitCycle.RUN.MOVES);
const MIN_RUN_DISTANCE = RUN.distance * WalkPacing.RUN_CYCLES;

/**
 * The window positions along his row where his whole body stays inside the work area.
 * @param {Rect} workArea
 * @returns {Range}
 */
export function walkRoom(workArea) {
  return {
    min: workArea.x + WalkPacing.EDGE - CAT_BODY.x,
    max: workArea.x + workArea.width - WalkPacing.EDGE - CAT_BODY.x - CAT_BODY.width,
  };
}

/**
 * Where one walk ends, or null when there is no room for a walk either way.
 * @param {Point} cat
 * @param {Rect} workArea
 * @param {() => number} random
 * @returns {{ x: number, facing: FacingValue } | null}
 */
export function walkTarget(cat, workArea, random) {
  const room = walkRoom(workArea);
  const left = cat.x - room.min;
  const right = room.max - cat.x;
  const open = [left >= WalkPacing.DISTANCE.min, right >= WalkPacing.DISTANCE.min];
  if (!open[0] && !open[1]) return null;
  const goRight = open[0] && open[1] ? random() < right / (left + right) : open[1];
  const wanted = WalkPacing.DISTANCE.min + random() * (WalkPacing.DISTANCE.max - WalkPacing.DISTANCE.min);
  const distance = Math.round(Math.min(wanted, goRight ? right : left));
  return goRight ? { x: cat.x + distance, facing: Facing.RIGHT } : { x: cat.x - distance, facing: Facing.LEFT };
}

/**
 * @typedef {{
 *   catPosition(): Point | null,
 *   displayFor(cat: Point): { workArea: Rect } | null,
 *   moveTo(point: Point): Point,
 * }} WalkPresence
 */

/** Waits a while, walks a little way, stops, and waits again; see the module comment. */
export class PetWalk {
  /** @type {TimerHandle | null} */ timer = null;
  /** @type {{ x: number, facing: FacingValue } | null} */ walk = null;
  /** Where the walk last put him. Anywhere else means something else moved him. @type {Point | null} */ at = null;
  stopped = false;
  motion = WALK;

  /**
   * @param {{
   *   presence: WalkPresence,
   *   canWalk: () => boolean,
   *   onFacing: (facing: FacingValue | null, gait: Gait | null) => void,
   *   onMoved: (cat: Point) => void,
   *   random?: () => number,
   *   schedule?: (fn: () => void, ms: number) => TimerHandle,
   *   cancel?: (id: TimerHandle) => void,
   * }} options
   */
  constructor({ presence, canWalk, onFacing, onMoved, random = Math.random, schedule = setTimeout, cancel = clearTimeout }) {
    this.presence = presence;
    this.canWalk = canWalk;
    this.onFacing = onFacing;
    // Each step reports where he is, as a drag does, so a drag that starts mid-walk starts here.
    this.onMoved = onMoved;
    this.random = random;
    this.schedule = schedule;
    this.cancel = cancel;
  }

  /** Starts waiting for his first walk. */
  start() {
    this.rest();
  }

  /** Something needs him (a drag, a click): he stops where he is now. */
  interrupt() {
    if (this.walk) this.end();
  }

  walking() {
    return this.walk != null;
  }

  dispose() {
    this.stopped = true;
    this.clearTimer();
    if (this.walk) this.onFacing(null, null);
    this.walk = null;
  }

  clearTimer() {
    if (this.timer != null) this.cancel(this.timer);
    this.timer = null;
  }

  /** @param {() => void} fn @param {number} ms */
  arm(fn, ms) {
    this.clearTimer();
    if (this.stopped) return;
    this.timer = this.schedule(() => {
      this.timer = null;
      fn();
    }, ms);
  }

  rest() {
    const gap = WalkPacing.GAP_MS;
    this.arm(() => this.begin(), gap.min + this.random() * (gap.max - gap.min));
  }

  begin() {
    const cat = this.presence.catPosition();
    const area = cat && this.canWalk() ? this.presence.displayFor(cat)?.workArea : null;
    this.walk = cat && area ? walkTarget(cat, area, this.random) : null;
    if (!cat || !this.walk) return this.rest();
    const roomToRun = Math.abs(this.walk.x - cat.x) >= MIN_RUN_DISTANCE;
    this.motion = roomToRun && this.random() < WalkPacing.RUN_CHANCE ? RUN : WALK;
    this.at = cat;
    this.onFacing(this.walk.facing, this.motion.gait);
    this.arm(() => this.step(), this.motion.delay);
  }

  step() {
    const cat = this.presence.catPosition();
    if (!this.walk || !cat || !this.canWalk()) return this.end();
    // A reset, a display change or a dock moved him: the walk's target no longer means anything.
    if (cat.x !== this.at?.x || cat.y !== this.at?.y) return this.end();
    const remaining = this.walk.x - cat.x;
    const x = Math.abs(remaining) <= this.motion.stride ? this.walk.x : cat.x + Math.sign(remaining) * this.motion.stride;
    const placed = this.presence.moveTo({ x, y: cat.y });
    this.at = placed;
    if (placed.x !== cat.x || placed.y !== cat.y) this.onMoved(placed);
    // Arrived, or held back (a display edge, a dock): either way the walk is over.
    if (placed.x === this.walk.x || placed.x === cat.x || placed.y !== cat.y) return this.end();
    this.arm(() => this.step(), this.motion.delay);
  }

  end() {
    if (this.walk) this.onFacing(null, null);
    this.walk = null;
    this.at = null;
    this.rest();
  }
}
