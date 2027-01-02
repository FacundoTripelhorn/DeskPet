import type { Page } from "@playwright/test";
import {
  activeA,
  activeB,
  CONVERSATION_A,
  CONVERSATION_B,
  draftWhileAWorks,
  SESSION_A,
} from "../fixtures/concurrent";
import { LiveStatus } from "../fixtures/live-rows";
import { expect, settle, test, type VisualApp } from "../support/app";
import {
  expectFullyVisible,
  expectInside,
  expectNoHorizontalOverflow,
  expectNoOverlap,
  expectWithinWidth,
  restPointer,
} from "../support/layout";

/*
 * Active now in the real panel, with two concurrent project conversations.
 *
 * The harness answers every call and changes nothing, so each test plays main's part: after the
 * panel asks to show a conversation, the test publishes the snapshot main would publish with that
 * conversation focused. Each screenshot is taken after its layout has been measured.
 */

async function openHistory(page: Page) {
  await page.getByRole("button", { name: "History", exact: true }).click();
  await restPointer(page);
  const history = page.getByRole("region", { name: "Conversation history" });
  await expect(history).toBeVisible();
  return history;
}

function activeNow(page: Page) {
  return page.getByRole("region", { name: "Active now" });
}

/** Calls that would change something in the app, by channel. */
async function actionChannels(visual: VisualApp) {
  return (await visual.actions()).map((call) => call.channel);
}

