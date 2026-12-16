import path from "node:path";
import { SETTINGS_FILE } from "../app/settings.mjs";
import { SettingsStore } from "../app/settings-store.mjs";
import { applyThemeSource } from "./theme";

/** The controller's settings options: the saved file under `userData`, and the theme hook. */
export function settingsOptions(userData: string): { settingsStore: SettingsStore; applyTheme: (source: string) => void } {
  return {
    settingsStore: new SettingsStore({
      file: path.join(userData, SETTINGS_FILE),
      log: (message: string) => console.info(`DeskPet settings: ${message}`),
    }),
    applyTheme: applyThemeSource,
  };
}
