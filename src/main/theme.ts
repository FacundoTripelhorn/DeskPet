import { nativeTheme } from "electron";
import { THEME_SOURCE } from "../app/settings.mjs";

type ThemeSource = typeof nativeTheme.themeSource;
const SOURCES = new Set<string>(Object.values(THEME_SOURCE));

const isThemeSource = (value: string): value is ThemeSource => SOURCES.has(value);

/**
 * The only place DeskPet sets Electron's theme. Both windows follow `prefers-color-scheme`,
 * so they change together with no reload; `system` follows Windows again.
 */
export function applyThemeSource(source: string): void {
  if (isThemeSource(source)) nativeTheme.themeSource = source;
}
