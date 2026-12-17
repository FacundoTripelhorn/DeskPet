/**
 * Frame player for Dinosaurio.
 * Agent state (src/pet/catalog.mjs `PetAnimation`) stays separate from the visual clip.
 * Working is never chosen as a rest behavior.
 * The player schedules one timeout per frame. It does not render or touch React.
 */
import { CLIPS, PET_ANIMATIONS, PetAnimation, REST_BEHAVIORS, RestClip, clipForAgent } from "./catalog.mjs";

/** @type {Set<string>} */
const AGENTS = new Set(PET_ANIMATIONS);

/** @typedef {import("./catalog.mjs").PetClip} PetClip */
/** @typedef {{ clip: string, weight: number }} RestBehavior */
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
  const behaviors = options.behaviors ?? REST_BEHAVIORS;
  const random = options.random ?? Math.random;
  const reducedMotion = options.reducedMotion === true;
  const schedule = options.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = options.cancel ?? ((id) => clearTimeout(id));

  let agent = normalizeAgent(options.initialAgent ?? PetAnimation.IDLE);
  let clipName = clipForAgent(agent);
  let index = 0;
  let completedVisual = false;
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
    index = 0;
    emit();
    arm();
  }

  function resting() {
    return agent === PetAnimation.IDLE || (agent === PetAnimation.COMPLETED && completedVisual);
  }

  /** A rest behavior, by weight: the first is the resting pose itself. */
  function pickRest() {
    const total = behaviors.reduce((sum, behavior) => sum + behavior.weight, 0);
    let roll = random() * total;
    for (const behavior of behaviors) {
      roll -= behavior.weight;
      if (roll < 0) return behavior.clip;
    }
    return behaviors[0].clip;
  }

  /** At a looping clip's end: rest behaviours take turns, everything else repeats its loop. */
  function loopAgain(/** @type {PetClip} */ clip) {
    if (resting() && clipName === RestClip.SLEEP) {
      startClip(RestClip.REST);
      return;
    }
    if (resting() && clipName === RestClip.REST) {
      const next = pickRest();
      if (next !== RestClip.REST) {
        startClip(next);
        return;
      }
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
    if (resting()) startClip(RestClip.REST);
  }

  arm();

  return {
    /** @param {string} next */
    setAgentState(next) {
      if (disposed) return state();
      const name = normalizeAgent(next);
      if (name === agent) return state();
      agent = name;
      completedVisual = false;
      startClip(clipForAgent(name));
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
