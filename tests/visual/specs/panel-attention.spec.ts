import type { Page } from "@playwright/test";
import {
  activeA,
  activeB,
  capacityRefusedDraft,
  CONVERSATION_B,
  CONVERSATION_C,
  draftWhileAWorks,
  severalNeedAttention,
  startFailedOnScreen,
  TITLE_B,
  TITLE_C,
} from "../fixtures/concurrent";
import { LiveStatus, type FixtureSnapshot, type LiveStatusValue } from "../fixtures/live-rows";
import { capacityMessage } from "../../../src/app/session-limits.mjs";
import { expect, settle, test } from "../support/app";
import { expectFullyVisible, expectInside, expectNoHorizontalOverflow, expectNoOverlap, restPointer } from "../support/layout";

/*
 * The notes under the panel header with concurrent conversations: the at-capacity note, the
 * attention strip for background conversations that failed, disconnected or could not start, and
 * the Couldn't start note with its Dismiss. As in panel-active-now, the harness answers every call
 * and changes nothing; the test publishes what main would. None of these controls ends, stops or
 * cancels anything: Open and Show only show a conversation or History.
 */

/** The notes under the header, by their class. */
const Strip = Object.freeze({
  CAPACITY: ".capacity-note",
  ATTENTION: ".attention-strip",
  START_FAILED: ".start-failed-note",
});
/** The polite live regions the notes sit in, always mounted. */
const LiveRegion = Object.freeze({ CAPACITY: ".capacity-live", ATTENTION: ".attention-live" });
const ARIA_LIVE = "aria-live";
const POLITE = "polite";
/** 6.14's unread strip, which shares the class the attention strip reuses. */
const UNREAD_ONLY = ".unread-strip:not(.attention-strip)";
const CHAT = ".chat";
const PANEL = ".panel-card";
const HEADER = ".panel-header";
const OPEN_B = `Open “${TITLE_B}”`;
const OPEN_C = `Open “${TITLE_C}”`;
const SHOW_ACTIVE_NOW = "Show Active now in History";
const DISMISS_C = `Dismiss “${TITLE_C}” and its unsent text`;

/** B on screen with the given status, A working behind it. */
function bOnScreen(status: LiveStatusValue): FixtureSnapshot {
  const base = activeB();
  return { ...base, live: base.live.map((row) => (row.conversationId === CONVERSATION_B ? { ...row, status } : row)) };
}

/** The strip's one line and its action stay whole inside the panel, clear of the header. */
async function expectStripLayout(page: Page, strip: string, action: string): Promise<void> {
  await settle(page);
  const button = page.locator(strip).getByRole("button", { name: action });
  await expectFullyVisible(button, action);
  await expectInside(page.locator(strip), page.locator(PANEL), strip);
  await expectNoOverlap([
    { name: "header", locator: page.locator(HEADER) },
    { name: strip, locator: page.locator(strip) },
  ]);
  await expectNoHorizontalOverflow(page, [PANEL, HEADER, strip]);
}

test.describe("At capacity", () => {
  test("a refused draft keeps its text, says how many sessions run, and Show opens Active now without ending anything", async ({ visual }) => {
    const page = await visual.openPanel(capacityRefusedDraft());
    const composer = page.getByRole("textbox", { name: "Message" });
    await composer.fill("Plan the harbour tide alerts");
    const note = page.locator(Strip.CAPACITY);
    await expect(note).toHaveText(/2 of 2 Cursor sessions are running\. End one in History to start this conversation\./);
    await expect(page.locator(LiveRegion.CAPACITY)).toHaveAttribute(ARIA_LIVE, POLITE);
    // The note explains the refusal; the error row does not repeat it.
    await expect(page.getByText(capacityMessage(2))).toHaveCount(0);
    await expectStripLayout(page, Strip.CAPACITY, SHOW_ACTIVE_NOW);
    await expect(page).toHaveScreenshot("panel-attention-capacity-day.png");

    await note.getByRole("button", { name: SHOW_ACTIVE_NOW }).click();
    await restPointer(page);
    await expect(page.getByRole("region", { name: "Active now" })).toBeVisible();
    expect(await visual.actions()).toEqual([]);

    await page.getByRole("region", { name: "Conversation history" }).getByRole("button", { name: "Back", exact: true }).click();
    await expect(composer).toHaveValue("Plan the harbour tide alerts");
  });

  test("goes once a slot is free, even with the draft still on screen", async ({ visual }) => {
    const page = await visual.openPanel(capacityRefusedDraft());
    await expect(page.locator(Strip.CAPACITY)).toBeVisible();
    await visual.setSnapshot({ ...capacityRefusedDraft(), capacity: { used: 1, limit: 2 }, live: draftWhileAWorks().live });
    await expect(page.locator(Strip.CAPACITY)).toHaveCount(0);
    expect(await visual.actions()).toEqual([]);
  });
});

