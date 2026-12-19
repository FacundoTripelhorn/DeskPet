/**
 * Frame player for Dinosaurio.
 * Agent state (src/pet/catalog.mjs `PetAnimation`) stays separate from the visual clip.
 * Working is never chosen as a rest behavior.
 * The player schedules one timeout per frame. It does not render or touch React.
 */
import { CLIPS, Scene, IdlePacing, PET_ANIMATIONS, PetAnimation, RestClip, clipForAgent, isGait } from "./catalog.mjs";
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

/** @param {string} state */
function temporary(state) {
  return isGait(state) || state === PetAnimation.FOLDER;
}

/** A walk or a folder picker temporarily covers a completed turn. */
function createPresentationMemory() {
  let origin = "";
  let celebrated = false;
  /** @param {string} from @param {string} to @param {boolean} completed */
  return function resumeCelebration(from, to, completed) {
    if (!temporary(from) && temporary(to)) {
      origin = from;
      celebrated = completed;
    }
    return temporary(from) && to === origin && celebrated;
  };
}

/**
 * @param {ReturnType<typeof createIdleSchedule>} idle
 * @param {string} agent
 * @param {string} name
 * @param {PetClip} clip
 * @param {boolean} resting
 */
function idleNext(idle, agent, name, clip, resting) {
  const ms = clip.frames.reduce((sum, frame) => sum + frame.ms, 0);
  if (agent === PetAnimation.ATTENTIVE && name === PetAnimation.ATTENTIVE) return idle.afterAttentive(ms);
  if (!resting) return null;
  if (name === RestClip.SLEEP) return idle.wakes() ? RestClip.WAKE : null;
  return name === RestClip.REST ? idle.afterRest(ms) : null;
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
  let attentive = false;
  /** @type {string | null} */
  let historyId = null;
  let cue = /** @type {string | null} */ (null);
  let conversation = /** @type {string | undefined} */ (undefined);
  let greeted = /** @type {string | undefined} */ (undefined);
  const resumeCelebration = createPresentationMemory();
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

  function playCue() {
    if (!cue) return false;
    if (cue === Scene.HELLO) {
      if (greeted === conversation) return false;
      greeted = conversation;
    }
    startClip(cue);
    return true;
  }

  function afterCompletion() {
    if (historyId !== null) return PetAnimation.HISTORY;
    return attentive ? PetAnimation.ATTENTIVE : RestClip.REST;
  }

  function resting() {
    return agent === PetAnimation.IDLE || (agent === PetAnimation.COMPLETED && completedVisual && !attentive);
  }

  /** At a looping clip's end: idle pacing may start something else, otherwise the loop repeats. */
  function loopAgain(/** @type {PetClip} */ clip) {
    const next = idleNext(idle, completedVisual && attentive ? PetAnimation.ATTENTIVE : agent, clipName, clip, resting());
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
    if (clipName === Scene.CLOSE) return startClip(PetAnimation.COMPLETED);
    if (clipName === Scene.THINK) return startClip(PetAnimation.WORKING);
    if (clipName === RestClip.WAKE && clips[RestClip.STRETCH] && random() < IdlePacing.WAKE_STRETCH_CHANCE) return startClip(RestClip.STRETCH);
    if (clipName === PetAnimation.COMPLETED) {
      completedVisual = true;
      startClip(afterCompletion());
      return;
    }
    // A finished behaviour or gesture goes back to the pose it started from.
    if (resting()) startClip(RestClip.REST);
    else if (attentive || agent === PetAnimation.ATTENTIVE || agent === PetAnimation.HISTORY) startClip(PetAnimation.ATTENTIVE);
  }

  arm();

  return {
    /**
     * Completion persists in the controller until the next turn. Change the presentation
     * after its one-shot without changing the conversation or replaying the celebration.
     * @param {string} next
     * @param {{ attentive?: boolean, historyId?: string | null, cue?: string | null, conversationId?: string }} surface
     */
    setAgentState(next, surface = {}) {
      if (disposed) return state();
      const name = normalizeAgent(next);
      const previousId = historyId;
      const nextCue = surface.cue && Object.hasOwn(clips, surface.cue) ? surface.cue : null;
      const changed = nextCue !== cue || surface.conversationId !== conversation;
      conversation = surface.conversationId;
      cue = nextCue;
      const wasAttentive = attentive;
      historyId = surface.historyId ?? null;
      attentive = Boolean(surface.attentive || historyId !== null);
      if (name === agent) {
        if (changed && playCue()) return state();
        if (changed && Object.values(Scene).some((scene) => scene === clipName && scene !== Scene.CLOSE)) {
          startClip(clipForAgent(name));
          return state();
        }
        if (historyId === previousId && attentive === wasAttentive) return state();
        if (agent === PetAnimation.HISTORY && previousId !== historyId) startClip(agent);
        if (agent === PetAnimation.COMPLETED && (completedVisual || reducedMotion)) {
          completedVisual = true;
          idle.restart();
          startClip(afterCompletion());
        }
        return state();
      }
      const close = !reducedMotion && clips[Scene.CLOSE] && clipName === PetAnimation.WORKING &&
        name === PetAnimation.COMPLETED && index >= (clips[clipName].loopFrom ?? 0);
      completedVisual = resumeCelebration(agent, name, completedVisual);
      agent = name;
      idle.restart();
      if (agent === PetAnimation.COMPLETED && reducedMotion && attentive) completedVisual = true;
      if (close) startClip(Scene.CLOSE);
      else if (!playCue()) startClip(completedVisual ? afterCompletion() : clipForAgent(name));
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