test.describe("Active now", () => {
  test("lists both projects with truthful statuses and capacity, and switching A → B → A keeps each conversation's own messages and draft", async ({ visual }) => {
    const page = await visual.openPanel(activeA());
    const composer = page.getByRole("textbox", { name: "Message" });
    const chat = page.locator(".chat");
    await expect(chat).toContainText("I am adding the sorted cache now");

    // An unsent thought for A.
    await composer.fill("Also check the station ids in A");

    // History: the Active now group sits above every saved conversation.
    const history = await openHistory(page);
    const group = activeNow(page);
    await expect(group).toBeVisible();
    const rows = group.getByRole("listitem");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("Tide table cache feels slow");
    await expect(rows.nth(0)).toContainText("Working");
    await expect(rows.nth(0)).toContainText("Project: harbor-notes");
    await expect(rows.nth(0)).toContainText("1 queued");
    await expect(rows.nth(0)).toContainText("On screen");
    await expect(rows.nth(0).getByRole("button", { name: /^Tide table cache feels slow/ })).toHaveAttribute("aria-current", "true");
    await expect(rows.nth(1)).toContainText("Draft the spring ferry release notes");
    await expect(rows.nth(1)).toContainText("Completed");
    await expect(rows.nth(1)).toContainText("Project: ferry-timetable");
    await expect(rows.nth(1)).toContainText("New reply");
    const capacity = group.getByRole("img", { name: "2 of 2 Cursor sessions running" });
    await expect(capacity).toHaveText("2/2 running");
    await settle(page);

    // Layout: the group, its chip and its rows stay inside History; nothing overlaps or sticks out.
    const heading = group.getByRole("heading", { name: "Active now" });
    await expectFullyVisible(heading, "Active now heading");
    await expectFullyVisible(capacity, "capacity chip");
    await expectNoOverlap([{ name: "heading", locator: heading }, { name: "capacity", locator: capacity }]);
    await expectInside(group, history, "Active now");
    await expectWithinWidth(rows, history, "Active now rows");
    await expectWithinWidth(group.locator(".history-meta > *"), history, "row status and chips");
    for (const index of [0, 1]) {
      const end = rows.nth(index).getByRole("button", { name: /^End session for/ });
      await end.scrollIntoViewIfNeeded();
      await expectFullyVisible(end, `End session… on row ${index + 1}`);
      await expectInside(end, rows.nth(index), "End session…");
    }
    await expectNoHorizontalOverflow(page, [".panel-card", "#history", ".active-now", ".active-now-list", ".active-row", ".history-meta"]);
    // No Stop in History: stopping happens in that conversation's own composer.
    await expect(history.getByRole("button", { name: /Stop|Cancel current reply/ })).toHaveCount(0);
    await expect(page).toHaveScreenshot("panel-active-now-day.png");

    // → B. The panel only asks main to show it.
    await rows.nth(1).getByRole("button", { name: /^Draft the spring ferry release notes/ }).click();
    await expect(history).toHaveCount(0);
    expect(await visual.actions()).toEqual([{ channel: "deskpet:select-conversation", payload: { id: CONVERSATION_B } }]);
    await visual.setSnapshot(activeB());
    await expect(chat).toContainText("Sunday 07:40");
    await expect(chat).not.toContainText("I am adding the sorted cache now");
    await expect(page.getByRole("status").filter({ hasText: "ferry-timetable" }).first()).toBeVisible();
    // B's composer is its own: A's draft is not here, and there is no Stop for B.
    await expect(composer).toHaveValue("");
    await expect(page.getByRole("button", { name: "Cancel current reply" })).toHaveCount(0);
    await composer.fill("Add the new Saturday sailing too");

    // → A, which kept working: its newer text, its queue, its Stop and its draft come back.
    await openHistory(page);
    await activeNow(page).getByRole("listitem").nth(0).getByRole("button", { name: /^Tide table cache feels slow/ }).click();
    await visual.setSnapshot(activeA({ extraA: "The stored table now matches a fresh sort for every station." }));
    await expect(chat).toContainText("matches a fresh sort for every station");
    await expect(chat).not.toContainText("Sunday 07:40");
    await expect(composer).toHaveValue("Also check the station ids in A");
    await expect(page.getByRole("button", { name: "Cancel current reply" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Remove queued message" })).toBeVisible();

    // → B again: B's draft is still B's.
    await openHistory(page);
    await activeNow(page).getByRole("listitem").nth(1).getByRole("button", { name: /^Draft the spring ferry release notes/ }).click();
    await visual.setSnapshot(activeB());
    await expect(composer).toHaveValue("Add the new Saturday sailing too");

    // Switching asked main only to show conversations: nothing was sent, stopped, ended or removed.
    expect(await actionChannels(visual)).toEqual([
      "deskpet:select-conversation",
      "deskpet:select-conversation",
      "deskpet:select-conversation",
    ]);
    expect((await visual.actions()).map((call) => call.payload)).toEqual([
      { id: CONVERSATION_B },
      { id: CONVERSATION_A },
      { id: CONVERSATION_B },
    ]);
  });

  test("a draft with one conversation working behind it shows 1/2 and opens A without touching it", async ({ visual }) => {
    const page = await visual.openPanel(draftWhileAWorks());
    await openHistory(page);
    const group = activeNow(page);
    await expect(group.getByRole("img", { name: "1 of 2 Cursor sessions running" })).toHaveText("1/2 running");
    const rows = group.getByRole("listitem");
    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0)).toContainText("Working");
    await expect(rows.nth(0)).not.toContainText("On screen");
    await rows.nth(0).getByRole("button", { name: /^Tide table cache feels slow/ }).click();
    expect(await visual.actions()).toEqual([{ channel: "deskpet:select-conversation", payload: { id: CONVERSATION_A } }]);
  });

  test("only the shown conversation live: no Active now group, History as before", async ({ visual }) => {
    const single = activeB();
    const page = await visual.openPanel({ ...single, live: single.live.filter((row) => row.focused), capacity: { used: 1, limit: 2 } });
    await openHistory(page);
    await expect(activeNow(page)).toHaveCount(0);
    await expect(page.locator(".capacity-chip")).toHaveCount(0);
    expect(await visual.actions()).toEqual([]);
  });
});

/** The running confirmation over A's streaming reply: the chat rests on its newest text, every control is whole. */
async function expectRunningConfirmLayout(page: Page): Promise<void> {
  const chat = page.locator(".chat");
  await expect.poll(() => chat.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop),
    { message: "the panel follows the running reply" }).toBeLessThanOrEqual(1);
  await settle(page);
  const confirm = page.getByRole("group", { name: "Confirm end session" });
  const stopAndEnd = confirm.getByRole("button", { name: "Stop and end" });
  const keep = confirm.getByRole("button", { name: "Keep" });
  await expect(keep).toBeFocused();
  for (const [name, control] of [["Stop and end", stopAndEnd], ["Keep", keep]] as const) {
    await expectFullyVisible(control, name);
    await expectInside(control, page.locator("form.composer"), name);
  }
  await expectNoOverlap([{ name: "Stop and end", locator: stopAndEnd }, { name: "Keep", locator: keep }]);
  await expectNoHorizontalOverflow(page, [".panel-card", "form.composer", ".end-session-confirm"]);
}

