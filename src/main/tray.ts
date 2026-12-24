import { applyEyePalette } from "../pet/eye-palette.mjs";
import { Menu, nativeImage, Tray, type MenuItemConstructorOptions, type NativeImage } from "electron";
import { Face, TRAY_SIZES, trayFace } from "../pet/portraits.mjs";
import { trayTooltip } from "../desktop/shortcut.mjs";
import { TRAY_ICONS } from "./tray-icons";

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
  /** Dock the panel to the screen edge nearest Dinosaurio, or float it again (docs/interface.md 6.12). */
  setDocked(docked: boolean): void;
  quit(): void;
}

export interface DeskPetTray {
  tray: Tray;
  setHidden(hidden: boolean): void;
  /** Whether any reply is unread. The tray is the route to it while Dinosaurio is hidden. */
  setUnread(unread: boolean): void;
  /** Whether a command request waits for the person. */
  setNeedsYou(needsYou: boolean): void;
  /** Whether the panel is docked, so the menu offers the other way. */
  setDocked(docked: boolean): void;
  /** The shortcuts changed in Settings: update the menu hints and the tooltip. */
  setShortcuts(shortcuts: TrayShortcuts): void;
  destroy(): void;
}

type FaceName = (typeof Face)[keyof typeof Face];

/**
 * The tray icon for a face: the approved tray face at 16, 20 and 32 px, made at build time
 * (docs/interface.md 7.3), as one image with a representation per scale factor.
 */
export function trayIcon(face: FaceName = Face.NEUTRAL): NativeImage {
  const icon = nativeImage.createEmpty();
  const smallest = TRAY_SIZES[0];
  for (const size of TRAY_SIZES) {
    const image = nativeImage.createFromDataURL(TRAY_ICONS[face][size]);
    if (image.isEmpty()) continue;
    const pixels = image.toBitmap();
    applyEyePalette(pixels, size, { bgra: true });
    const painted = nativeImage.createFromBitmap(pixels, { width: size, height: size });
    icon.addRepresentation({ scaleFactor: size / smallest, buffer: painted.toPNG() });
  }
  return icon;
}

/** What the menu shows. Each change redraws it once. */
interface TrayState {
  hidden: boolean;
  unread: boolean;
  needsYou: boolean;
  docked: boolean;
}

const sameState = (a: TrayState, b: TrayState): boolean =>
  a.hidden === b.hidden && a.unread === b.unread && a.needsYou === b.needsYou && a.docked === b.docked;

export interface TrayShortcut {
  accelerator: string | null;
  label: string;
}

export interface TrayShortcuts {
  summon: TrayShortcut;
  quickBubble: TrayShortcut;
}

type MenuHint = Pick<MenuItemConstructorOptions, "accelerator" | "registerAccelerator">;

/** The tray menu for one state: only actions that do something right now. */
function trayMenu(next: TrayState, actions: TrayActions, hint: MenuHint, quickHint: MenuHint): MenuItemConstructorOptions[] {
  const visibility: MenuItemConstructorOptions = next.hidden
    ? { label: "Show Dinosaurio", ...hint, click: () => actions.summon() }
    : { label: "Hide Dinosaurio", ...hint, click: () => actions.hide() };
  // Shown only while something is unread, so the menu never offers an action that does nothing.
  const unreadItems: MenuItemConstructorOptions[] = next.unread
    ? [
      { label: "Read New Reply", click: () => actions.openUnread() },
      { label: "Mark All Replies as Read", click: () => actions.markAllRead() },
      { type: "separator" },
    ]
    : [];
  // The tray only opens the panel; the answer itself is given on the card there.
  const requestItems: MenuItemConstructorOptions[] = next.needsYou
    ? [{ label: "Review Request", click: () => actions.reviewRequest() }, { type: "separator" }]
    : [];
  const dock: MenuItemConstructorOptions = next.docked
    ? { label: "Undock panel", click: () => actions.setDocked(false) }
    : { label: "Dock panel to screen edge", click: () => actions.setDocked(true) };
  return [
    ...requestItems,
    ...unreadItems,
    { label: "Bring Dinosaurio to Front", click: () => actions.summon() },
    visibility,
    { label: "Quick Chat", ...quickHint, click: () => actions.openQuickBubble() },
    { label: "Open Conversation", click: () => actions.openConversation() },
    dock,
    { label: "Reset Dinosaurio Position", click: () => actions.resetPosition() },
    { type: "separator" },
    { label: "Settings…", click: () => actions.openSettings() },
    { type: "separator" },
    { label: "Quit DeskPet", click: () => actions.quit() },
  ];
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
  let shown: TrayState | null = null;

  const render = (next: TrayState, force = false): void => {
    if (tray.isDestroyed() || (!force && shown && sameState(shown, next))) return;
    const hint = hintFor(shortcuts.summon);
    const quickHint = hintFor(shortcuts.quickBubble);
    if (!shown || shown.needsYou !== next.needsYou) tray.setImage(trayIcon(trayFace(next.needsYou)));
    shown = next;
    tray.setToolTip(trayTooltip(shortcuts, { unread: next.unread, needsYou: next.needsYou }));
    tray.setContextMenu(Menu.buildFromTemplate(trayMenu(next, actions, hint, quickHint)));
  };

  const state = (): TrayState => shown ?? { hidden: initiallyHidden, unread: false, needsYou: false, docked: false };
  render(state());
  tray.on("click", () => actions.summon());
  return {
    tray,
    setHidden: (hidden: boolean) => render({ ...state(), hidden }),
    setUnread: (unread: boolean) => render({ ...state(), unread }),
    setNeedsYou: (needsYou: boolean) => render({ ...state(), needsYou }),
    setDocked: (docked: boolean) => render({ ...state(), docked }),
    setShortcuts: (next: TrayShortcuts) => {
      shortcuts = next;
      render(state(), true);
    },
    destroy: () => {
      if (!tray.isDestroyed()) tray.destroy();
    },
  };
}
