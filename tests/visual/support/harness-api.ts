/**
 * The harness's API in the Electron main process (tests/visual/harness/main.mjs), as the visual
 * tests see it through `globalThis.__deskpetVisualHarness`.
 */
import type { PanelShellLayout, PetLayout, Snapshot } from "../../../src/renderer/types";

export type Surface = "panel" | "pet";
export type Theme = "light" | "dark";
export interface Rect { x: number; y: number; width: number; height: number }

/** What `harness.open` reports back from the main process. */
export interface OpenInfo {
  surface: Surface;
  url: string;
  requested: { width: number; height: number };
  content: { width: number; height: number };
  layout: { panelShell?: PanelShellLayout; petLayout?: PetLayout } | null;
}

export interface IpcCall { channel: string; payload: unknown }

export interface HarnessState {
  profile: string;
  rejectedSenders: string[];
  blockedRequests: string[];
  problems: string[];
  windows: Surface[];
}

interface HarnessApi {
  open(options: { surface: Surface; snapshot: Snapshot; theme: Theme; workArea: Rect; cat: { x: number; y: number }; docked?: boolean }): OpenInfo;
  load(surface: Surface): void;
  setSnapshot(snapshot: Snapshot): void;
  present(): void;
  calls(): IpcCall[];
  state(): HarnessState;
}

declare global {
  // Defined by tests/visual/harness/main.mjs in the Electron main process only.
  var __deskpetVisualHarness: HarnessApi;
}
