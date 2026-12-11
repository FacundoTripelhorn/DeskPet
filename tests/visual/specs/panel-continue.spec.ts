import { RESUME_MISSING_FOLDER, RESUME_WAITING } from "../../../src/app/controller-messages.mjs";
import { MAX_LIVE_SESSIONS, restoreCapacityMessage } from "../../../src/app/session-limits.mjs";
import { SAVED_ID, savedWhileAWorks } from "../fixtures/concurrent";
import { expect, settle, test } from "../support/app";
import { expectFullyVisible, expectInside, restPointer } from "../support/layout";

/*
 * Continue in Cursor on a saved conversation while another conversation replies. The button is
 * actionable and asks main to restore only the conversation on screen; main alone decides
 * capacity and the writer lock, and its refusal stays on screen. The reply never holds it back:
 * only main's own reason, or the restore already in flight, does. The harness answers every call
 * and changes nothing.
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
  test("the button is enabled and restores only the conversation on screen", async ({ visual }) => {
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
    const refusal = restoreCapacityMessage(MAX_LIVE_SESSIONS);
    const refused = savedWhileAWorks({ available: true, state: "failed", reason: refusal, note: refusal });
    const page = await visual.openPanel({ ...refused, capacity: { used: MAX_LIVE_SESSIONS, limit: MAX_LIVE_SESSIONS } });
    const bar = page.locator(READ_ONLY_BAR);
    await expect(bar.locator(READ_ONLY_NOTE)).toHaveText(refusal);
    await expect(page.locator(HEADER_STATUS)).toContainText("Couldn't restore");
    // Once a slot is free the person can try again; nothing was started or ended meanwhile.
    await expect(bar.getByRole("button", { name: TRY_AGAIN })).toBeEnabled();
    await expect(page.locator(COMPOSER)).toHaveCount(0);
    expect(await visual.actions()).toEqual([]);
  });

  test("only main's reason or the restore already in flight holds Continue back, never the reply", async ({ visual }) => {
    // Main says this conversation cannot be restored: no Continue at all, and the reason is the note.
    const page = await visual.openPanel(savedWhileAWorks({ available: false, state: "unavailable", reason: RESUME_MISSING_FOLDER, note: RESUME_MISSING_FOLDER }));
    const bar = page.locator(READ_ONLY_BAR);
    await expect(bar.locator(READ_ONLY_NOTE)).toHaveText(RESUME_MISSING_FOLDER);
    await expect(bar.getByRole("button", { name: CONTINUE })).toHaveCount(0);
    // Its restore already in flight: the restore's note replaces Continue, and nothing asks to wait for the reply.
    await visual.setSnapshot(savedWhileAWorks({ available: true, state: "resuming", reason: null, note: RESUME_WAITING }));
    await expect(bar.locator(".resume-waiting-note")).toHaveText(RESUME_WAITING);
    await expect(bar.getByRole("button", { name: CONTINUE })).toHaveCount(0);
    await expect(page.locator(`[${TITLE}="${WAIT_TITLE}"]`)).toHaveCount(0);
    // Restorable again while the reply still runs: actionable at once.
    await visual.setSnapshot(savedWhileAWorks());
    const button = bar.getByRole("button", { name: CONTINUE });
    await expect(button).toBeEnabled();
    expect(await visual.actions()).toEqual([]);
  });
});
