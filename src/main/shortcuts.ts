import { globalShortcut } from "electron";
import {
  DEFAULT_SUMMON_SHORTCUT,
  SUMMON_SHORTCUT_ENV,
  DEFAULT_HISTORY_SHORTCUT,
  HISTORY_SHORTCUT_ENV,
  DEFAULT_QUICK_BUBBLE_SHORTCUT,
  QUICK_BUBBLE_SHORTCUT_ENV,
  historyShortcutSetting,
  quickBubbleShortcutSetting,
  registerHistoryShortcut,
  registerQuickBubbleShortcut,
  registerSummonShortcut,
  summonShortcutSetting,
  unregisterSummonShortcut,
} from "../desktop/shortcut.mjs";

export interface ShortcutState {
  registered: boolean;
  accelerator: string | null;
}

/** DeskPet's global shortcuts as registered: summon, History, Quick Bubble. */
export interface ShortcutStates {
  summon: ShortcutState | null;
  history: ShortcutState | null;
  quick: ShortcutState | null;
}

export interface ShortcutActions {
  summon(): void;
  openHistory(): void;
  toggleQuickBubble(): void;
}

/**
 * Registers the global shortcuts from their environment settings. The main process alone
 * owns registration; a shortcut that fails to register is logged and left off.
 */
export function installShortcuts(actions: ShortcutActions, log: (message: string) => void): ShortcutStates {
  const setting = summonShortcutSetting(process.env);
  if (setting.source === "invalid") {
    log(`${SUMMON_SHORTCUT_ENV} is not a usable accelerator; using ${DEFAULT_SUMMON_SHORTCUT}.`);
  }
  if (setting.source === "disabled") log("Summon shortcut is off. The tray icon still summons Dinosaurio.");
  const summon = registerSummonShortcut({ globalShortcut, accelerator: setting.accelerator, onPress: actions.summon, log });

  // Ctrl+K remains local to the panel: registering it globally would consume
  // common shortcuts in Cursor, browsers and every other application.
  const historySetting = historyShortcutSetting(process.env);
  if (historySetting.source === "invalid") {
    log(`${HISTORY_SHORTCUT_ENV} is not usable; using ${DEFAULT_HISTORY_SHORTCUT}.`);
  }
  if (historySetting.source === "disabled") log("Global History shortcut is off. The tray can still open the conversation.");
  const history = registerHistoryShortcut({ globalShortcut, accelerator: historySetting.accelerator, onPress: actions.openHistory, log });

  // Registered last, and never over the summon or History chord, so it cannot shadow them.
  const quickSetting = quickBubbleShortcutSetting(process.env);
  if (quickSetting.source === "invalid") {
    log(`${QUICK_BUBBLE_SHORTCUT_ENV} is not usable; using ${DEFAULT_QUICK_BUBBLE_SHORTCUT}.`);
  }
  if (quickSetting.source === "disabled") log("Quick Bubble shortcut is off. Click Dinosaurio or use the tray's Quick Chat.");
  const quick = registerQuickBubbleShortcut({
    globalShortcut,
    accelerator: quickSetting.accelerator,
    reserved: [setting.accelerator, historySetting.accelerator].filter((item): item is string => Boolean(item)),
    onPress: actions.toggleQuickBubble,
    log,
  });
  return { summon, history, quick };
}

/** Unregisters every shortcut DeskPet registered, and only those. */
export function releaseShortcuts(states: ShortcutStates): void {
  unregisterSummonShortcut(globalShortcut, states.summon);
  unregisterSummonShortcut(globalShortcut, states.history);
  unregisterSummonShortcut(globalShortcut, states.quick);
}

export const NO_SHORTCUTS: ShortcutStates = Object.freeze({ summon: null, history: null, quick: null });

/** Whether any shortcut can bring Dinosaurio or the panel back. */
export function anyShortcutRegistered(states: ShortcutStates): boolean {
  return Boolean(states.summon?.registered || states.history?.registered || states.quick?.registered);
}
