import { Menu, nativeImage, Tray, type MenuItemConstructorOptions, type NativeImage } from "electron";
import idleFrame from "../pet/sprites/dinosaurio/idle-1.png";

// Dinosaurio's head and collar in idle-1.png.
const ICON_CROP = { x: 99, y: 20, width: 44, height: 44 };

export interface TrayActions {
  summon(): void;
  hide(): void;
  openConversation(): void;
  resetPosition(): void;
  quit(): void;
}

export interface DeskPetTray {
  tray: Tray;
  setHidden(hidden: boolean): void;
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

/**
 * The DeskPet tray icon. It is the recovery path that does not depend on the
 * pet window being visible or clickable. Left click shows and raises Dinosaurio.
 * The Hide/Show item carries the shortcut hint because the shortcut toggles.
 */
export function createDeskPetTray(
  actions: TrayActions,
  shortcut: { accelerator: string | null; label: string },
  initiallyHidden: boolean,
): DeskPetTray {
  const tray = new Tray(trayIcon());
  tray.setToolTip(shortcut.accelerator
    ? `DeskPet: ${shortcut.label} shows or hides Dinosaurio`
    : "DeskPet: Dinosaurio");
  // GTK rejects accelerator hints on tray menus, so Linux keeps the tooltip only.
  const hint = shortcut.accelerator && process.platform !== "linux"
    ? { accelerator: shortcut.accelerator, registerAccelerator: false }
    : {};
  let hidden: boolean | null = null;

  const setHidden = (next: boolean): void => {
    if (tray.isDestroyed() || next === hidden) return;
    hidden = next;
    const visibility: MenuItemConstructorOptions = next
      ? { label: "Show Dinosaurio", ...hint, click: () => actions.summon() }
      : { label: "Hide Dinosaurio", ...hint, click: () => actions.hide() };
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Bring Dinosaurio to Front", click: () => actions.summon() },
      visibility,
      { label: "Open Conversation", click: () => actions.openConversation() },
      { label: "Reset Dinosaurio Position", click: () => actions.resetPosition() },
      { type: "separator" },
      { label: "Quit DeskPet", click: () => actions.quit() },
    ]));
  };

  setHidden(initiallyHidden);
  tray.on("click", () => actions.summon());
  return {
    tray,
    setHidden,
    destroy: () => {
      if (!tray.isDestroyed()) tray.destroy();
    },
  };
}
