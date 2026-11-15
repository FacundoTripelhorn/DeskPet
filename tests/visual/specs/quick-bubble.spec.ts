import type { Locator, Page } from "@playwright/test";
import { quickBubbleChat, quickBubbleWorking } from "../fixtures/snapshots";
import { expect, settle, test, type VisualApp } from "../support/app";
import {
  box,
  expectFocusRing,
  expectFullyVisible,
  expectInside,
  expectInViewport,
  expectNoHorizontalOverflow,
  expectNoOverlap,
  expectNoScrollbars,
  expectScrollsVertically,
  type Box,
} from "../support/layout";

/* Scenario E: the Quick Bubble, the small chat Dinosaurio opens beside himself in the pet window. */

/** The box around Dinosaurio's drawn pixels, in page coordinates (his frame is mostly empty). */
async function catBox(page: Page): Promise<Box> {
  return page.locator("canvas.dino").evaluate((canvas: HTMLCanvasElement) => {
    const rect = canvas.getBoundingClientRect();
    const data = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
    let left = canvas.width;
    let top = canvas.height;
    let right = -1;
    let bottom = -1;
    for (let y = 0; y < canvas.height; y += 1) {
      for (let x = 0; x < canvas.width; x += 1) {
        if (data[(y * canvas.width + x) * 4 + 3] <= 24) continue;
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x + 1);
        bottom = Math.max(bottom, y + 1);
      }
    }
    const sx = rect.width / canvas.width;
    const sy = rect.height / canvas.height;
    const box = { left: rect.left + left * sx, top: rect.top + top * sy, right: rect.left + right * sx, bottom: rect.top + bottom * sy };
    return { ...box, width: box.right - box.left, height: box.bottom - box.top };
  });
}

/** What the bubble must keep true in every state. Returns the bubble. */
async function expectBubbleLayout(page: Page, visual: VisualApp): Promise<Locator> {
  const quick = visual.info().layout?.petLayout?.quick;
  expect(quick, "main laid the Quick Bubble out").toBeTruthy();
  const bubble = page.getByRole("dialog", { name: "Quick chat with Dinosaurio" });
  await expect(bubble).toBeVisible();

  // Its size: 340 wide, no taller than main allows, and all of it inside the pet window.
  const bubbleBox = await box(bubble);
  expect(bubbleBox.width, "the bubble is 340 px wide").toBe(340);
  expect(bubbleBox.height, "the bubble respects its maximum height").toBeLessThanOrEqual(quick!.maxHeight + 0.5);
  await expectInViewport(bubble, "Quick Bubble");
  await expectFullyVisible(bubble, "Quick Bubble");

  // Its place: on the side main chose, and never over Dinosaurio himself.
  const cat = await catBox(page);
  expect(cat.width, "Dinosaurio is drawn").toBeGreaterThan(20);
  await expect(bubble).toHaveClass(quick!.placement === "above" ? /quick-above/ : /quick-below/);
  if (quick!.placement === "above") expect(bubbleBox.bottom, "the bubble ends above Dinosaurio").toBeLessThanOrEqual(cat.top + 0.5);
  else expect(bubbleBox.top, "the bubble starts below Dinosaurio").toBeGreaterThanOrEqual(cat.bottom - 0.5);
  await expectInViewport(page.locator("canvas.dino"), "Dinosaurio's frame");

  // The entry row: text box, context chip and the round button, in a row, inside the bubble.
  const input = bubble.getByRole("textbox", { name: "Message Dinosaurio" });
  const chip = bubble.locator(".qb-chip");
  const submit = bubble.locator(".qb-send");
  const panelLink = bubble.getByRole("button", { name: /^(Open|Continue) in panel$/ });
  for (const [name, control] of [["message box", input], ["context chip", chip], ["send button", submit], ["panel link", panelLink]] as const) {
    await expectFullyVisible(control, name);
    await expectInside(control, bubble, name);
  }
  await expect(chip).toHaveText("harbor-notes");
  await expectNoHorizontalOverflow(page, [".quick-bubble", ".qb-thread", ".qb-msg", ".qb-entry", ".qb-links"]);
  return bubble;
}

