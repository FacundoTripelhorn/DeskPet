/**
 * Maps normalized session events to Dinosaurio and the panel.
 * These functions are pure: no timers and no provider messages.
 */
import { ProviderEvent } from "../providers/cursor/adapter-events.mjs";

/** Dinosaurio's animations. */
export const PetAnimation = Object.freeze({ IDLE: "idle", WORKING: "working", WAITING: "waiting", COMPLETED: "completed", ERROR: "error" });
export const PET_ANIMATIONS = Object.values(PetAnimation);
/** What the panel says the conversation's turn is doing. */
export const PanelPhase = Object.freeze({
  IDLE: "idle",
  WORKING: "working",
  STALLED: "stalled",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
  ERROR: "error",
  DISCONNECTED: "disconnected",
});

/** Highest-priority pet across conversations (needs you, problem, working, done, idle). */
const PET_RANK = {
  [PetAnimation.IDLE]: 1,
  [PetAnimation.COMPLETED]: 2,
  [PetAnimation.WORKING]: 3,
  [PetAnimation.ERROR]: 4,
  [PetAnimation.WAITING]: 5,
};

/** @param {string[]} states */
export function dominantPet(states) {
  /** @type {string} */
  let best = PetAnimation.IDLE;
  let rank = 0;
  for (const state of states) {
    const next = Object.hasOwn(PET_RANK, state) ? PET_RANK[/** @type {keyof typeof PET_RANK} */ (state)] : 0;
    if (next > rank) {
      rank = next;
      best = state;
    }
  }
  return best;
}

/**
 * @param {string | undefined} current
 * @param {Record<string, any> | null | undefined} event
 */
export function petAnimationForEvent(current, event) {
  switch (event?.type) {
    case ProviderEvent.RUN_STARTED:
      return PetAnimation.WORKING;
    case ProviderEvent.ASSISTANT_DELTA:
    case ProviderEvent.TOOL_STARTED:
    case ProviderEvent.TOOL_UPDATED:
      return current === PetAnimation.WAITING ? PetAnimation.WAITING : PetAnimation.WORKING;
    case ProviderEvent.PERMISSION_REQUESTED:
      return PetAnimation.WAITING;
    case ProviderEvent.PERMISSION_DECIDED:
      // Another request can still be waiting for the person.
      return event.pending > 0 ? PetAnimation.WAITING : PetAnimation.WORKING;
    case ProviderEvent.RUN_COMPLETED:
      return PetAnimation.COMPLETED;
    case ProviderEvent.RUN_CANCELLED:
      return PetAnimation.IDLE;
    case ProviderEvent.RUN_STALLED:
      return PetAnimation.ERROR;
    case ProviderEvent.RUN_RESUMED:
      return PetAnimation.WORKING;
    case ProviderEvent.RUN_FAILED:
    case ProviderEvent.PROVIDER_DISCONNECTED:
      return PetAnimation.ERROR;
    default:
      return current === undefined ? PetAnimation.IDLE : current;
  }
}

/**
 * @param {string | undefined} current
 * @param {Record<string, any> | null | undefined} event
 */
export function panelPhaseForEvent(current, event) {
  switch (event?.type) {
    case ProviderEvent.RUN_STARTED:
    case ProviderEvent.ASSISTANT_DELTA:
    case ProviderEvent.TOOL_STARTED:
    case ProviderEvent.TOOL_UPDATED:
    case ProviderEvent.PERMISSION_REQUESTED:
    case ProviderEvent.PERMISSION_DECIDED:
      return current === PanelPhase.DISCONNECTED ? PanelPhase.DISCONNECTED : PanelPhase.WORKING;
    case ProviderEvent.RUN_COMPLETED:
      return PanelPhase.COMPLETED;
    case ProviderEvent.RUN_CANCELLED:
      return PanelPhase.CANCELLED;
    case ProviderEvent.RUN_STALLED:
      return current === PanelPhase.DISCONNECTED ? PanelPhase.DISCONNECTED : PanelPhase.STALLED;
    case ProviderEvent.RUN_RESUMED:
      return current === PanelPhase.DISCONNECTED ? PanelPhase.DISCONNECTED : PanelPhase.WORKING;
    case ProviderEvent.RUN_FAILED:
      return current === PanelPhase.DISCONNECTED ? PanelPhase.DISCONNECTED : PanelPhase.ERROR;
    case ProviderEvent.PROVIDER_DISCONNECTED:
      return PanelPhase.DISCONNECTED;
    default:
      return current === undefined ? PanelPhase.IDLE : current;
  }
}