test.describe("Attention elsewhere", () => {
  for (const [status, word] of [[LiveStatus.FAILED, "Failed"], [LiveStatus.DISCONNECTED, "Disconnected"]] as const) {
    test(`one ${word} background conversation is named by title and folder, and Open only shows it`, async ({ visual }) => {
      const page = await visual.openPanel(activeA({ bStatus: status }));
      const strip = page.locator(Strip.ATTENTION);
      await expect(strip).toHaveText(new RegExp(`^${word} · ${TITLE_B} · ferry-timetable`));
      await expect(page.locator(LiveRegion.ATTENTION)).toHaveAttribute(ARIA_LIVE, POLITE);
      // B's transcript stays in B.
      await expect(page.getByText("Sunday 07:40")).toHaveCount(0);
      // Not unread, so the unread strip has nothing to say.
      await expect(page.locator(UNREAD_ONLY)).toHaveCount(0);
      await expectStripLayout(page, Strip.ATTENTION, OPEN_B);
      if (status === LiveStatus.FAILED) await expect(page).toHaveScreenshot("panel-attention-one-day.png");

      await strip.getByRole("button", { name: OPEN_B }).click();
      expect(await visual.actions()).toEqual([{ channel: "deskpet:select-conversation", payload: { id: CONVERSATION_B } }]);

      // On screen it is no longer elsewhere; once seen, it is not announced again when A comes back.
      await visual.setSnapshot(bOnScreen(status));
      await expect(strip).toHaveCount(0);
      await visual.setSnapshot(activeA({ bStatus: status }));
      await expect(page.locator(CHAT)).toContainText("I am adding the sorted cache now");
      await expect(strip).toHaveCount(0);
      expect(await visual.actions()).toHaveLength(1);
    });
  }

  test("several are counted, and Show opens History without showing or ending any of them", async ({ visual }) => {
    const page = await visual.openPanel(severalNeedAttention());
    const strip = page.locator(Strip.ATTENTION);
    await expect(strip).toHaveText(/^2 conversations need attention/);
    await expect(strip).not.toContainText("ferry-timetable");
    await expectStripLayout(page, Strip.ATTENTION, "Show");
    await expect(page).toHaveScreenshot("panel-attention-several-day.png");

    await strip.getByRole("button", { name: "Show" }).click();
    await restPointer(page);
    const group = page.getByRole("region", { name: "Active now" });
    await expect(group).toContainText("Failed");
    await expect(group).toContainText("Disconnected");
    expect(await visual.actions()).toEqual([]);
  });
});

test.describe("Couldn't start", () => {
  test("the shown conversation offers Dismiss, which sends only its id and drops its unsent text", async ({ visual }) => {
    const page = await visual.openPanel(startFailedOnScreen());
    const composer = page.getByRole("textbox", { name: "Message" });
    await composer.fill("Sketch the harbour tide alerts for the north pier");
    const note = page.locator(Strip.START_FAILED);
    await expect(note).toContainText("Couldn't start · Send again to retry, or dismiss it and its unsent text.");
    // It is on screen, so it is not also announced as elsewhere.
    await expect(page.locator(Strip.ATTENTION)).toHaveCount(0);
    const dismiss = note.getByRole("button", { name: DISMISS_C });
    await expectStripLayout(page, Strip.START_FAILED, DISMISS_C);
    await expect(page).toHaveScreenshot("panel-attention-start-failed-day.png");

    await dismiss.click();
    expect(await visual.actions()).toEqual([{ channel: "deskpet:dismiss-failed-start", payload: { conversationId: CONVERSATION_C } }]);
    await expect(composer).toHaveValue("");

    // Main focuses a fresh draft; A keeps working, untouched.
    await visual.setSnapshot(draftWhileAWorks());
    await expect(note).toHaveCount(0);
    expect(await visual.actions()).toHaveLength(1);
  });

  test("a Couldn't start conversation in the background is named in the strip, with Open and no Dismiss", async ({ visual }) => {
    const failed = startFailedOnScreen();
    const page = await visual.openPanel({
      ...activeA(),
      capacity: { used: 1, limit: 2 },
      live: [activeA().live[0], { ...failed.live[1], focused: false }],
      unread: { total: 0, conversations: [] },
    });
    const strip = page.locator(Strip.ATTENTION);
    await expect(strip).toHaveText(new RegExp(`^Couldn't start · ${TITLE_C} · harbour-alerts`));
    await expect(page.getByRole("button", { name: /^Dismiss/ })).toHaveCount(0);
    await strip.getByRole("button", { name: OPEN_C }).click();
    expect(await visual.actions()).toEqual([{ channel: "deskpet:select-conversation", payload: { id: CONVERSATION_C } }]);
  });
});
