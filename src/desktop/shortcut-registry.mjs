import { ShortcutAction, ShortcutProblem, ShortcutSource, acceleratorLabel, checkAccelerator } from "./accelerator.mjs";
import {
  DEFAULT_HISTORY_SHORTCUT,
  DEFAULT_QUICK_BUBBLE_SHORTCUT,
  DEFAULT_SUMMON_SHORTCUT,
  EnvSetting,
  ShortcutReason,
  acceleratorKey,
  historyShortcutSetting,
  quickBubbleShortcutSetting,
  registerHistoryShortcut,
  registerQuickBubbleShortcut,
  registerSummonShortcut,
  summonShortcutSetting,
  unregisterSummonShortcut,
} from "./shortcut.mjs";

/** How long recording may hold the shortcuts off before they come back on their own. */
export const RECORDING_MS = 30_000;

/** Registration order: summon first, then History, then the Quick Bubble, as before. */
const ORDER = [ShortcutAction.SUMMON, ShortcutAction.HISTORY, ShortcutAction.QUICK_BUBBLE];

/**
 * @typedef {typeof ShortcutAction[keyof typeof ShortcutAction]} ActionName
 * @typedef {typeof ShortcutSource[keyof typeof ShortcutSource]} SourceName
 * @typedef {import("./accelerator.mjs").ShortcutProblemName} ProblemName
 * @typedef {{ register(accelerator: string, fn: () => void): boolean, isRegistered(accelerator: string): boolean, unregister(accelerator: string): void }} GlobalShortcut
 * @typedef {{ accelerator: string | null, source: SourceName, registered: boolean, problem: ProblemName | null }} Entry
 * @typedef {{ action: ActionName, accelerator: string | null, label: string, source: SourceName, registered: boolean, problem: ProblemName | null, editable: boolean }} ShortcutView
 * @typedef {Partial<Record<ActionName, string | null>>} SavedShortcuts
 * @typedef {{ ok: true } | { ok: false, problem: ProblemName }} ChangeResult
 */

const SPECS = Object.freeze({
  [ShortcutAction.SUMMON]: { fallback: DEFAULT_SUMMON_SHORTCUT, fromEnv: summonShortcutSetting, register: registerSummonShortcut },
  [ShortcutAction.HISTORY]: { fallback: DEFAULT_HISTORY_SHORTCUT, fromEnv: historyShortcutSetting, register: registerHistoryShortcut },
  [ShortcutAction.QUICK_BUBBLE]: { fallback: DEFAULT_QUICK_BUBBLE_SHORTCUT, fromEnv: quickBubbleShortcutSetting, register: registerQuickBubbleShortcut },
});

/** What a failed registration means for the person. @param {string | null} reason */
const problemFor = (reason) => (reason === ShortcutReason.INVALID ? ShortcutProblem.INVALID : ShortcutProblem.UNAVAILABLE);

/**
 * DeskPet's global shortcuts as they really are: which chord each action wants, where it
 * comes from, and whether it registered. Only the main process uses it.
 *
 * A change registers the new chord before it lets go of the old one, so a chord that fails
 * to register leaves the working one in place. Nothing is registered twice, and `release`
 * lets go of exactly what was registered.
 */
export class ShortcutRegistry {
  /**
   * @param {{
   *   globalShortcut: GlobalShortcut,
   *   handlers: Record<ActionName, () => void>,
   *   env?: Record<string, string | undefined>,
   *   platform?: string,
   *   log?: (message: string) => void,
   *   onChange?: () => void,
   *   setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>,
   *   clearTimer?: (timer: ReturnType<typeof setTimeout> | undefined) => void,
   * }} options
   */
  constructor({ globalShortcut, handlers, env = {}, platform = "", log = () => {}, onChange = () => {}, setTimer = setTimeout, clearTimer = clearTimeout }) {
    this.globalShortcut = globalShortcut;
    this.handlers = handlers;
    this.env = env;
    this.platform = platform;
    this.log = log;
    this.onChange = onChange;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    /** @type {Map<ActionName, Entry>} */
    this.entries = new Map();
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    this.recordingTimer = undefined;
    this.suspended = false;
  }

  /**
   * Works out each action's chord and registers them, in order.
   * @param {SavedShortcuts} saved
   */
  start(saved = {}) {
    for (const action of ORDER) {
      const entry = this.resolve(action, saved);
      this.entries.set(action, entry.accelerator && !entry.problem ? this.register(action, entry) : entry);
    }
    this.onChange();
  }

  /**
   * @param {ActionName} action
   * @param {SavedShortcuts} saved
   * @returns {Entry}
   */
  resolve(action, saved) {
    const spec = SPECS[action];
    const fromEnv = spec.fromEnv(this.env);
    if (fromEnv.source === EnvSetting.ENV || fromEnv.source === EnvSetting.DISABLED) {
      return { accelerator: fromEnv.accelerator, source: ShortcutSource.ENV, registered: false, problem: null };
    }
    if (fromEnv.source === EnvSetting.INVALID) this.log(`The ${action} shortcut's environment value is not usable; it is ignored.`);
    if (Object.hasOwn(saved, action)) {
      const value = saved[action];
      if (value === null) return { accelerator: null, source: ShortcutSource.SAVED, registered: false, problem: null };
      const checked = checkAccelerator(value, this.platform);
      if (checked.ok) return { accelerator: checked.accelerator, source: ShortcutSource.SAVED, registered: false, problem: this.duplicateOf(action, checked.accelerator) };
      this.log(`The saved ${action} shortcut is not usable; using the default.`);
    }
    return { accelerator: spec.fallback, source: ShortcutSource.DEFAULT, registered: false, problem: this.duplicateOf(action, spec.fallback) };
  }

