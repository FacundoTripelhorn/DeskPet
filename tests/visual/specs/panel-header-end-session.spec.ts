import type { Page } from "@playwright/test";
import {
  activeA,
  activeAWithHistory,
  activeB,
  CONVERSATION_A,
  CONVERSATION_B,
  draftWhileAWorks,
  SESSION_A,
} from "../fixtures/concurrent";
import { LiveStatus } from "../fixtures/live-rows";
import { workingConversation } from "../fixtures/snapshots";
import { MAX_LIVE_SESSIONS } from "../../../src/app/session-limits.mjs";
import { expect, settle, test } from "../support/app";
import { expectFullyVisible, expectInside, expectNoHorizontalOverflow, expectNoOverlap, restPointer } from "../support/layout";

/*
 * The panel header's End session…, the composer's New chat during a reply, and History's list
 * beside Active now, with two concurrent project conversations. As in panel-active-now, the
 * harness answers every call and changes nothing; the test publishes what main would.
 */

function menuButton(page: Page) {
  return page.locator(".panel-header").getByRole("button", { name: "Conversation actions" });
}

async function openHistory(page: Page) {
  await page.getByRole("button", { name: "History", exact: true }).click();
  await restPointer(page);
  return page.getByRole("region", { name: "Conversation history" });
}

test.describe("End session in the panel header", () => {
  test("a menu button opens End session…, Esc returns to it, and the item asks before ending the shown runtime", async ({ visual }) => {
    const page = await visual.openPanel(activeA());
    const header = page.locator(".panel-header");
    const trigger = menuButton(page);
    await expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");

    await trigger.click();
    await restPointer(page);
    const menu = page.getByRole("menu", { name: "Conversation actions" });
    const item = menu.getByRole("menuitem", { name: "End session…" });
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(item).toBeFocused();
    await settle(page);
    // Layout: the header keeps every control whole, and the menu stays inside the panel.
    await expectNoOverlap([
      { name: "title", locator: page.locator(".panel-title") },
      { name: "Conversation actions", locator: trigger },
      { name: "History", locator: page.getByRole("button", { name: "History", exact: true }) },
      { name: "Settings", locator: page.getByRole("button", { name: "Settings and diagnostics" }) },
      { name: "Close", locator: page.getByRole("button", { name: "Close panel" }) },
    ]);
    await expectFullyVisible(item, "End session…");
    await expectInside(menu, page.locator(".panel-card"), "the header menu");
    await expectNoHorizontalOverflow(page, [".panel-card", ".panel-header", ".session-menu"]);
    // Stop stays in the composer, apart from End session.
    await expect(header.getByRole("button", { name: "Cancel current reply" })).toHaveCount(0);
    await expect(page.locator("form.composer").getByRole("button", { name: "Cancel current reply" })).toBeVisible();
    await expect(page).toHaveScreenshot("panel-header-menu-day.png");

    // Esc closes the menu, not the panel, and focus goes back to its button.
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(await visual.actions()).toEqual([]);

    // From the keyboard: ArrowDown opens it on the item, Enter asks.
    await page.keyboard.press("ArrowDown");
    await expect(item).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(menu).toHaveCount(0);
    const confirm = page.getByRole("group", { name: "Confirm end session" });
    await expect(confirm).toContainText("Tide table cache feels slow · harbor-notes is working. Stop the reply and end this Cursor session?");
    await expect(confirm.getByRole("button", { name: "Keep" })).toBeFocused();
    await expect(header.getByRole("group", { name: "Confirm end session" })).toHaveCount(0);
    expect(await visual.actions()).toEqual([]);

    // The reply finishes underneath: the confirmation no longer matches, so it closes, sending nothing.
    await visual.setSnapshot({ ...activeA(), phase: "completed", pet: "completed" });
    await expect(confirm).toHaveCount(0);

    // Asked again while working, then confirmed: the shown conversation and runtime only.
    await visual.setSnapshot(activeA());
    await trigger.click();
    await page.getByRole("menuitem", { name: "End session…" }).click();
    await confirm.getByRole("button", { name: "Stop and end" }).click();
    expect(await visual.actions()).toEqual([{
      channel: "deskpet:end-session",
      payload: { conversationId: CONVERSATION_A, sessionId: SESSION_A, stopRunning: true },
    }]);
  });

  test("from History the menu closes History and asks over the conversation on screen", async ({ visual }) => {
    const page = await visual.openPanel(activeB());
    const history = await openHistory(page);
    await expect(history).toBeVisible();
    await menuButton(page).click();
    await page.getByRole("menuitem", { name: "End session…" }).click();
    await expect(history).toHaveCount(0);
    const confirm = page.getByRole("group", { name: "Confirm end session" });
    await expect(confirm).toContainText("End the Cursor session for Draft the spring ferry release notes · ferry-timetable? Local History is kept.");
    await confirm.getByRole("button", { name: "Keep" }).click();
    await expect(confirm).toHaveCount(0);
    expect(await visual.actions()).toEqual([]);
  });

  test("there is no menu without a session to end, and a working conversation has one", async ({ visual }) => {
    const page = await visual.openPanel(draftWhileAWorks());
    await expect(menuButton(page)).toHaveCount(0);
    const starting = activeA();
    await visual.setSnapshot({ ...starting, live: starting.live.map((row) => (row.focused ? { ...row, status: LiveStatus.STARTING } : row)) });
    await expect(menuButton(page)).toHaveCount(0);
    await visual.setSnapshot(workingConversation());
    await expect(page.getByRole("button", { name: "Cancel current reply" })).toBeVisible();
    await expect(menuButton(page)).toBeVisible();
    await visual.setSnapshot(activeA());
    await expect(menuButton(page)).toBeVisible();
    expect(await visual.actions()).toEqual([]);
  });
});

