import { Menu, nativeImage, Tray, type NativeImage } from "electron";
import idleFrame from "../pet/sprites/dinosaurio/idle-1.png";

// Dinosaurio's head and collar in idle-1.png.
const ICON_CROP = { x: 99, y: 20, width: 44, height: 44 };

export interface TrayActions {
  summon(): void;
  openConversation(): void;
  resetPosition(): void;
  quit(): void;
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
 * pet window being visible or clickable. Left click summons Dinosaurio.
 */
export function createDeskPetTray(actions: TrayActions, shortcut: { accelerator: string | null; label: string }): Tray {
  const tray = new Tray(trayIcon());
  tray.setToolTip(shortcut.accelerator
    ? `DeskPet: ${shortcut.label} brings Dinosaurio to the front`
    : "DeskPet: Dinosaurio");
  // GTK rejects accelerator hints on tray menus, so Linux keeps the tooltip only.
  const hint = shortcut.accelerator && process.platform !== "linux"
    ? { accelerator: shortcut.accelerator, registerAccelerator: false }
    : {};
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: "Bring Dinosaurio to Front",
      ...hint,
      click: () => actions.summon(),
    },
    { label: "Open Conversation", click: () => actions.openConversation() },
    { label: "Reset Dinosaurio Position", click: () => actions.resetPosition() },
    { type: "separator" },
    { label: "Quit DeskPet", click: () => actions.quit() },
  ]));
  tray.on("click", () => actions.summon());
  return tray;
}