  /**
   * DUPLICATE when another action already uses this chord.
   * @param {ActionName} action
   * @param {string} accelerator
   */
  duplicateOf(action, accelerator) {
    const key = acceleratorKey(accelerator);
    for (const [other, entry] of this.entries) {
      if (other !== action && entry.accelerator && acceleratorKey(entry.accelerator) === key) return ShortcutProblem.DUPLICATE;
    }
    return null;
  }

  /**
   * @param {ActionName} action
   * @param {Entry} entry
   * @returns {Entry}
   */
  register(action, entry) {
    if (!entry.accelerator) return { ...entry, registered: false, problem: null };
    const state = SPECS[action].register({ globalShortcut: this.globalShortcut, accelerator: entry.accelerator, onPress: this.handlers[action], log: this.log });
    return { ...entry, registered: state.registered, problem: state.registered ? null : problemFor(state.reason) };
  }

  /** @param {Entry | undefined} entry */
  unregister(entry) {
    if (entry?.registered) unregisterSummonShortcut(this.globalShortcut, entry);
  }

  /**
   * Changes one action's chord, or turns it off with `null`. The old chord keeps working
   * until the new one has registered.
   * @param {ActionName} action
   * @param {string | null} accelerator Checked and normalized by `checkAccelerator`.
   * @param {SourceName} [source]
   * @returns {ChangeResult}
   */
  change(action, accelerator, source = ShortcutSource.SAVED) {
    this.resume();
    const current = this.entries.get(action);
    if (!current) return { ok: false, problem: ShortcutProblem.INVALID };
    if (current.source === ShortcutSource.ENV) return { ok: false, problem: ShortcutProblem.ENV_OVERRIDE };
    if (accelerator) {
      const duplicate = this.duplicateOf(action, accelerator);
      if (duplicate) return { ok: false, problem: duplicate };
    }
    const same = current.registered && current.accelerator && accelerator && acceleratorKey(current.accelerator) === acceleratorKey(accelerator);
    if (same) {
      this.entries.set(action, { ...current, source });
      this.onChange();
      return { ok: true };
    }
    const next = this.register(action, { accelerator, source, registered: false, problem: null });
    if (accelerator && !next.registered) {
      // The working chord stays: a failed replacement never leaves the action without one.
      return { ok: false, problem: next.problem ?? ShortcutProblem.UNAVAILABLE };
    }
    this.unregister(current);
    this.entries.set(action, next);
    this.onChange();
    return { ok: true };
  }

  /** @param {ActionName} action */
  reset(action) {
    return this.change(action, SPECS[action].fallback, ShortcutSource.DEFAULT);
  }

  /**
   * Holds every shortcut off while the panel records a new chord, so the chord being
   * recorded reaches the panel instead of running. It comes back on `resume`, on any
   * change, or after `RECORDING_MS`.
   */
  suspend() {
    if (this.suspended) return;
    for (const entry of this.entries.values()) this.unregister(entry);
    this.suspended = true;
    this.recordingTimer = this.setTimer(() => this.resume(), RECORDING_MS);
  }

  /** Registers the shortcuts again after recording. */
  resume() {
    if (!this.suspended) return;
    this.suspended = false;
    this.clearTimer(this.recordingTimer);
    this.recordingTimer = undefined;
    for (const action of ORDER) {
      const entry = this.entries.get(action);
      if (entry?.accelerator && entry.problem !== ShortcutProblem.DUPLICATE) this.entries.set(action, this.register(action, entry));
    }
    this.onChange();
  }

  /** Lets go of every shortcut DeskPet registered, and only those. */
  release() {
    this.clearTimer(this.recordingTimer);
    this.recordingTimer = undefined;
    if (!this.suspended) for (const entry of this.entries.values()) this.unregister(entry);
    this.suspended = false;
    this.entries.clear();
  }

  /** @param {ActionName} action */
  registeredAccelerator(action) {
    const entry = this.entries.get(action);
    return entry?.registered ? entry.accelerator : null;
  }

  /** Whether any shortcut can bring Dinosaurio or the panel back. */
  anyRegistered() {
    return [...this.entries.values()].some((entry) => entry.registered);
  }

  /** @returns {ShortcutView[]} */
  views() {
    return ORDER.flatMap((action) => {
      const entry = this.entries.get(action);
      if (!entry) return [];
      return [{
        action,
        accelerator: entry.accelerator,
        label: acceleratorLabel(entry.accelerator, this.platform),
        source: entry.source,
        registered: entry.registered,
        problem: entry.problem,
        editable: entry.source !== ShortcutSource.ENV,
      }];
    });
  }
}
