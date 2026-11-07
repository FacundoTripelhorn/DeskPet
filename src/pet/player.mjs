/**
 * Frame player for Dinosaurio.
 * Agent state (idle, working, waiting, completed, error) stays separate from
 * the visual clip. Working is never chosen as a rest behavior.
 * The player schedules one timeout per frame. It does not render or touch React.
 */
import { CLIPS, REST_BEHAVIORS, clipForAgent } from "./catalog.mjs";

const AGENTS = new Set(["idle", "working", "waiting", "completed", "error"]);

/** @typedef {import("./catalog.mjs").PetClip} PetClip */
/** @typedef {{ agent: string, clip: string, file: string, index: number, ms: number }} PetFrameState */
/** @typedef {(state: PetFrameState) => void} PetListener */

/** @param {string} value */
function normalizeAgent(value) {
  return AGENTS.has(value) ? value : "idle";
}

/**
 * @param {{
 *   clips?: Record<string, PetClip>,
 *   behaviors?: string[],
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

  let agent = normalizeAgent(options.initialAgent ?? "idle");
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
    return agent === "idle" || (agent === "completed" && completedVisual);
  }

  function pickRest() {
    const roll = random();
    if (roll < 0.55) return behaviors[0];
    if (roll < 0.70) return behaviors[1];
    if (roll < 0.82) return behaviors[2];
    if (roll < 0.93) return behaviors[3];
    if (roll < 0.985) return behaviors[4];
    return behaviors[5] ?? behaviors[4];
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
      if (resting() && clipName === "sleep") {
        startClip("idle");
        return;
      }
      if (resting() && clipName === "idle") {
        const next = pickRest();
        if (next !== "idle") {
          startClip(next);
          return;
        }
      }
      index = 0;
      emit();
      arm();
      return;
    }
    if (clipName === "completed") {
      completedVisual = true;
      startClip("idle");
      return;
    }
    if (resting()) startClip("idle");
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
