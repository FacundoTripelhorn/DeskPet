/**
 * When Dinosaurio does something while idle (docs/DINOSAURIO.md): long rests between grooming,
 * stretching and naps, naps of several breaths, and quiet spells between small sitting gestures.
 * Time is the length of the loops he has played, not the clock, so it is exact under test and
 * stops while the player stops. Randomness is injected.
 */
import { ACCENTS, IdlePacing, REST_BEHAVIORS, RestClip } from "./catalog.mjs";

/** @typedef {{ clip: string, weight: number }} WeightedClip */
/** @typedef {{ min: number, max: number }} Range */
/** @typedef {{ restDwell: Range, sleepLoops: Range, accentGap: Range }} Pacing */

/** @type {Pacing} */
const DEFAULT_PACING = {
  restDwell: IdlePacing.REST_DWELL,
  sleepLoops: IdlePacing.SLEEP_LOOPS,
  accentGap: IdlePacing.ACCENT_GAP,
};

/**
 * A value drawn from a range.
 * @param {() => number} random
 * @param {Range} range
 */
export function between(random, range) {
  return range.min + random() * (range.max - range.min);
}

/**
 * A clip by weight, never `avoid` when there is another choice.
 * @param {() => number} random
 * @param {WeightedClip[]} choices
 * @param {string | null} avoid
 * @returns {string}
 */
export function pickWeighted(random, choices, avoid) {
  const others = choices.filter((choice) => choice.clip !== avoid);
  const pool = others.length > 0 ? others : choices;
  let roll = random() * pool.reduce((sum, choice) => sum + choice.weight, 0);
  for (const choice of pool) {
    roll -= choice.weight;
    if (roll < 0) return choice.clip;
  }
  return pool[pool.length - 1].clip;
}

/**
 * Time spent in one kind of loop, and the next moment to do something else.
 * @param {() => number} random
 * @param {Range} gap
 * @param {WeightedClip[]} choices
 */
function createSpell(random, gap, choices) {
  let spent = 0;
  let target = between(random, gap);
  /** @type {string | null} */
  let last = null;
  return {
    /** @param {number} ms the loop just played @returns {string | null} what to do now, if anything */
    after(ms) {
      spent += ms;
      if (spent < target) return null;
      spent = 0;
      target = between(random, gap);
      last = pickWeighted(random, choices, last);
      return last;
    },
    restart() {
      spent = 0;
      target = between(random, gap);
    },
  };
}

/**
 * @param {{ random: () => number, behaviors?: WeightedClip[], accents?: WeightedClip[], pacing?: Pacing }} options
 */
export function createIdleSchedule({ random, behaviors = REST_BEHAVIORS, accents = ACCENTS, pacing = DEFAULT_PACING }) {
  const rest = createSpell(random, pacing.restDwell, behaviors);
  const attentive = createSpell(random, pacing.accentGap, accents);
  let breaths = 0;
  let sleepFor = 0;
  return {
    /** A resting loop of `ms` ended: the behaviour to play now, or null to keep resting. */
    afterRest(/** @type {number} */ ms) {
      const next = rest.after(ms);
      if (next === RestClip.SLEEP) {
        breaths = 0;
        sleepFor = Math.round(between(random, pacing.sleepLoops));
      }
      return next;
    },
    /** A sleeping loop ended: whether he has slept long enough to wake. */
    wakes() {
      breaths += 1;
      return breaths >= sleepFor;
    },
    /** An attentive loop of `ms` ended: the gesture to make now, or null to keep still. */
    afterAttentive(/** @type {number} */ ms) {
      return attentive.after(ms);
    },
    /** The agent state changed: each spell starts over, so he settles before doing anything. */
    restart() {
      rest.restart();
      attentive.restart();
    },
  };
}
