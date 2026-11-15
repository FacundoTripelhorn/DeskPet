import type { Page } from "@playwright/test";
import { pendingApproval, workingConversation } from "../fixtures/snapshots";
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

test.describe("permission and streaming follow regressions (Issue #61)", () => {
  test("a compact approval stays visible above a long queued follow-up", async ({ visual }) => {
    const before = workingConversation();
    const base = pendingApproval();
    const queued = before.messages.find((message) => message.status === "queued");
    if (!queued) throw new Error("working fixture needs a queued message");

    // A permission request belongs immediately after the streaming reply, while a
    // long queued user message renders below it and could hide it at scroll-bottom.
    const waiting = {
      ...base,
      approvals: [{ ...base.approvals[0], command: "echo fixture", details: [] }],
      messages: [...base.messages, { ...queued, content: queued.content.repeat(35) }],
      queued: 1,
      queueNote: "Waiting to send. Mid-turn steering is not available.",
    };
    const page = await visual.openPanel(before);
    const chat = page.locator(".chat");
    await expect.poll(() => chat.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop),
      { message: "the reader follows before permission is requested" }).toBeLessThanOrEqual(1);

    await visual.setSnapshot(waiting);
    const card = page.getByRole("group", { name: "Run a command?" });
    await expect(card).toHaveCount(1);
    const heights = await card.evaluate((node) => ({
      card: node.getBoundingClientRect().height,
      viewport: node.closest(".chat")!.clientHeight,
    }));
    expect(heights.card, "the approval fits in the viewport").toBeLessThanOrEqual(heights.viewport);
    await settle(page);
    await expectFullyVisible(card, "compact approval ahead of a queued message");

    const atBottom = await card.evaluate((node) => {
      const viewport = node.closest(".chat")!;
      const remaining = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
      return {
        remaining,
        cardTopIfFollowing: node.getBoundingClientRect().top - remaining,
        viewportTop: viewport.getBoundingClientRect().top,
      };
    });
    expect(atBottom.remaining, "the queued message extends below the approval").toBeGreaterThan(48);
    expect(atBottom.cardTopIfFollowing, "bottom-following would hide the approval")
      .toBeLessThan(atBottom.viewportTop);

    // Answering/removing the request without any manual scrolling resumes the prior
    // follow intent; no command is executed by this fixture-only interaction.
    await visual.setSnapshot({ ...waiting, approvals: [], needsYou: { count: 0, desktop: false } });
    await expect(card).toHaveCount(0);
    await expect.poll(() => chat.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop),
      { message: "following resumes after the compact approval disappears" }).toBeLessThanOrEqual(1);
    expect((await visual.calls()).filter((call) => call.channel === "deskpet:answer-permission")).toEqual([]);
  });

  test("a newly revealed oversized approval supersedes focus on an old Copy button", async ({ visual }) => {
    const page = await visual.openPanel(workingConversation(), { workArea: COMPACT_DISPLAY, cat: COMPACT_CAT });
    const copy = page.locator(".bubble-streaming button.copy");
    await copy.focus();
    await expect(copy).toBeFocused();

    await visual.setSnapshot(pendingApproval());
    const card = page.getByRole("group", { name: "Run a command?" });
    const heading = card.getByRole("heading", { name: "Run a command?" });
    await expect(card).toHaveCount(1);
    await expect.poll(() => heading.evaluate((node) => {
      const viewport = node.closest(".chat")!.getBoundingClientRect();
      const rect = node.getBoundingClientRect();
      return rect.top >= viewport.top - 1 && rect.bottom <= viewport.bottom + 1;
    }), { message: "the new permission command stays in view despite previous transcript focus" }).toBe(true);
    await settle(page);
    await expectFullyVisible(heading, "new approval heading");
    expect((await visual.calls()).filter((call) => call.channel === "deskpet:answer-permission")).toEqual([]);
  });

  for (const decision of ["Allow once", "Deny"] as const) {
    test(`focusing ${decision} does not stop following when an answered approval disappears`, async ({ visual }) => {
      const original = pendingApproval();
      const short = {
        ...original,
        approvals: [{ ...original.approvals[0], command: "echo fixture", details: [] }],
      };
      const page = await visual.openPanel(short);
      const chat = page.locator(".chat");
      const card = page.getByRole("group", { name: "Run a command?" });
      const heights = await card.evaluate((node) => ({
        card: node.getBoundingClientRect().height,
        viewport: node.closest(".chat")!.clientHeight,
      }));
      expect(heights.card, "the card fits, so it does not suspend following").toBeLessThanOrEqual(heights.viewport);
      const button = card.getByRole("button", { name: decision });
      await button.focus();
      if (decision === "Allow once") await expect(button).toHaveAttribute("aria-disabled", "false");
      // Actual keyboard activation. With this button focused, Space must not be treated
      // as a manual scroll gesture and must not invalidate follow-to-bottom.
      await page.keyboard.press("Space");
      await expect.poll(async () => (await visual.calls()).filter((call) => call.channel === "deskpet:answer-permission").length)
        .toBe(1);

      const updated = {
        ...short,
        approvals: [],
        needsYou: { count: 0, desktop: false },
        messages: short.messages.map((message) => message.status === "streaming"
          ? { ...message, steps: [...(message.steps ?? []), ...Array.from({ length: 6 }, (_, index) => ({
            id: `late-approval-step-${index}`, title: `Streaming continues after permission ${index}`,
            kind: "read" as const, status: "completed" as const,
          }))] }
          : message),
      };
      await visual.setSnapshot(updated);
      await expect(card).toHaveCount(0);
      await expect.poll(() => chat.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop),
        { message: "streaming still follows after the focused permission button disappears" }).toBeLessThanOrEqual(1);
      const permissionCalls = (await visual.calls()).filter((call) => call.channel === "deskpet:answer-permission");
      expect(permissionCalls).toHaveLength(1);
      expect(permissionCalls[0].payload).toMatchObject({ decision: decision === "Deny" ? "deny" : "allow" });
    });
  }

  test("answering an oversized approval restores prior following unless the user scrolled away", async ({ visual }) => {
    const original = pendingApproval();
    const page = await visual.openPanel(original, { workArea: COMPACT_DISPLAY, cat: COMPACT_CAT });
    const chat = page.locator(".chat");
    const card = page.getByRole("group", { name: "Run a command?" });
    await expect(card).toHaveCount(1);
    const deny = card.getByRole("button", { name: "Deny" });
    await deny.focus();
    await page.keyboard.press("Space");
    await expect.poll(async () => (await visual.calls()).filter((call) => call.channel === "deskpet:answer-permission").length)
      .toBe(1);
    const updated = {
      ...original,
      approvals: [],
      needsYou: { count: 0, desktop: false },
      messages: original.messages.map((message) => message.status === "streaming"
        ? { ...message, steps: [...(message.steps ?? []), ...Array.from({ length: 5 }, (_, index) => ({
          id: `late-tall-step-${index}`, title: `Continued work after approval ${index}`,
          kind: "read" as const, status: "completed" as const,
        }))] }
        : message),
    };
    await visual.setSnapshot(updated);
    await expect(card).toHaveCount(0);
    await expect.poll(() => chat.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop),
      { message: "follow resumes when the tall approval is answered without manual scrolling" }).toBeLessThanOrEqual(1);
  });
});