test.describe("New chat during a reply", () => {
  test("it opens a draft without asking, and stays available while the only live conversation replies", async ({ visual }) => {
    const page = await visual.openPanel(activeA());
    const newChat = page.locator(".composer-meta").getByRole("button", { name: "New chat" });
    await expect(page.getByRole("button", { name: "Cancel current reply" })).toBeVisible();
    await expect(newChat).toBeEnabled();
    await newChat.click();
    await expect(page.locator(".confirm-row")).toHaveCount(0);
    expect(await visual.actions()).toEqual([{ channel: "deskpet:new-conversation", payload: null }]);

    // The only live conversation is replying: a draft still opens beside it, with no confirmation.
    await visual.setSnapshot(workingConversation());
    await expect(newChat).toBeEnabled();
    await newChat.click();
    await expect(page.locator(".confirm-row")).toHaveCount(0);
    expect(await visual.actions()).toEqual([
      { channel: "deskpet:new-conversation", payload: null },
      { channel: "deskpet:new-conversation", payload: null },
    ]);
  });
});

test.describe("History beside Active now", () => {
  test("a live conversation in Active now is not repeated below it, under Other conversations", async ({ visual }) => {
    const page = await visual.openPanel(activeAWithHistory());
    const history = await openHistory(page);
    await expect(history.getByRole("heading", { name: "Other conversations" })).toBeVisible();
    await expect(history.getByRole("heading", { name: "All conversations" })).toHaveCount(0);
    const others = history.locator(".history-list").last().getByRole("listitem");
    await expect(others).toHaveCount(1);
    await expect(others.nth(0)).toContainText("Why does the lighthouse log rotate at noon?");
    for (const title of ["Tide table cache feels slow", "Draft the spring ferry release notes"]) {
      await expect(history.getByRole("button", { name: new RegExp(`^${title}`) })).toHaveCount(1);
    }
    await settle(page);
    await expectNoHorizontalOverflow(page, [".panel-card", "#history", ".history-list"]);
    await expect(page).toHaveScreenshot("panel-active-now-others-day.png");
    expect(await visual.actions()).toEqual([]);
  });

  test("with only the shown conversation live, its ordinary row stays, with Rename", async ({ visual }) => {
    const base = activeAWithHistory();
    const page = await visual.openPanel({
      ...base,
      capacity: { used: 1, limit: MAX_LIVE_SESSIONS },
      live: base.live.filter((row) => row.focused),
      history: { ...base.history, items: base.history.items.filter((entry) => entry.id !== CONVERSATION_B) },
    });
    const history = await openHistory(page);
    await expect(page.getByRole("region", { name: "Active now" })).toHaveCount(0);
    await expect(history.getByRole("heading", { name: "Other conversations" })).toHaveCount(0);
    const rows = history.getByRole("listitem");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("Tide table cache feels slow");
    await expect(rows.nth(0).getByRole("button", { name: "Rename" })).toBeVisible();
    expect(await visual.actions()).toEqual([]);
  });
});
