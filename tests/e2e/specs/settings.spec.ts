/**
 * Preferences in the real app: a theme choice applies to both windows at once and, like the
 * reply preview choices, survives a restart; System follows the OS again.
 */
import { THEME_SOURCE, Theme as ThemeName } from "../../../src/app/settings.mjs";
import { DeskPet, expect, test } from "../support/deskpet";

const SETTINGS_REGION = "Settings and diagnostics";
/** The radio buttons' labels. */
const ThemeLabel = Object.freeze({ SYSTEM: "System", NIGHT: "Night" });
const PREVIEW_LABEL = "Show temporary reply previews";
const SHORT_SECONDS = 5;
const SHORT_PREVIEW = `${SHORT_SECONDS} seconds`;
const DARK_QUERY = "(prefers-color-scheme: dark)";

async function openSettings(deskpet: DeskPet): Promise<void> {
  await deskpet.openPanel();
  const button = deskpet.panel.getByRole("button", { name: SETTINGS_REGION });
  if (await button.getAttribute("aria-expanded") !== "true") await button.click();
  await expect(deskpet.panel.getByRole("region", { name: SETTINGS_REGION })).toBeVisible();
}

function themeSource(deskpet: DeskPet): Promise<string> {
  return deskpet.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);
}

function dark(page: DeskPet["pet"]): Promise<boolean> {
  return page.evaluate((query) => window.matchMedia(query).matches, DARK_QUERY);
}

test("a theme and preview choice apply to both windows at once and survive a restart", async ({ deskpet, profile }) => {
  await openSettings(deskpet);
  expect(await themeSource(deskpet)).toBe(THEME_SOURCE[ThemeName.SYSTEM]);

  // The radio is controlled by main's snapshot, so it changes after a round trip, not at once.
  const nightRadio = deskpet.panel.getByRole("radio", { name: ThemeLabel.NIGHT });
  await nightRadio.click();
  await expect(nightRadio).toBeChecked();
  await expect.poll(() => themeSource(deskpet)).toBe(THEME_SOURCE[ThemeName.NIGHT]);
  await expect.poll(() => dark(deskpet.panel), { message: "the panel turns to Night" }).toBe(true);
  await expect.poll(() => dark(deskpet.pet), { message: "the pet window turns to Night with no reload" }).toBe(true);

  // The checkbox shows main's answer, so click it and wait for the snapshot.
  const previews = deskpet.panel.getByLabel(PREVIEW_LABEL);
  const duration = deskpet.panel.getByRole("combobox");
  await previews.click();
  await expect(previews).not.toBeChecked();
  await expect(duration).toBeDisabled();
  await previews.click();
  await expect(previews).toBeChecked();
  await duration.selectOption({ label: SHORT_PREVIEW });
  await expect(duration).toHaveValue(String(SHORT_SECONDS));

  await deskpet.quit();
  const restarted = await DeskPet.launch(profile);
  try {
    expect(await themeSource(restarted), "the saved theme applies before the windows show").toBe(THEME_SOURCE[ThemeName.NIGHT]);
    await openSettings(restarted);
    await expect(restarted.panel.getByRole("radio", { name: ThemeLabel.NIGHT })).toBeChecked();
    await expect(restarted.panel.getByLabel(PREVIEW_LABEL)).toBeChecked();
    await expect(restarted.panel.getByRole("combobox")).toHaveValue(String(SHORT_SECONDS));

    const systemRadio = restarted.panel.getByRole("radio", { name: ThemeLabel.SYSTEM });
    await systemRadio.click();
    await expect(systemRadio).toBeChecked();
    await expect.poll(() => themeSource(restarted), { message: "System follows the OS again" }).toBe(THEME_SOURCE[ThemeName.SYSTEM]);
  } finally {
    await restarted.quit();
  }
});
