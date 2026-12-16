/**
 * Moving around the panel while a reply streams: History, Settings and the context menu replace
 * one another, Escape closes the innermost first and gives focus back, and closing the panel
 * mid-reply loses nothing.
 */
import { expect, projectFolder, test, type DeskPet } from "../support/deskpet";

const ALPHA = "Refactor the alpha service";
const DRAFT = "a follow-up I have not sent";
const Region = Object.freeze({ HISTORY: "Conversation history", SETTINGS: "Settings and diagnostics" });

/** The highest "<folder> chunk <n>" the conversation on screen shows. */
async function lastChunk(deskpet: DeskPet, folder: string): Promise<number> {
  const text = await deskpet.transcript().innerText();
  const numbers = [...text.matchAll(new RegExp(`${folder} chunk (\\d+)`, "g"))].map((match) => Number(match[1]));
  return numbers.length ? Math.max(...numbers) : 0;
}

function settingsButton(deskpet: DeskPet) {
  return deskpet.panel.getByRole("button", { name: "Settings and diagnostics" });
}

test("Escape closes the context menu first and gives focus back to its chip", async ({ deskpet }) => {
  await deskpet.openPanel();
  await deskpet.contextChip().click();
  const pick = deskpet.panel.getByRole("button", { name: /Open a project folder/ });
  await expect(pick).toBeVisible();

  await deskpet.panel.keyboard.press("Escape");
  await expect(pick).toBeHidden();
  await expect(deskpet.contextChip()).toBeFocused();
  expect(await deskpet.panelVisible(), "the first Escape only closes the menu").toBe(true);
});

test("History and Settings switch cleanly while a reply streams, and closing the panel mid-reply loses nothing", async ({ deskpet, profile }) => {
  const alpha = projectFolder(profile, "alpha");
  await deskpet.openPanel();
  await deskpet.startIn(alpha, ALPHA);
  await expect(deskpet.transcript()).toContainText("alpha chunk 2");
  await deskpet.composer().fill(DRAFT);

  // Rapid switching ends on the last view asked for, with only one view shown.
  const history = deskpet.historyButton();
  const settings = settingsButton(deskpet);
  await history.click();
  await settings.click();
  await deskpet.panel.keyboard.press("Control+K");
  await settings.click();
  await expect(settings).toHaveAttribute("aria-expanded", "true");
  await expect(history).toHaveAttribute("aria-expanded", "false");
  await expect(deskpet.panel.getByRole("region", { name: Region.SETTINGS })).toBeVisible();
  await expect(deskpet.panel.getByRole("region", { name: Region.HISTORY })).toHaveCount(0);

  // Escape closes Settings, back to the same conversation with the draft kept.
  await deskpet.panel.keyboard.press("Escape");
  await expect(settings).toHaveAttribute("aria-expanded", "false");
  await expect(deskpet.composer()).toHaveValue(DRAFT);
  expect(await deskpet.panelVisible(), "Escape on Settings keeps the panel open").toBe(true);

  // Ctrl+K, then Escape, then Escape again: History closes, then the panel.
  await deskpet.panel.keyboard.press("Control+K");
  await expect(history).toHaveAttribute("aria-expanded", "true");
  await deskpet.panel.keyboard.press("Escape");
  await expect(history).toHaveAttribute("aria-expanded", "false");
  const beforeClose = await lastChunk(deskpet, "alpha");
  await deskpet.panel.keyboard.press("Escape");
  await expect.poll(() => deskpet.panelVisible(), { message: "Escape on the chat closes the panel" }).toBe(false);

  // The reply kept running with the panel closed, and the draft is still there.
  await deskpet.openPanel();
  await expect(history).toHaveAttribute("aria-expanded", "false");
  await expect(deskpet.composer()).toHaveValue(DRAFT);
  await expect.poll(() => lastChunk(deskpet, "alpha"), { message: "alpha streamed while the panel was closed" }).toBeGreaterThan(beforeClose);
});