test.describe("Quick Bubble", () => {
  test("a short exchange fits beside Dinosaurio with its entry row and unread banner", async ({ visual }) => {
    const page = await visual.openPet(quickBubbleChat());
    const bubble = await expectBubbleLayout(page, visual);
    const thread = bubble.locator(".qb-thread");
    const send = bubble.getByRole("button", { name: "Send message" });
    const banner = bubble.locator(".qb-unread");
    const open = banner.getByRole("button", { name: "Open", exact: true });

    await expect(thread.locator(".qb-user")).toHaveCount(1);
    await expect(thread.locator(".qb-assistant")).toHaveCount(1);
    await expect(send).toBeDisabled();
    await expect(bubble.getByText("Type to reply")).toBeVisible();

    // The banner for a reply elsewhere: its long title is cut, its button is whole.
    await expect(banner).toContainText("New reply");
    await expectFullyVisible(open, "Open");
    await expectInside(banner, bubble, "unread banner");
    await expectNoOverlap([{ name: "banner text", locator: banner.locator(".qb-unread-text") }, { name: "Open", locator: open }]);

    await expectNoOverlap([
      { name: "message box", locator: bubble.getByRole("textbox", { name: "Message Dinosaurio" }) },
      { name: "context chip", locator: bubble.locator(".qb-chip") },
      { name: "Send", locator: send },
    ]);
    // Two short messages need no scrollbar.
    await expectNoScrollbars(thread, "thread");

    await expect(page).toHaveScreenshot("quick-bubble-chat-day.png");
    expect(await visual.actions()).toEqual([]);
  });
});

test.describe("Quick Bubble, working, night", () => {
  test.use({ theme: "dark" });

  test("a long streaming reply scrolls inside the bubble and Stop stays in reach", async ({ visual }) => {
    const page = await visual.openPet(quickBubbleWorking());
    const thread = page.locator(".qb-thread");
    // A running reply is followed: once the snapshot is in, the thread rests on its newest text.
    await expect.poll(() => thread.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop), { message: "the thread follows the reply" }).toBeLessThanOrEqual(1);
    await settle(page);
    const bubble = await expectBubbleLayout(page, visual);
    const stop = bubble.getByRole("button", { name: "Stop reply" });
    const queue = bubble.getByRole("button", { name: "Queue message" });

    // The reply is longer than the thread: it scrolls there, and only there.
    await expectScrollsVertically(thread, "thread");
    expect(await thread.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop), "the thread is still on the newest text").toBeLessThanOrEqual(1);
    await expect(bubble.locator(".qb-step")).toHaveText("Reading files");
    await expect(bubble.getByText("Esc hides · Stop cancels")).toBeVisible();

    await expectFullyVisible(stop, "Stop");
    await expectInside(stop, bubble, "Stop");
    await expect(stop).toBeEnabled();
    await expectNoOverlap([
      { name: "message box", locator: bubble.getByRole("textbox", { name: "Message Dinosaurio" }) },
      { name: "context chip", locator: bubble.locator(".qb-chip") },
      { name: "Stop", locator: stop },
      { name: "Queue", locator: queue },
    ]);
    await expectNoOverlap([
      { name: "thread", locator: thread },
      { name: "activity", locator: bubble.locator(".qb-step") },
      { name: "links", locator: bubble.locator(".qb-links") },
      { name: "entry", locator: bubble.locator(".qb-entry") },
    ]);

    await expect(page).toHaveScreenshot("quick-bubble-working-night.png");
    // Nothing was stopped, sent or dismissed.
    expect(await visual.actions()).toEqual([]);
  });
});

/* Issue #61: these previously expected failures now guard the actual UI fixes. */
test.describe("Quick Bubble regressions", () => {
  test("the message box does not scroll its own placeholder while a reply runs", async ({ visual }) => {
    const page = await visual.openPet(quickBubbleWorking());
    const input = page.getByRole("textbox", { name: "Message Dinosaurio" });
    await expect(input).toHaveValue("");
    await expect(input).toHaveAttribute("placeholder", "Message…");
    await expectNoScrollbars(input, "empty message box");
    // An actual queued draft still auto-grows up to the input's 66 px cap.
    await input.fill("A longer message for the next turn. ".repeat(8));
    await expect.poll(() => input.evaluate((node) => node.getBoundingClientRect().height)).toBeGreaterThan(22);
    await expect.poll(() => input.evaluate((node) => node.getBoundingClientRect().height)).toBeLessThanOrEqual(66);
    await input.fill("");
    await expectNoScrollbars(input, "empty message box after clearing");
  });

  test("the message box shows the focus ring", async ({ visual }) => {
    const page = await visual.openPet(quickBubbleChat());
    const input = page.getByRole("textbox", { name: "Message Dinosaurio" });
    await input.focus();
    await expect(input).toBeFocused();
    await expectFocusRing(input, "message box");
  });
});
