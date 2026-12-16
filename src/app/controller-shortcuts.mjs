/**
 * Settings' Keyboard shortcuts: change, turn off or reset one global shortcut, and hold
 * them all off while the panel records a chord. Main's `ShortcutRegistry` owns every
 * registration; this module checks the request, applies it there, and saves what worked.
 */
import { ShortcutAction, ShortcutChange, ShortcutSource, acceleratorFromPress } from "../desktop/accelerator.mjs";
import { SHUTTING_DOWN } from "./controller-messages.mjs";
import { save } from "./controller-settings.mjs";

/**
 * @typedef {import("./controller.mjs").DeskPetController} Controller
 * @typedef {import("../desktop/shortcut-registry.mjs").ActionName} ActionName
 * @typedef {typeof ShortcutChange[keyof typeof ShortcutChange]} ChangeName
 * @typedef {{ action: ActionName, change: ChangeName, press?: unknown }} ShortcutRequest
 */

/** @type {Set<unknown>} */
const ACTIONS = new Set(Object.values(ShortcutAction));
/** @type {Set<unknown>} */
const CHANGES = new Set(Object.values(ShortcutChange));

/**
 * @param {unknown} payload Untrusted renderer input.
 * @returns {ShortcutRequest}
 */
export function validateShortcutRequest(payload) {
  if (payload == null || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Shortcut payload must be an object.");
  const { action, change, press, ...rest } = /** @type {Record<string, unknown>} */ (payload);
  if (Object.keys(rest).length > 0) throw new Error("Shortcut payload only accepts action, change and press.");
  if (!ACTIONS.has(action)) throw new Error("Shortcut payload names an unknown shortcut.");
  if (!CHANGES.has(change)) throw new Error("Shortcut payload names an unknown change.");
  if ((change === ShortcutChange.SET) !== (press !== undefined)) throw new Error("Only a recorded change carries a key press.");
  return { action: /** @type {ActionName} */ (action), change: /** @type {ChangeName} */ (change), press };
}

/**
 * Applies one change. A refused or failed change leaves the working shortcut as it was and
 * says why in the snapshot; nothing is thrown for it, so the panel stays where it is.
 * @param {Controller} controller
 * @param {unknown} payload
 */
export async function changeShortcut(controller, payload) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  const request = validateShortcutRequest(payload);
  const prefs = controller.prefs;
  const registry = prefs.shortcuts;
  if (!registry) throw new Error("Shortcuts are not available.");
  const result = apply(registry, request);
  prefs.shortcutNotice = result.ok ? null : { action: request.action, problem: result.problem };
  if (result.ok) remember(controller, request.action);
  controller.publish();
  if (result.ok) await save(controller);
  return controller.snapshot();
}

/**
 * @param {import("../desktop/shortcut-registry.mjs").ShortcutRegistry} registry
 * @param {ShortcutRequest} request
 * @returns {import("../desktop/shortcut-registry.mjs").ChangeResult}
 */
function apply(registry, request) {
  if (request.change === ShortcutChange.RESET) return registry.reset(request.action);
  if (request.change === ShortcutChange.DISABLE) return registry.change(request.action, null);
  const chord = acceleratorFromPress(request.press, registry.platform);
  if (!chord.ok) {
    registry.resume();
    return chord;
  }
  return registry.change(request.action, chord.accelerator);
}

/**
 * Saves what the registry now uses for this action: a chord, null for off, or nothing for
 * the default.
 * @param {Controller} controller
 * @param {ActionName} action
 */
function remember(controller, action) {
  const prefs = controller.prefs;
  const view = prefs.shortcuts?.views().find((item) => item.action === action);
  const shortcuts = { ...prefs.settings.shortcuts };
  if (!view || view.source === ShortcutSource.DEFAULT) delete shortcuts[action];
  else shortcuts[action] = view.accelerator;
  prefs.settings = { ...prefs.settings, shortcuts };
}

/**
 * The panel starts or stops recording a chord. While it records, every global shortcut is
 * held off so the chord reaches the panel instead of running; they come back on stop, on
 * any change, or after the registry's time limit.
 * @param {Controller} controller
 * @param {unknown} payload
 */
export function setShortcutRecording(controller, payload) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  if (payload == null || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Recording payload must be an object.");
  const keys = Object.keys(payload);
  const recording = /** @type {Record<string, unknown>} */ (payload).recording;
  if (keys.length !== 1 || typeof recording !== "boolean") throw new Error("Recording payload only accepts recording.");
  const registry = controller.prefs.shortcuts;
  if (!registry) throw new Error("Shortcuts are not available.");
  if (recording) {
    controller.prefs.shortcutNotice = null;
    registry.suspend();
  } else {
    registry.resume();
  }
  controller.publish();
  return controller.snapshot();
}

/**
 * The shortcuts part of the snapshot: each action as it really is, whether they are held
 * off for recording (the panel ends its recorder when they come back), and the last refusal.
 * @param {Controller} controller
 */
export function shortcutsSnapshot(controller) {
  const prefs = controller.prefs;
  return { items: prefs.shortcuts?.views() ?? [], recording: prefs.shortcuts?.suspended ?? false, notice: prefs.shortcutNotice };
}
