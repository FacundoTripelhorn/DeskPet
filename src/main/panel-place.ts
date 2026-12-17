import type { BrowserWindow } from "electron";
import { dockPet, forgetDock, undockPet, wantsDock } from "../desktop/pet-dock.mjs";
import type { PetPresence } from "../desktop/presence.mjs";
import { panelShellLayout } from "../desktop/window-layout.mjs";
import type { PanelShellLayout } from "../renderer/types";

export const PANEL_WIDTH = 380;
export const PANEL_HEIGHT = 560;

/**
 * Puts the panel window where it belongs: docked to its screen edge (docs/interface.md 6.12) or
 * floating beside Dinosaurio with its tail on him. Returns how the page should draw its shell.
 */
export function placePanelWindow(panel: BrowserWindow, presence: PetPresence): PanelShellLayout | null {
  const docked = presence.docked;
  if (docked) {
    panel.setBounds(docked.panel);
    return { tail: null, docked: docked.edge };
  }
  const cat = presence.catPosition();
  const area = cat ? presence.displayFor(cat)?.workArea : null;
  if (!cat || !area) return null;
  const layout = panelShellLayout(cat, area, { width: PANEL_WIDTH, height: PANEL_HEIGHT });
  panel.setBounds(layout.bounds);
  return { tail: layout.tail, docked: null };
}

export interface DockPanelDeps {
  presence: PetPresence | null;
  quitting(): boolean;
  /** Show a hidden Dinosaurio first: he is where the docked panel sits. */
  summon(): Promise<void>;
  openPanel(): void;
  showPanel(): void;
  /** The tray's Dock / Undock item follows the person's choice, also while the panel is closed. */
  onDockChange(): void;
}

/** Whether the panel is docked, or will dock when it opens: what the tray offers to undo. */
export function dockOn(presence: PetPresence | null): boolean {
  return Boolean(presence && (presence.docked || wantsDock(presence)));
}

/**
 * The Dock button and the tray: dock the panel to the screen edge nearest Dinosaurio, or float it
 * beside him again. Only ever at the person's request; nothing docks by itself.
 */
export async function dockPanel(docked: boolean, source: string, deps: DockPanelDeps): Promise<void> {
  const { presence } = deps;
  if (deps.quitting() || !presence) return;
  if (!docked) {
    forgetDock(presence);
    undockPet(presence, source);
    deps.onDockChange();
    return;
  }
  if (presence.isHidden()) await deps.summon();
  if (deps.quitting()) return;
  // Open first: a closed panel undocks, and docking publishes his new spot.
  deps.openPanel();
  if (dockPet(presence)) deps.showPanel();
}

/**
 * Before the panel shows: dock it again if the person docked it and has not undocked it since
 * (closing it only put Dinosaurio back). Only while the panel is open, which keeps it docked.
 */
export function redockIfWanted(presence: PetPresence | null, panelOpen: boolean): void {
  if (presence && panelOpen && !presence.docked && wantsDock(presence)) dockPet(presence);
}
