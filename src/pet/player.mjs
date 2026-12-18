/**
 * Frame player for Dinosaurio.
 * Agent state (src/pet/catalog.mjs `PetAnimation`) stays separate from the visual clip.
 * Working is never chosen as a rest behavior.
 * The player schedules one timeout per frame. It does not render or touch React.
 */
import { CLIPS, PET_ANIMATIONS, PetAnimation, RestClip, clipForAgent, isGait } from "./catalog.mjs";
import { createIdleSchedule } from "./idle-schedule.mjs";

/** @type {Set<string>} */
const AGENTS = new Set(PET_ANIMATIONS);

/** @typedef {import("./catalog.mjs").PetClip} PetClip */
/** @typedef {import("./idle-schedule.mjs").WeightedClip} RestBehavior */
/** @typedef {import("./idle-schedule.mjs").Pacing} Pacing */
/** @typedef {{ agent: string, clip: string, file: string, index: number, ms: number }} PetFrameState */
/** @typedef {(state: PetFrameState) => void} PetListener */

/** @param {string} value */
function normalizeAgent(value) {
  return AGENTS.has(value) ? value : PetAnimation.IDLE;
}

/**
 * @param {{
 *   clips?: Record<string, PetClip>,
 *   behaviors?: RestBehavior[],
 *   accents?: RestBehavior[],
 *   pacing?: Pacing,
 *   random?: () => number,
 *   reducedMotion?: boolean,
 *   schedule?: (fn: () => void, ms: number) => unknown,
 *   cancel?: (id: any) => void,
 *   initialAgent?: string,
 * }} [options]
 */
export function createPetPlayer(options = {}) {
  /** @type {Record<string, PetClip>} */
  const clips = options.clips ?? CLIPS;
  const random = options.random ?? Math.random;
  const idle = createIdleSchedule({ random, behaviors: options.behaviors, accents: options.accents, pacing: options.pacing });
  const reducedMotion = options.reducedMotion === true;
  const schedule = options.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = options.cancel ?? ((id) => clearTimeout(id));

  let agent = normalizeAgent(options.initialAgent ?? PetAnimation.IDLE);
  let clipName = clipForAgent(agent);
  const firstFrame = () => reducedMotion ? (clips[clipName].still ?? 0) : 0;
  let index = firstFrame();
  let completedVisual = false;
  /** The state a walk started from, and whether its celebration had already played. */
  let beforeWalk = "";
  let seenBeforeWalk = false;
  /** @type {unknown} */
  let timer = null;
  let disposed = false;
  /** @type {PetListener} */
  let listener = () => {};

  function state() {
    const frame = clips[clipName].frames[index];
    return { agent, clip: clipName, file: frame.file, index, ms: frame.ms };
  }

  function emit() {
    listener(state());
  }

  function clearTimer() {
    if (timer == null) return;
    cancel(timer);
    timer = null;
  }

  function arm() {
    clearTimer();
    if (disposed || reducedMotion) return;
    const frame = clips[clipName].frames[index];
    timer = schedule(() => {
      timer = null;
      advance();
    }, frame.ms);
  }

  /** @param {string} name */
  function startClip(name) {
    clipName = name;
    index = firstFrame();
    emit();
    arm();
  }

  function resting() {
    return agent === PetAnimation.IDLE || (agent === PetAnimation.COMPLETED && completedVisual);
  }

  /** At a looping clip's end, what idle pacing plays next instead of the loop, if anything. */
  function idleNext(/** @type {PetClip} */ clip) {
    const ms = clip.frames.reduce((sum, frame) => sum + frame.ms, 0);
    if (agent === PetAnimation.ATTENTIVE && clipName === PetAnimation.ATTENTIVE) return idle.afterAttentive(ms);
    if (!resting()) return null;
    if (clipName === RestClip.SLEEP) return idle.wakes() ? RestClip.WAKE : null;
    return clipName === RestClip.REST ? idle.afterRest(ms) : null;
  }

  /** At a looping clip's end: idle pacing may start something else, otherwise the loop repeats. */
  function loopAgain(/** @type {PetClip} */ clip) {
    const next = idleNext(clip);
    if (next) {
      startClip(next);
      return;
    }
    index = clip.loopFrom ?? 0;
    emit();
    arm();
  }

  function advance() {
    if (disposed) return;
    const clip = clips[clipName];
    if (index + 1 < clip.frames.length) {
      index += 1;
      emit();
      arm();
      return;
    }
    if (clip.loop) {
      loopAgain(clip);
      return;
    }
    if (clipName === PetAnimation.COMPLETED) {
      completedVisual = true;
      startClip(RestClip.REST);
      return;
    }
    // A finished behaviour or gesture goes back to the pose it started from.
    if (resting()) startClip(RestClip.REST);
    else if (agent === PetAnimation.ATTENTIVE || agent === PetAnimation.HISTORY) startClip(PetAnimation.ATTENTIVE);
  }

  arm();

  return {
    /** @param {string} next */
    setAgentState(next) {
      if (disposed) return state();
      const name = normalizeAgent(next);
      if (name === agent) return state();
      // A walk is an interlude: back to the state it left, he lies down again without replaying
      // that state's opening (a celebration already seen stays seen).
      const back = isGait(agent) && name === beforeWalk;
      if (isGait(name) && !isGait(agent)) {
        beforeWalk = agent;
        seenBeforeWalk = completedVisual;
      }
      agent = name;
      completedVisual = back && seenBeforeWalk;
      idle.restart();
      startClip(back && resting() ? RestClip.REST : clipForAgent(name));
      return state();
    },
    getState: state,
    /** @param {PetListener | null | undefined} fn */
    subscribe(fn) {
      listener = typeof fn === "function" ? fn : () => {};
      listener(state());
      return () => {
        if (listener === fn) listener = () => {};
      };
    },
    dispose() {
      disposed = true;
      clearTimer();
    },
  };
}
