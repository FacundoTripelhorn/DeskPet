import { Menu, nativeImage, Tray, type MenuItemConstructorOptions, type NativeImage } from "electron";
import idleFrame from "../pet/sprites/dinosaurio/idle-1.png";
import { trayTooltip } from "../desktop/shortcut.mjs";

// Dinosaurio's head and collar in idle-1.png.
const ICON_CROP = { x: 99, y: 20, width: 44, height: 44 };

export interface TrayActions {
  summon(): void;
  hide(): void;
  /** Open the Quick Bubble and focus its composer (the shortcut's open, never its close). */
  openQuickBubble(): void;
  openConversation(): void;
  /** Open the panel on Settings. */
  openSettings(): void;
  /** Open the panel on the newest conversation with an unread reply. Reads nothing. */
  openUnread(): void;
  /** The explicit "Mark all as read" fallback. */
  markAllRead(): void;
  /** Open the panel on a command request that waits for an answer. Answers nothing. */
  reviewRequest(): void;
  resetPosition(): void;
  quit(): void;
}

export interface DeskPetTray {
  tray: Tray;
  setHidden(hidden: boolean): void;
  /** Whether any reply is unread. The tray is the route to it while Dinosaurio is hidden. */
  setUnread(unread: boolean): void;
  /** Whether a command request waits for the person. */
  setNeedsYou(needsYou: boolean): void;
  /** The shortcuts changed in Settings: update the menu hints and the tooltip. */
  setShortcuts(shortcuts: TrayShortcuts): void;
  destroy(): void;
}

export function trayIcon(): NativeImage {
  const frame = nativeImage.createFromDataURL(idleFrame);
  if (frame.isEmpty()) return frame;
  const head = frame.crop(ICON_CROP);
  const icon = nativeImage.createEmpty();
  for (const [scaleFactor, size] of [[1, 16], [2, 32]] as const) {
    icon.addRepresentation({
      scaleFactor,
      buffer: head.resize({ width: size, height: size, quality: "best" }).toPNG(),
    });
  }
  return icon;
}

export interface TrayShortcut {
  accelerator: string | null;
  label: string;
}

export interface TrayShortcuts {
  summon: TrayShortcut;
  quickBubble: TrayShortcut;
}

/**
 * The DeskPet tray icon. It is the recovery path that does not depend on the
 * pet window being visible or clickable. Left click shows and raises Dinosaurio.
 * The Hide/Show item carries the summon shortcut hint because that shortcut toggles,
 * and Quick Chat carries the Quick Bubble shortcut hint.
 */
export function createDeskPetTray(
  actions: TrayActions,
  initialShortcuts: TrayShortcuts,
  initiallyHidden: boolean,
): DeskPetTray {
  const tray = new Tray(trayIcon());
  // GTK rejects accelerator hints on tray menus, so Linux keeps the tooltip only.
  const hintFor = (shortcut: TrayShortcut) => (shortcut.accelerator && process.platform !== "linux"
    ? { accelerator: shortcut.accelerator, registerAccelerator: false }
    : {});
  let shortcuts = initialShortcuts;
  let hidden: boolean | null = null;
  let unread: boolean | null = null;
  let needsYou: boolean | null = null;

  const render = (nextHidden: boolean, nextUnread: boolean, nextNeedsYou: boolean, force = false): void => {
    if (tray.isDestroyed() || (!force && nextHidden === hidden && nextUnread === unread && nextNeedsYou === needsYou)) return;
    const hint = hintFor(shortcuts.summon);
    const quickHint = hintFor(shortcuts.quickBubble);
    hidden = nextHidden;
    unread = nextUnread;
    needsYou = nextNeedsYou;
    tray.setToolTip(trayTooltip(shortcuts, { unread: nextUnread, needsYou: nextNeedsYou }));
    const visibility: MenuItemConstructorOptions = nextHidden
      ? { label: "Show Dinosaurio", ...hint, click: () => actions.summon() }
      : { label: "Hide Dinosaurio", ...hint, click: () => actions.hide() };
    // Shown only while something is unread, so the menu never offers an action that does nothing.
    const unreadItems: MenuItemConstructorOptions[] = nextUnread
      ? [
        { label: "Read New Reply", click: () => actions.openUnread() },
        { label: "Mark All Replies as Read", click: () => actions.markAllRead() },
        { type: "separator" },
      ]
      : [];
    // The tray only opens the panel; the answer itself is given on the card there.
    const requestItems: MenuItemConstructorOptions[] = nextNeedsYou
      ? [{ label: "Review Request", click: () => actions.reviewRequest() }, { type: "separator" }]
      : [];
    tray.setContextMenu(Menu.buildFromTemplate([
      ...requestItems,
      ...unreadItems,
      { label: "Bring Dinosaurio to Front", click: () => actions.summon() },
      visibility,
      { label: "Quick Chat", ...quickHint, click: () => actions.openQuickBubble() },
      { label: "Open Conversation", click: () => actions.openConversation() },
      { label: "Reset Dinosaurio Position", click: () => actions.resetPosition() },
      { type: "separator" },
      { label: "Settings…", click: () => actions.openSettings() },
      { type: "separator" },
      { label: "Quit DeskPet", click: () => actions.quit() },
    ]));
  };

  render(initiallyHidden, false, false);
  tray.on("click", () => actions.summon());
  return {
    tray,
    setHidden: (next: boolean) => render(next, unread ?? false, needsYou ?? false),
    setUnread: (next: boolean) => render(hidden ?? false, next, needsYou ?? false),
    setNeedsYou: (next: boolean) => render(hidden ?? false, unread ?? false, next),
    setShortcuts: (next: TrayShortcuts) => {
      shortcuts = next;
      render(hidden ?? false, unread ?? false, needsYou ?? false, true);
    },
    destroy: () => {
      if (!tray.isDestroyed()) tray.destroy();
    },
  };
}
