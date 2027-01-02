/**
 * Maps normalized session events to Dinosaurio and the panel.
 * These functions are pure: no timers and no provider messages.
 */
import { PET_ANIMATIONS, PetAnimation } from "../pet/catalog.mjs";
import { ProviderEvent } from "../providers/cursor/adapter-events.mjs";

/** Dinosaurio's animations, defined with his clips (docs/interface.md 7.2). */
export { PET_ANIMATIONS, PetAnimation };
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

/**
 * Highest-priority pet across conversations: needs you, then a problem, then working, then
 * starting, then done, then idle (docs/interface.md 13). Choosing a folder outranks starting
 * and done, never work in progress or a problem.
 */
const PET_RANK = {
  [PetAnimation.IDLE]: 1,
  [PetAnimation.COMPLETED]: 2,
  [PetAnimation.CONNECTING]: 3,
  [PetAnimation.FOLDER]: 4,
  [PetAnimation.WORKING]: 5,
  [PetAnimation.STALLED]: 6,
  [PetAnimation.ERROR]: 7,
  [PetAnimation.DISCONNECTED]: 7,
  [PetAnimation.WAITING]: 8,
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
  const next = runAnimation(current, event);
  // As in the panel: once Cursor is gone, the turn's own failure or late output does not replace
  // the unplugged pose; only a turn's end (completed or cancelled) moves him on.
  const ended = next === PetAnimation.IDLE || next === PetAnimation.COMPLETED;
  return current === PetAnimation.DISCONNECTED && !ended ? PetAnimation.DISCONNECTED : next;
}

/**
 * @param {string | undefined} current
 * @param {Record<string, any> | null | undefined} event
 */
function runAnimation(current, event) {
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
      return PetAnimation.STALLED;
    case ProviderEvent.RUN_RESUMED:
      return PetAnimation.WORKING;
    case ProviderEvent.RUN_FAILED:
      return PetAnimation.ERROR;
    case ProviderEvent.PROVIDER_DISCONNECTED:
      return PetAnimation.DISCONNECTED;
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

/**
 * One conversation's pet: a conversation still setting up its session shows him connecting
 * until its first event says otherwise.
 * @param {string} pet
 * @param {boolean} settingUp
 */
export function conversationPet(pet, settingUp) {
  return settingUp && pet === PetAnimation.IDLE ? PetAnimation.CONNECTING : pet;
}

/**
 * What the desktop shows: the conversations' highest-priority pet, the folder search while the
 * picker is open, the attentive pose while idle with the panel or a bubble open, and his walk
 * while one is under way (it only starts when he is resting: src/desktop/pet-walk.mjs).
 * @param {string[]} pets
 * @param {{ choosingFolder: boolean, attentive: boolean, viewing?: boolean, gait?: import("../pet/catalog.mjs").Gait | null }} desktop
 */
export function desktopPet(pets, { choosingFolder, attentive, viewing = false, gait = null }) {
  const pet = dominantPet(choosingFolder ? [...pets, PetAnimation.FOLDER] : pets);
  if (attentive && pet === PetAnimation.IDLE) return viewing ? PetAnimation.HISTORY : PetAnimation.ATTENTIVE;
  return gait && !attentive && RESTING.has(pet) ? gait : pet;
}

/** Desktop states in which he is only resting: a walk may start or go on. */
/** @type {Set<string>} */
export const RESTING = new Set([PetAnimation.IDLE, PetAnimation.COMPLETED]);
