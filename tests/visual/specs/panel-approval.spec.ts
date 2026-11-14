import type { Page } from "@playwright/test";
import { pendingApproval } from "../fixtures/snapshots";
import { COMPACT_CAT, COMPACT_DISPLAY, expect, settle, test, type VisualApp } from "../support/app";
import {
  expectFocusRing,
  expectFullyVisible,
  expectInside,
  expectNoHorizontalOverflow,
  expectNoOverlap,
  expectWithinWidth,
  tabTo,
} from "../support/layout";

/*
 * Scenario C: Cursor asked to run a command and the card waits for Allow once or Deny.
 * The suite looks at the card. It never answers it: no test here clicks either button.
 */

async function expectApprovalCard(page: Page, visual: VisualApp): Promise<void> {
  const fixture = pendingApproval().approvals[0];
  const chat = page.locator(".chat");
  const card = page.getByRole("group", { name: "Run a command?" });
  const command = card.getByLabel("Command");
  const allow = card.getByRole("button", { name: "Allow once" });
  const deny = card.getByRole("button", { name: "Deny" });
  const hint = card.getByText("Typing below won't answer this");

  await expect(page.locator(".panel-header").getByRole("status")).toHaveText("Needs you · harbor-notes");
  await expect(card).toHaveCount(1);

  // The whole command is there, wrapped, with its hidden character shown as a marker.
  await expect(command).toHaveText(fixture.command.replace("\u00a0", "⟨U+00A0⟩"));
  await expect(command.locator(".permission-hidden")).toHaveText("⟨U+00A0⟩");
  const commandSizes = await command.evaluate((node) => ({
    scrollWidth: node.scrollWidth,
    clientWidth: node.clientWidth,
    scrollHeight: node.scrollHeight,
    clientHeight: node.clientHeight,
  }));
  expect(commandSizes.scrollWidth, "the command wraps instead of scrolling sideways").toBeLessThanOrEqual(commandSizes.clientWidth);
  expect(commandSizes.scrollHeight, "the command is shown whole, not behind a scrollbar").toBeLessThanOrEqual(commandSizes.clientHeight);
  await expect(card.locator(".permission-detail")).toHaveCount(fixture.details.length);
  await expect(card.getByText("Run the tide cache tests and write a coverage report")).toBeVisible();

  // Allow once arms itself after the card has been on screen in a focused window for a second.
  await expect(allow).toHaveAttribute("aria-disabled", "false");
  await expect(deny).toHaveAttribute("aria-disabled", "false");
  await settle(page);

  await expectWithinWidth(card, chat, "approval card");
  await expectNoHorizontalOverflow(page, [".panel-card", ".panel-scroll", ".chat", ".permission-card", ".permission-details", ".permission-actions", "form.composer"]);

  // Both answers can be seen and pressed, side by side, inside the card.
  await allow.scrollIntoViewIfNeeded();
  await settle(page);
  for (const [name, control] of [["Allow once", allow], ["Deny", deny], ["hint", hint]] as const) {
    await expectFullyVisible(control, name);
    await expectInside(control, card, name);
  }
  await expectNoOverlap([
    { name: "Allow once", locator: allow },
    { name: "Deny", locator: deny },
    { name: "hint", locator: hint },
  ]);
  await expectNoOverlap([
    { name: "conversation", locator: page.locator(".panel-scroll") },
    { name: "composer", locator: page.locator("form.composer") },
  ]);
  await expectFullyVisible(page.getByRole("textbox", { name: "Message" }), "composer");

  // Looking at the request answered nothing.
  expect(await visual.actions()).toEqual([]);
  expect((await visual.calls()).filter((call) => call.channel === "deskpet:answer-permission")).toEqual([]);
}

test.describe("permission request", () => {
  test("the card shows the whole command and both answers", async ({ visual }) => {
    const page = await visual.openPanel(pendingApproval());
    expect(visual.info().requested).toEqual({ width: 380, height: 560 });
    await expectApprovalCard(page, visual);
    await expect(page).toHaveScreenshot("panel-approval-day.png");

    // The top of the card: its title, where it runs, and the start of the command.
    await page.getByRole("group", { name: "Run a command?" }).evaluate((node) => node.scrollIntoView({ block: "start" }));
    await settle(page);
    await expectFullyVisible(page.getByRole("heading", { name: "Run a command?" }), "card title");
    await expect(page).toHaveScreenshot("panel-approval-command-day.png");
    expect(await visual.actions()).toEqual([]);
  });
});

test.describe("permission request, compact panel, night", () => {
  test.use({ theme: "dark" });

  test("at the panel's minimum height the answers stay reachable and keep their focus ring", async ({ visual }) => {
    const page = await visual.openPanel(pendingApproval(), { workArea: COMPACT_DISPLAY, cat: COMPACT_CAT });
    expect(visual.info().requested).toEqual({ width: 380, height: 420 });
    const card = page.getByRole("group", { name: "Run a command?" });
    const chat = page.locator(".chat");
    const heights = await card.evaluate((element) => ({
      card: element.getBoundingClientRect().height,
      viewport: element.closest(".chat")!.clientHeight,
    }));
    expect(heights.card, "approval is taller than the compact chat viewport").toBeGreaterThan(heights.viewport);
    await expect.poll(() => card.evaluate((element) => {
      const heading = element.querySelector("h3")!;
      const cardViewport = element.closest(".chat")!.getBoundingClientRect();
      const rect = heading.getBoundingClientRect();
      return rect.top >= cardViewport.top - 1 && rect.bottom <= cardViewport.bottom + 1;
    }), { message: "an oversized approval initially reveals the command heading, not its bottom" }).toBe(true);
    await expectApprovalCard(page, visual);

    // The keyboard reaches both answers from the composer (Shift+Tab); neither is pressed.
    const allow = card.getByRole("button", { name: "Allow once" });
    const deny = card.getByRole("button", { name: "Deny" });
    await expect(page.getByRole("textbox", { name: "Message" })).toBeFocused();
    await tabTo(page, deny, "Deny", { backward: true });
    await expectFocusRing(deny, "Deny");
    await tabTo(page, allow, "Allow once", { backward: true });
    await expectFocusRing(allow, "Allow once");
    await expectFullyVisible(allow, "Allow once");
    await page.keyboard.press("Tab");
    await expect(deny).toBeFocused();
    await expectFullyVisible(deny, "Deny");
    // Moving the focus inside the panel leaves Allow once ready.
    await expect(allow).toHaveAttribute("aria-disabled", "false");
    await settle(page);

    await expect(page).toHaveScreenshot("panel-approval-compact-night.png");
    expect(await visual.actions()).toEqual([]);
  });
});
