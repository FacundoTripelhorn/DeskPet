import { BUBBLE_MAX_HEIGHT } from "../../../src/desktop/geometry.mjs";
import { IpcChannel } from "../../../src/desktop/ipc-channels.mjs";
import { conversation, messageId, snapshot } from "../fixtures/snapshots";
import { expect, settle, test } from "../support/app";
import { expectFullyVisible, expectNoHorizontalOverflow } from "../support/layout";

/*
 * Dinosaurio's desktop bubbles besides Needs you (docs/interface.md 6.11): a problem, hello and
 * a finished reply. One at a time; each opens something and none starts Cursor or answers anything.
 */

const CLOSED = { panelOpen: false, quickBubbleOpen: false } as const;
const REPLY = "The cache keeps tide tables for ten minutes, then reads them again.";

test.describe("Desktop bubbles", () => {
  test("a reply that stopped shows Cursor stopped, opens the panel, and stays away once the panel showed it", async ({ visual }) => {
    const stopped = { ...conversation(), ...CLOSED, phase: "disconnected" as const, pet: "error" as const };
    const page = await visual.openPet(stopped);
    const problem = page.locator(".speech-problem");
    await expect(problem).toContainText("Cursor stopped.");
    await expect(problem).toContainText("DeskPet kept this conversation locally.");
    await settle(page);
    await expectFullyVisible(problem, "problem bubble");
    await expectNoHorizontalOverflow(page, [".speech-problem"]);
    // Placement above or below him reserves BUBBLE_MAX_HEIGHT; the tallest bubble keeps inside it.
    expect((await problem.boundingBox())?.height ?? Infinity).toBeLessThanOrEqual(BUBBLE_MAX_HEIGHT);
    await expect(page).toHaveScreenshot("pet-problem-day.png");

    await problem.click();
    await expect.poll(() => visual.actions()).toEqual([{ channel: IpcChannel.OPEN_PROBLEM, payload: null }]);
    // Main opens the panel, which shows the problem; closing it again does not bring the bubble back.
    await visual.setSnapshot({ ...stopped, panelOpen: true });
    await expect(problem).toHaveCount(0);
    await visual.setSnapshot(stopped);
    await expect(page.locator(".speech-bubble")).toHaveCount(0);
  });

  test("on first launch he says hello, and a click on it opens the Quick Bubble", async ({ visual }) => {
    const page = await visual.openPet(snapshot({ ...CLOSED, firstRun: { helpDismissed: false } }));
    const hello = page.locator(".speech-hello");
    await expect(hello).toHaveText("Hi, I'm Dinosaurio. Click me to talk.");
    await settle(page);
    await expect(page).toHaveScreenshot("pet-hello-day.png");
    await hello.click();
    await expect.poll(async () => (await visual.actions()).map((call) => call.channel)).toEqual([IpcChannel.SET_QUICK_BUBBLE]);
  });

  test("a finished reply's preview says Click to read and opens the panel", async ({ visual }) => {
    const page = await visual.openPet({ ...conversation(), ...CLOSED, speechPreview: { text: REPLY, messageId: messageId(2) } });
    const preview = page.locator(".speech-bubble");
    await expect(preview).toHaveCount(1);
    await expect(preview).toContainText(REPLY);
    await expect(preview).toContainText("Click to read");
    expect((await preview.boundingBox())?.height ?? Infinity).toBeLessThanOrEqual(BUBBLE_MAX_HEIGHT);
    await preview.click();
    await expect.poll(() => visual.actions()).toEqual([{ channel: IpcChannel.OPEN_PANEL, payload: null }]);
  });
});
