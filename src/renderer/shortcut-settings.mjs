/**
 * Words for Settings' Keyboard shortcuts. Display-only translations of the snapshot; main
 * decides every chord and every refusal.
 */
import { ShortcutAction, ShortcutProblem, ShortcutSource } from "../desktop/accelerator.mjs";

/** What each global shortcut does, as Settings names it. */
export const SHORTCUT_NAMES = Object.freeze({
  [ShortcutAction.SUMMON]: "Show or hide Dinosaurio",
  [ShortcutAction.HISTORY]: "Open History",
  [ShortcutAction.QUICK_BUBBLE]: "Quick Bubble",
});

const PROBLEM_TEXT = Object.freeze({
  [ShortcutProblem.INVALID]: "DeskPet can't use that combination.",
  [ShortcutProblem.NEEDS_MODIFIER]: "Use Ctrl or Alt with a letter, digit or function key.",
  [ShortcutProblem.UNSUPPORTED_KEY]: "Use a letter, digit or F1–F24 with Ctrl, Alt or Shift. The Windows key can't be used.",
  [ShortcutProblem.RESERVED]: "That combination is used everywhere (copy, paste, close…). Choose another.",
  [ShortcutProblem.DUPLICATE]: "Another DeskPet shortcut already uses that combination.",
  [ShortcutProblem.UNAVAILABLE]: "Windows or another app already uses that combination. The previous shortcut still works.",
  [ShortcutProblem.ENV_OVERRIDE]: "An environment variable sets this shortcut, so it can't be changed here.",
});

/**
 * Why a change was refused, in words.
 * @param {string | null | undefined} problem
 */
export function shortcutProblemText(problem) {
  if (!problem) return null;
  return PROBLEM_TEXT[/** @type {keyof typeof PROBLEM_TEXT} */ (problem)] ?? PROBLEM_TEXT[ShortcutProblem.INVALID];
}

/**
 * The state line under a shortcut: what is really active, never only what was asked for.
 * @param {{ accelerator: string | null, source: string, registered: boolean, problem: string | null }} item
 */
export function shortcutStatusText(item) {
  if (!item.accelerator) {
    return item.source === ShortcutSource.ENV ? "Off, set by an environment variable." : "Off. The tray still works.";
  }
  if (item.problem === ShortcutProblem.DUPLICATE) return "Not active: another DeskPet shortcut uses it.";
  if (!item.registered) return "Not active: Windows or another app uses it. The tray still works.";
  if (item.source === ShortcutSource.ENV) return "Active, set by an environment variable.";
  return item.source === ShortcutSource.DEFAULT ? "Active (default)." : "Active.";
}

/** The key code that cancels recording. */
export const CANCEL_CODE = "Escape";
