import type { PanelBridge, PetBridge } from "./types";

declare global {
  interface Window {
    deskpetPet?: PetBridge;
    deskpetPanel?: PanelBridge;
  }
}

export {};
