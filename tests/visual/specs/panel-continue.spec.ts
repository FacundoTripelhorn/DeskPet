import { RESUME_BUSY } from "../../../src/app/controller-messages.mjs";
import { MAX_LIVE_SESSIONS, SHIPPED_MAX_LIVE_SESSIONS, restoreCapacityMessage } from "../../../src/app/session-limits.mjs";
import { RESTORABLE, SAVED_ID, savedWhileAWorks } from "../fixtures/concurrent";
import { expect, settle, test } from "../support/app";
import { expectFullyVisible, expectInside, restPointer } from "../support/layout";

/*
 * Continue in Cursor on a saved conversation while another conversation replies. With several
 * sessions the button is actionable and asks main to restore only the conversation on screen;
 * main alone decides capacity and the writer lock, and its refusal stays on screen. With one
 * session the panel keeps today's wait. The harness answers every call and changes nothing.
 */

const CONTINUE = "Continue in Cursor";
const TRY_AGAIN = "Try again";
const STILL_RUNNING = "Your current conversation is still running. Viewing History does not interrupt it.";
const WAIT_TITLE = "Wait for the current reply to finish before continuing in Cursor.";
const TITLE = "title";
const READ_ONLY_BAR = "section.readonly-bar";
const READ_ONLY_NOTE = ".readonly-note";
const PANEL = ".panel-card";
const HEADER_STATUS = ".panel-header";
const COMPOSER = "form.composer";
const CONTINUE_CHANNEL = "deskpet:continue-conversation";

test.describe("Continue in Cursor while another conversation replies", () => {
  test("with several sessions the button is enabled and restores only the conversation on screen", async ({ visual }) => {
    const page = await visual.openPanel(savedWhileAWorks());
    const bar = page.locator(READ_ONLY_BAR);
    const button = bar.getByRole("button", { name: CONTINUE });
    await expect(bar.getByText(STILL_RUNNING)).toBeVisible();
    await expect(button).toBeEnabled();
    await expect(button).not.toHaveAttribute(TITLE, WAIT_TITLE);
    await settle(page);
    await expectFullyVisible(button, CONTINUE);
    await expectInside(button, page.locator(PANEL), CONTINUE);

    await button.click();
    await restPointer(page);
    // One call, for the saved conversation: nothing stops, cancels or ends the working one.
    expect(await visual.actions()).toEqual([{ channel: CONTINUE_CHANNEL, payload: { id: SAVED_ID } }]);
  });

  test("a restore refused at capacity keeps the conversation read-only with main's reason on screen", async ({ visual }) => {
    const refusal = restoreCapacityMessage(SHIPPED_MAX_LIVE_SESSIONS);
    const refused = savedWhileAWorks({ available: true, state: "failed", reason: refusal, note: refusal });
    const page = await visual.openPanel({ ...refused, capacity: { used: SHIPPED_MAX_LIVE_SESSIONS, limit: SHIPPED_MAX_LIVE_SESSIONS } });
    const bar = page.locator(READ_ONLY_BAR);
    await expect(bar.locator(READ_ONLY_NOTE)).toHaveText(refusal);
    await expect(page.locator(HEADER_STATUS)).toContainText("Couldn't restore");
    // Once a slot is free the person can try again; nothing was started or ended meanwhile.
    await expect(bar.getByRole("button", { name: TRY_AGAIN })).toBeEnabled();
    await expect(page.locator(COMPOSER)).toHaveCount(0);
    expect(await visual.actions()).toEqual([]);
  });

  test("with one session the panel keeps today's wait while the reply runs", async ({ visual }) => {
    // Main says the only slot is busy: no Continue at all, and the reason is the note.
    const busy = savedWhileAWorks({ available: false, state: "unavailable", reason: RESUME_BUSY, note: RESUME_BUSY }, MAX_LIVE_SESSIONS);
    const page = await visual.openPanel(busy);
    const bar = page.locator(READ_ONLY_BAR);
    await expect(bar.locator(READ_ONLY_NOTE)).toHaveText(RESUME_BUSY);
    await expect(bar.getByRole("button", { name: CONTINUE })).toHaveCount(0);

    // A snapshot that still offers it while the reply runs: the panel's own gate holds.
    await visual.setSnapshot(savedWhileAWorks(RESTORABLE, MAX_LIVE_SESSIONS));
    const button = bar.getByRole("button", { name: CONTINUE });
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute(TITLE, WAIT_TITLE);
    expect(await visual.actions()).toEqual([]);
  });
});
