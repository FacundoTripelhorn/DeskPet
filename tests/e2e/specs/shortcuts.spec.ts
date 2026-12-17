/**
 * Settings' Keyboard shortcuts in the real app: a recorded chord replaces the old one at once,
 * leaves nothing behind, and survives a restart; Reset brings the default back.
 */
import { IpcChannel } from "../../../src/desktop/ipc-channels.mjs";
import { DEFAULT_SUMMON_SHORTCUT } from "../../../src/desktop/shortcut.mjs";
import { PanelView } from "../../../src/renderer/panel-view.mjs";
import { DeskPet, expect, test } from "../support/deskpet";

const SETTINGS_REGION = "Settings and diagnostics";
const SUMMON_NAME = "Show or hide Dinosaurio";
const NEW_CHORD = "CommandOrControl+Alt+K";
const NEW_KEYS = "Control+Alt+K";
const NEW_LABEL = "Ctrl+Alt+K";
const PANEL_PAGE = "panel.html";

async function openShortcuts(deskpet: DeskPet) {
  await deskpet.openPanel();
  const button = deskpet.panel.getByRole("button", { name: SETTINGS_REGION });
  if (await button.getAttribute("aria-expanded") !== "true") await button.click();
  return deskpet.panel.getByRole("region", { name: "Keyboard shortcuts" });
}

function registered(deskpet: DeskPet, accelerator: string): Promise<boolean> {
  return deskpet.app.evaluate(({ globalShortcut }, chord) => globalShortcut.isRegistered(chord), accelerator);
}

type PanelWindow = Window & {
  deskpetPanel: {
    onSnapshot(callback: (snapshot: { shortcuts?: { recording?: boolean } }) => void): unknown;
    setShortcutRecording(on: boolean): Promise<unknown>;
  };
  heldSeen?: boolean;
};

/** Note when the panel is sent a snapshot with the shortcuts held off for its recorder. */
function watchHeld(deskpet: DeskPet): Promise<void> {
  return deskpet.panel.evaluate(() => {
    const page = window as unknown as PanelWindow;
    page.deskpetPanel.onSnapshot((snapshot) => { if (snapshot.shortcuts?.recording) page.heldSeen = true; });
  });
}

/**
 * Wait until the panel has drawn the held-off snapshot. A turn-on sent sooner can reach React in
 * the same render as it, and the recorder never sees the shortcuts held; the real time limit
 * runs out long after this.
 */
async function heldDrawn(deskpet: DeskPet): Promise<void> {
  await expect.poll(() => deskpet.panel.evaluate(() => (window as unknown as PanelWindow).heldSeen === true)).toBe(true);
  await deskpet.panel.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

test("a recorded shortcut replaces the old one at once and survives a restart", async ({ deskpet, profile }) => {
  expect(await registered(deskpet, DEFAULT_SUMMON_SHORTCUT), "the default registers at start").toBe(true);
  const shortcuts = await openShortcuts(deskpet);
  await shortcuts.getByRole("button", { name: `Change ${SUMMON_NAME}` }).click();
  await expect.poll(() => registered(deskpet, DEFAULT_SUMMON_SHORTCUT), { message: "recording holds the shortcuts off" }).toBe(false);
  await deskpet.panel.keyboard.press(NEW_KEYS);

  await expect(shortcuts.locator(".shortcut-row").filter({ hasText: SUMMON_NAME }).locator("kbd")).toHaveText(NEW_LABEL);
  await expect.poll(() => registered(deskpet, NEW_CHORD)).toBe(true);
  expect(await registered(deskpet, DEFAULT_SUMMON_SHORTCUT), "the old chord is gone").toBe(false);
  expect(await deskpet.panelVisible(), "the chord did not run as an app action").toBe(true);

  await deskpet.quit();
  const restarted = await DeskPet.launch(profile);
  try {
    expect(await registered(restarted, NEW_CHORD), "the saved chord registers at start").toBe(true);
    const again = await openShortcuts(restarted);
    await again.getByRole("button", { name: `Reset ${SUMMON_NAME} to default` }).click();
    await expect.poll(() => registered(restarted, DEFAULT_SUMMON_SHORTCUT)).toBe(true);
    expect(await registered(restarted, NEW_CHORD)).toBe(false);
  } finally {
    await restarted.quit();
  }
});

test("the recorder closes when main turns the shortcuts back on by itself", async ({ deskpet }) => {
  const shortcuts = await openShortcuts(deskpet);
  await watchHeld(deskpet);
  await shortcuts.getByRole("button", { name: `Change ${SUMMON_NAME}` }).click();
  await expect(shortcuts.locator(".shortcut-recorder")).toBeVisible();
  await expect.poll(() => registered(deskpet, DEFAULT_SUMMON_SHORTCUT)).toBe(false);
  await heldDrawn(deskpet);
  // Stands in for the recording time limit running out in main.
  await deskpet.panel.evaluate(() => (window as unknown as PanelWindow).deskpetPanel.setShortcutRecording(false));
  await expect(shortcuts.locator(".shortcut-recorder"), "a chord pressed now would run, so the recorder is gone").toHaveCount(0);
  expect(await registered(deskpet, DEFAULT_SUMMON_SHORTCUT)).toBe(true);
});

test("leaving Settings while recording turns the shortcuts back on at once", async ({ deskpet }) => {
  const shortcuts = await openShortcuts(deskpet);
  await shortcuts.getByRole("button", { name: `Change ${SUMMON_NAME}` }).click();
  await expect(shortcuts.locator(".shortcut-recorder")).toBeVisible();
  await expect.poll(() => registered(deskpet, DEFAULT_SUMMON_SHORTCUT)).toBe(false);
  // Main switches the panel to History, as the tray or a shortcut can, with no click on the page.
  await deskpet.app.evaluate(({ BrowserWindow }, [page, channel, view]) => {
    const panel = BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith(page));
    panel?.webContents.send(channel, view);
  }, [PANEL_PAGE, IpcChannel.OPEN_VIEW, PanelView.HISTORY]);
  await expect(shortcuts).toHaveCount(0);
  await expect.poll(() => registered(deskpet, DEFAULT_SUMMON_SHORTCUT), { message: "not after the 30-second limit, but now", timeout: 5_000 }).toBe(true);
});
