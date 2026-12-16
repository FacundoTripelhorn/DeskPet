import { globalShortcut } from "electron";
import { ShortcutAction } from "../desktop/accelerator.mjs";
import { ShortcutRegistry } from "../desktop/shortcut-registry.mjs";
import { shortcutLabel } from "../desktop/shortcut.mjs";
import type { TrayShortcuts } from "./tray";

export interface ShortcutActions {
  summon(): void;
  openHistory(): void;
  toggleQuickBubble(): void;
}

/**
 * DeskPet's global shortcuts, from the environment, the saved settings and the defaults, in
 * that order. The main process alone owns registration; Settings changes it through the
 * controller, and a shortcut that fails to register is reported and left off.
 */
export function createShortcutRegistry(
  actions: ShortcutActions,
  hooks: { log: (message: string) => void; onChange: () => void },
): ShortcutRegistry {
  return new ShortcutRegistry({
    globalShortcut,
    handlers: {
      [ShortcutAction.SUMMON]: () => actions.summon(),
      [ShortcutAction.HISTORY]: () => actions.openHistory(),
      [ShortcutAction.QUICK_BUBBLE]: () => actions.toggleQuickBubble(),
    },
    env: process.env,
    platform: process.platform,
    log: hooks.log,
    onChange: hooks.onChange,
  });
}

/** The tray's hints: only shortcuts that really registered. */
export function trayShortcuts(registry: ShortcutRegistry): TrayShortcuts {
  const summon = registry.registeredAccelerator(ShortcutAction.SUMMON);
  const quick = registry.registeredAccelerator(ShortcutAction.QUICK_BUBBLE);
  return {
    summon: { accelerator: summon, label: shortcutLabel(summon) },
    quickBubble: { accelerator: quick, label: shortcutLabel(quick) },
  };
}