test.describe("End session", () => {
  test("is focus-first, names the conversation, and Keep sends nothing", async ({ visual }) => {
    const page = await visual.openPanel(activeA());
    await openHistory(page);
    await activeNow(page).getByRole("button", { name: "End session for “Draft the spring ferry release notes”…" }).click();
    await restPointer(page);
    // First only a request to show B; nothing is ended before the person sees it.
    expect(await visual.actions()).toEqual([{ channel: "deskpet:select-conversation", payload: { id: CONVERSATION_B } }]);
    await expect(page.getByRole("group", { name: "Confirm end session" })).toHaveCount(0);

    await visual.setSnapshot(activeB());
    const confirm = page.getByRole("group", { name: "Confirm end session" });
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText("End the Cursor session for Draft the spring ferry release notes · ferry-timetable? Local History is kept.");
    const end = confirm.getByRole("button", { name: "End session" });
    const keep = confirm.getByRole("button", { name: "Keep" });
    await expect(keep).toBeFocused();
    await settle(page);
    for (const [name, control] of [["End session", end], ["Keep", keep]] as const) {
      await expectFullyVisible(control, name);
      await expectInside(control, page.locator("form.composer"), name);
    }
    await expectNoOverlap([
      { name: "End session", locator: end },
      { name: "Keep", locator: keep },
      { name: "Send", locator: page.getByRole("button", { name: "Send", exact: true }) },
    ]);
    await expectNoHorizontalOverflow(page, [".panel-card", "form.composer", ".end-session-confirm"]);
    await expect(page).toHaveScreenshot("panel-end-session-idle-day.png");

    await keep.click();
    await expect(confirm).toHaveCount(0);
    expect(await actionChannels(visual)).toEqual(["deskpet:select-conversation"]);
  });

  test("on the working conversation it says the reply stops, sends its runtime instance, and closes when the state changes", async ({ visual }) => {
    const page = await visual.openPanel(activeA());
    await openHistory(page);
    await activeNow(page).getByRole("button", { name: "End session for “Tide table cache feels slow”…" }).click();
    await restPointer(page);
    // A is already on screen: no navigation, the confirmation opens over it.
    const confirm = page.getByRole("group", { name: "Confirm end session" });
    await expect(confirm).toContainText("Tide table cache feels slow · harbor-notes is working. Stop the reply and end this Cursor session?");
    expect(await visual.actions()).toEqual([]);
    await expectRunningConfirmLayout(page);
    await expect(page).toHaveScreenshot("panel-end-session-working-day.png");

    // The reply finishes underneath: what was confirmed no longer matches, so it closes, sending nothing.
    await visual.setSnapshot({ ...activeA(), phase: "completed", pet: "completed" });
    await expect(confirm).toHaveCount(0);
    expect(await visual.actions()).toEqual([]);

    // Asked again while working, then confirmed.
    await visual.setSnapshot(activeA());
    await openHistory(page);
    await activeNow(page).getByRole("button", { name: "End session for “Tide table cache feels slow”…" }).click();
    await confirm.getByRole("button", { name: "Stop and end" }).click();
    await expect(confirm).toHaveCount(0);
    expect(await visual.actions()).toEqual([{
      channel: "deskpet:end-session",
      payload: { conversationId: CONVERSATION_A, sessionId: SESSION_A, stopRunning: true },
    }]);
  });

  test("Escape closes the confirmation without ending anything or closing the panel", async ({ visual }) => {
    const page = await visual.openPanel(activeA());
    await openHistory(page);
    await activeNow(page).getByRole("button", { name: "End session for “Tide table cache feels slow”…" }).click();
    const confirm = page.getByRole("group", { name: "Confirm end session" });
    await expect(confirm).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Message" })).toBeFocused();
    expect(await visual.actions()).toEqual([]);
  });
});

test.describe("Needs you elsewhere", () => {
  test("a background conversation waiting for an answer shows a strip that opens it, never its card", async ({ visual }) => {
    const page = await visual.openPanel(activeA({ bStatus: LiveStatus.NEEDS_YOU }));
    const strip = page.locator(".needs-you-strip");
    await expect(strip).toContainText("Needs you · Cursor is waiting for an answer in ferry-timetable");
    // B's approval is not A's: no card can be answered from here.
    await expect(page.locator(".permission-card")).toHaveCount(0);
    await settle(page);
    const review = strip.getByRole("button", { name: "Review “Draft the spring ferry release notes”" });
    await expectFullyVisible(review, "Review");
    await expectNoHorizontalOverflow(page, [".panel-card", ".needs-you-strip"]);
    await review.click();
    expect(await visual.actions()).toEqual([{ channel: "deskpet:select-conversation", payload: { id: CONVERSATION_B } }]);
  });
});
