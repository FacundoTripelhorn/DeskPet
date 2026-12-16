import { SettingsNotice, Theme } from "../app/settings.mjs";

/** Cursor CLI/login diagnostics are safe, display-only translations of snapshots. */
export function loginLabel(snapshot) {
  if (!snapshot.cli.available) return "Unavailable until the Cursor CLI is installed.";
  if (!snapshot.auth.checked) return "Checked when you send your first message.";
  if (snapshot.auth.authenticated) return "Logged in with Cursor.";
  if (snapshot.auth.reasonCode === "connection-failed") return "Could not reach Cursor to check. Use Check Cursor to try again.";
  return snapshot.auth.reason || "Cursor CLI is not logged in. Run agent login, then check again.";
}

/** The theme choices in the order Settings lists them, with their labels. */
export const THEME_OPTIONS = Object.freeze([
  { value: Theme.SYSTEM, label: "System" },
  { value: Theme.DAY, label: "Day" },
  { value: Theme.NIGHT, label: "Night" },
]);

/**
 * Why a change applies only until DeskPet closes, or null when it was saved.
 * @param {string | null} notice
 */
export function settingsNoticeText(notice) {
  if (notice === SettingsNotice.KEPT_FILE) {
    return "DeskPet couldn't read its saved settings, so it kept that file and uses the defaults. Changes here last until DeskPet closes.";
  }
  if (notice === SettingsNotice.SAVE_FAILED) return "This change couldn't be saved. It lasts until DeskPet closes.";
  return null;
}
