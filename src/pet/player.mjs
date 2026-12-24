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
 * @typedef {{
 *   clips?: Record<string, PetClip>,
 *   behaviors?: RestBehavior[],
 *   accents?: RestBehavior[],
 *   pacing?: Pacing,
 *   random?: () => number,
 *   reducedMotion?: boolean,
 *   initialAgent?: string,
 * }} PlayerOptions
 */

/** @typedef {{ attentive?: boolean, historyId?: string | null, cue?: string | null, conversationId?: string }} Surface */
/** @type {Set<string>} */
const CUES = new Set(Object.values(Scene).filter((name) => name !== Scene.CLOSE));

/** Agent state, presentation and pacing. Changing a surface never changes the agent. */
class Playback {
  #completedVisual = false;
  #attentive = false;
  /** @type {string | null} */
  #historyId = null;
  /** @type {string | null} */
  #cue = null;
  /** @type {string | undefined} */
  #conversation;
  /** @type {string | undefined} */
  #greeted;
  #resumeCelebration = createPresentationMemory();

  /** @param {PlayerOptions} options @param {PetListener} present */
  constructor(options, present) {
    const { random = Math.random, behaviors, accents, pacing } = options;
    this.clips = options.clips ?? CLIPS;
    this.random = random;
    this.idle = createIdleSchedule({ random, behaviors, accents, pacing });
    this.reducedMotion = options.reducedMotion === true;
    this.present = present;
    this.agent = normalizeAgent(options.initialAgent ?? PetAnimation.IDLE);
    this.clipName = clipForAgent(this.agent);
    this.index = this.#firstFrame();
  }

  #firstFrame() {
    return this.reducedMotion ? (this.clips[this.clipName].still ?? 0) : 0;
  }

  state() {
    const { agent, clipName, index } = this;
    const { file, ms } = this.clips[clipName].frames[index];
    return { agent, clip: clipName, file, index, ms };
  }

  /** @param {string} name */
  #startClip(name) {
    this.clipName = name;
    this.index = this.#firstFrame();
    this.present(this.state());
  }

  /** @param {PetClip} clip */
  #idleNext(clip) {
    const ms = clip.frames.reduce((sum, frame) => sum + frame.ms, 0);
    const watching = this.agent === PetAnimation.ATTENTIVE || (this.#completedVisual && this.#attentive);
    if (watching && this.clipName === PetAnimation.ATTENTIVE) return this.idle.afterAttentive(ms);
    if (!this.#resting()) return null;
    if (this.clipName === RestClip.SLEEP) return this.idle.wakes() ? RestClip.WAKE : null;
    return this.clipName === RestClip.REST ? this.idle.afterRest(ms) : null;
  }

  #playCue() {
    if (!this.#cue) return false;
    if (this.#cue === Scene.HELLO) {
      if (this.#greeted === this.#conversation) return false;
      this.#greeted = this.#conversation;
    }
    this.#startClip(this.#cue);
    return true;
  }

  #afterCompletion() {
    if (this.#historyId !== null) return PetAnimation.HISTORY;
    return this.#attentive ? PetAnimation.ATTENTIVE : RestClip.REST;
  }

  #resting() {
    return this.agent === PetAnimation.IDLE || (this.agent === PetAnimation.COMPLETED && this.#completedVisual && !this.#attentive);
  }

  /** At a looping clip's end: idle pacing may start something else, otherwise the loop repeats. */
  #loopAgain(/** @type {PetClip} */ clip) {
    const next = this.#idleNext(clip);
    if (next) {
      this.#startClip(next);
      return;
    }
    this.index = clip.loopFrom ?? 0;
    this.present(this.state());
  }

  advance() {
    const clip = this.clips[this.clipName];
    if (this.index + 1 < clip.frames.length) {
      this.index += 1;
      this.present(this.state());
      return;
    }
    if (clip.loop) {
      this.#loopAgain(clip);
      return;
    }
    if (this.clipName === Scene.CLOSE) return this.#startClip(PetAnimation.COMPLETED);
    if (this.clipName === Scene.THINK) return this.#startClip(PetAnimation.WORKING);
    if (this.clipName === RestClip.WAKE && this.clips[RestClip.STRETCH] && this.random() < IdlePacing.WAKE_STRETCH_CHANCE) return this.#startClip(RestClip.STRETCH);
    if (this.clipName === PetAnimation.COMPLETED) {
      this.#completedVisual = true;
      this.#startClip(this.#afterCompletion());
      return;
    }
    // A finished behaviour or gesture goes back to the pose it started from.
    if (this.#resting()) this.#startClip(RestClip.REST);
    else if (this.#attentive || this.agent === PetAnimation.ATTENTIVE || this.agent === PetAnimation.HISTORY) this.#startClip(PetAnimation.ATTENTIVE);
  }

  /**
   * Completion persists in the controller until the next turn. Change the presentation
   * after its one-shot without changing the conversation or replaying the celebration.
   * @param {string} next
   * @param {Surface} surface
   */
  setAgentState(next, surface = {}) {
    const name = normalizeAgent(next);
    const previousId = this.#historyId;
    const allowed = name === PetAnimation.WORKING ? surface.cue === Scene.THINK
      : (name === PetAnimation.IDLE || name === PetAnimation.ATTENTIVE) && surface.cue !== Scene.THINK;
    const nextCue = allowed && surface.cue && CUES.has(surface.cue) && Object.hasOwn(this.clips, surface.cue) ? surface.cue : null;
    const changed = nextCue !== this.#cue || surface.conversationId !== this.#conversation;
    this.#conversation = surface.conversationId;
    this.#cue = nextCue;
    const wasAttentive = this.#attentive;
    this.#historyId = surface.historyId ?? null;
    this.#attentive = Boolean(surface.attentive || this.#historyId !== null);
    if (name === this.agent) {
      if (changed && this.#playCue()) return this.state();
      if (changed && CUES.has(this.clipName)) {
        this.#startClip(clipForAgent(name));
        return this.state();
      }
      if (this.#historyId === previousId && this.#attentive === wasAttentive) return this.state();
      if (this.agent === PetAnimation.HISTORY && previousId !== this.#historyId) this.#startClip(this.agent);
      if (this.agent === PetAnimation.COMPLETED && (this.#completedVisual || this.reducedMotion)) {
        this.#completedVisual = true;
        this.idle.restart();
        this.#startClip(this.#afterCompletion());
      }
      return this.state();
    }
    const close = !this.reducedMotion && this.clips[Scene.CLOSE] && this.clipName === PetAnimation.WORKING &&
      name === PetAnimation.COMPLETED && this.index >= (this.clips[this.clipName].loopFrom ?? 0);
    this.#completedVisual = this.#resumeCelebration(this.agent, name, this.#completedVisual);
    this.agent = name;
    this.idle.restart();
    if (this.agent === PetAnimation.COMPLETED && this.reducedMotion && this.#attentive) this.#completedVisual = true;
    if (close) this.#startClip(Scene.CLOSE);
    else if (!this.#playCue()) this.#startClip(this.#completedVisual ? this.#afterCompletion() : clipForAgent(name));
    return this.state();
  }
}

/**
 * Pair each timer with its own cancel operation. Browsers return numbers and Node returns handles.
 * @template Timer
 * @param {{ schedule?: (fn: () => void, ms: number) => Timer, cancel?: (id: Timer) => void }} clock
 * @param {() => void} tick
 * @param {number} ms
 */
function arm(clock, tick, ms) {
  if (clock.schedule) {
    const id = clock.schedule(tick, ms);
    return () => clock.cancel?.(id);
  }
  const id = setTimeout(tick, ms);
  return () => clearTimeout(id);
}

/** One clock and one subscription per player. No timer survives a replacement frame.
 * @template Timer
 * @param {PlayerOptions & { schedule?: (fn: () => void, ms: number) => Timer, cancel?: (id: Timer) => void }} [options]
 */
export function createPetPlayer(options = {}) {
  /** @type {(() => void) | null} */
  let timer = null;
  let disposed = false;
  /** @type {PetListener} */
  let listener = () => {};

  function clearTimer() {
    timer?.();
    timer = null;
  }

  /** @param {PetFrameState} frame */
  function present(frame) {
    clearTimer();
    listener(frame);
    if (disposed || options.reducedMotion || timer != null) return;
    timer = arm(options, () => {
      timer = null;
      if (!disposed) playback.advance();
    }, frame.ms);
  }

  const playback = new Playback(options, present);
  present(playback.state());
  return {
    /** @param {string} next @param {Surface} [surface] */
    setAgentState(next, surface) {
      return disposed ? playback.state() : playback.setAgentState(next, surface);
    },
    getState: () => playback.state(),
    /** @param {PetListener | null | undefined} fn */
    subscribe(fn) {
      listener = typeof fn === "function" ? fn : () => {};
      listener(playback.state());
      return () => { if (listener === fn) listener = () => {}; };
    },
    dispose() {
      disposed = true;
      clearTimer();
    },
  };
}
