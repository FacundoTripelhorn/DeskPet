import type { Locator, Page } from "@playwright/test";
import { conversation, workingConversation } from "../fixtures/snapshots";
import { expect, settle, test } from "../support/app";
import {
  box,
  expectFullyVisible,
  expectInside,
  expectNoHorizontalOverflow,
  expectNoOverlap,
  expectScrollsVertically,
  expectWithinWidth,
  tabTo,
} from "../support/layout";

/* Scenario B: a conversation with several messages, long text, rich text and tool steps. */

/** Scroll a list to an exact place and wait until it is there and painted. */
async function scrollTo(page: Page, scroller: Locator, place: "top" | "bottom"): Promise<void> {
  await scroller.evaluate((node, where) => {
    node.scrollTop = where === "top" ? 0 : node.scrollHeight;
  }, place);
  await expect.poll(() => scroller.evaluate((node, where) => (
    where === "top" ? node.scrollTop : node.scrollHeight - node.clientHeight - node.scrollTop
  ), place)).toBeLessThanOrEqual(1);
  await settle(page);
}

/** What every conversation state must keep true, whatever it contains. */
async function expectConversationLayout(page: Page): Promise<void> {
  const chat = page.locator(".chat");
  const composer = page.locator("form.composer");

  // The conversation scrolls vertically and only vertically; it opens at the latest message.
  await expectScrollsVertically(chat, "conversation");
  await expectNoHorizontalOverflow(page, [
    ".panel-card", ".panel-scroll", ".chat", ".bubble-user", "form.composer",
    ".bubble-assistant",
  ]);

  // No message sticks out of the list sideways, however long its words are.
  await expectWithinWidth(chat.locator("[data-message-id]"), chat, "messages");

  // People on the right, Dinosaurio across the full width on the left.
  const chatBox = await box(chat);
  const users = await chat.locator(".bubble-user").evaluateAll((nodes) => nodes.map((node) => {
    const rect = node.getBoundingClientRect();
    const parent = node.parentElement!;
    const inner = parent.getBoundingClientRect().left + parent.clientLeft + parent.clientWidth - Number.parseFloat(getComputedStyle(parent).paddingRight);
    return { left: rect.left, gapRight: inner - rect.right, width: rect.width };
  }));
  for (const user of users) {
    expect(Math.abs(user.gapRight), "a user message sits against the right edge").toBeLessThanOrEqual(1);
    expect(user.left, "a user message leaves room on the left").toBeGreaterThan(chatBox.left + 24);
    expect(user.width, "a user message is at most 84% wide").toBeLessThanOrEqual(chatBox.width * 0.84 + 1);
  }
  const assistants = await chat.locator(".bubble-assistant").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().left));
  for (const left of assistants) expect(Math.abs(left - chatBox.left), "a reply starts at the left edge").toBeLessThanOrEqual(1);

  // The composer stays under the conversation, whole and inside the card.
  await expectFullyVisible(page.getByRole("textbox", { name: "Message" }), "composer");
  await expectInside(composer, page.locator(".panel-card"), "composer");
  await expectNoOverlap([
    { name: "conversation", locator: page.locator(".panel-scroll") },
    { name: "composer", locator: composer },
  ]);
  const [scrollBox, composerBox] = await Promise.all([box(page.locator(".panel-scroll")), box(composer)]);
  expect(composerBox.top, "the composer is below the conversation").toBeGreaterThanOrEqual(scrollBox.bottom - 0.5);
}

test.describe("conversation", () => {
  test("finished messages wrap, align and scroll; wide code and tables scroll inside their own box", async ({ visual }) => {
    const page = await visual.openPanel(conversation());
    const chat = page.locator(".chat");

    await expect(page.locator(".panel-header").getByRole("status")).toHaveText("Done · harbor-notes");
    await expect(chat.locator(".bubble-user")).toHaveCount(2);
    await expect(chat.locator(".bubble-assistant")).toHaveCount(2);
    await expectConversationLayout(page);

    // It opened on the latest message.
    expect(await chat.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(1);

    // The table is wider than the panel: it scrolls inside its own region and stays inside the reply.
    const table = page.getByRole("region", { name: "Scrollable Markdown table" });
    await expectWithinWidth(table, chat, "table region");
    await expectFullyVisible(page.getByRole("button", { name: "Send", exact: true }), "Send");
    await expectFullyVisible(page.getByRole("button", { name: "New chat" }), "New chat");
    await expectNoOverlap([
      { name: "context chip", locator: page.getByRole("button", { name: "Choose conversation context" }) },
      { name: "Send", locator: page.getByRole("button", { name: "Send", exact: true }) },
    ]);
    await expect(page).toHaveScreenshot("panel-conversation-day.png");

    // The top: the first question and a reply with a list, inline code and bold text.
    await scrollTo(page, chat, "top");
    await expectFullyVisible(chat.locator(".bubble-user").first(), "first message");
    await expect(page).toHaveScreenshot("panel-conversation-top-day.png");

    // The middle: a code block wider than the panel scrolls inside itself, under its own header;
    // the finished reply's steps are folded into one line, and the long question wraps.
    const code = page.getByRole("region", { name: "ts code" });
    const pre = code.locator("pre");
    await code.evaluate((node) => node.scrollIntoView({ block: "start" }));
    await settle(page);
    await expectFullyVisible(code.getByRole("button", { name: "Copy code" }), "Copy code");
    await expectFullyVisible(pre, "code");
    await expectWithinWidth(code, chat, "code block");
    const preSizes = await pre.evaluate((node) => ({ scroll: node.scrollWidth, client: node.clientWidth, overflowX: getComputedStyle(node).overflowX }));
    expect(preSizes.overflowX, "long code lines scroll inside the block").toBe("auto");
    expect(preSizes.scroll, "the fixture's code is wider than the block").toBeGreaterThan(preSizes.client);
    const steps = chat.locator("details.dp-step-trail").first();
    await expect(steps.locator("summary")).toHaveText("3 steps · 3 done");
    await expect(steps).not.toHaveAttribute("open", "");
    await expectFullyVisible(steps.locator("summary"), "steps summary");
    await expect(page).toHaveScreenshot("panel-conversation-code-day.png");

    expect(await visual.actions()).toEqual([]);
  });
});

test.describe("conversation, working, night", () => {
  test.use({ theme: "dark" });

  test("keyboard navigation into older messages suspends automatic following", async ({ visual }) => {
    const original = workingConversation();
    const page = await visual.openPanel(original);
    const chat = page.locator(".chat");
    await expect(chat.locator(".bubble-streaming details.dp-step-trail")).toHaveAttribute("open", "");
    const copy = chat.locator(".bubble-streaming button.copy");
    // Shift+Tab from the focused composer navigates into the transcript; the browser may
    // scroll an earlier Copy button into view without a wheel or pointer gesture.
    await tabTo(page, copy, "streaming Copy", { backward: true, limit: 40 });
    await expectFullyVisible(copy, "focused Copy");

    const expanded = {
      ...original,
      messages: original.messages.map((message) => message.status === "streaming" && message.steps?.length
        ? {
            ...message,
            steps: [...message.steps, ...Array.from({ length: 6 }, (_, i) => ({
              ...message.steps![0], id: `extra-focused-${i}`, title: `A later step with extra details ${i}`,
            }))],
          }
        : message),
    };
    await visual.setSnapshot(expanded);
    await expect(chat.locator(".bubble-streaming .dp-step")).toHaveCount(10);
    await expect(copy).toBeFocused();
    await expectFullyVisible(copy, "focused Copy after tool growth");
    await expect.poll(() => chat.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeGreaterThan(48);
  });

  test("returning to bottom via wheel restores streaming follow after scrollend", async ({ visual }) => {
    const original = workingConversation();
    const page = await visual.openPanel(original);
    const chat = page.locator(".chat");
    await expect(chat.locator(".bubble-streaming details.dp-step-trail")).toHaveAttribute("open", "");
    await chat.hover();
    await page.mouse.wheel(0, -1400);
    await expect.poll(() => chat.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeGreaterThan(48);

    // A listener installed before the gesture avoids racing a fast scrollend.
    const ended = page.evaluate(() => new Promise<void>((resolve) => {
      document.querySelector(".chat")!.addEventListener("scrollend", () => resolve(), { once: true });
    }));
    await page.mouse.wheel(0, 1400);
    await ended;
    await expect.poll(() => chat.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(1);

    const updated = {
      ...original,
      messages: original.messages.map((message) => message.status === "streaming" && message.steps?.length
        ? { ...message, steps: [...message.steps, { ...message.steps[0], id: "follow-step", title: "A further tool step" }] }
        : message),
    };
    await visual.setSnapshot(updated);
    await expect(chat.locator(".bubble-streaming .dp-step")).toHaveCount(5);
    await expect.poll(() => chat.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(1);
  });

  test("an explicit wheel scroll overrides a stale focused Copy button", async ({ visual }) => {
    const original = workingConversation();
    const page = await visual.openPanel(original);
    const chat = page.locator(".chat");
    const copy = chat.locator(".bubble-streaming button.copy");
    await expect(chat.locator(".bubble-streaming details.dp-step-trail")).toHaveAttribute("open", "");
    await copy.focus();
    await expect(copy).toBeFocused();

    // Keep keyboard focus but choose to read older messages instead.
    await chat.hover();
    await page.mouse.wheel(0, -1400);
    await expect(copy).toBeFocused();
    await expect.poll(() => chat.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeGreaterThan(48);

    // A later streaming resize must not scroll the old Copy button back into view.
    const updated = {
      ...original,
      messages: original.messages.map((message) => message.status === "streaming" && message.steps?.length
        ? { ...message, steps: [...message.steps, { ...message.steps[0], id: "stale-focus", title: "A new step after scrolling away" }] }
        : message),
    };
    await visual.setSnapshot(updated);
    await expect(chat.locator(".bubble-streaming .dp-step")).toHaveCount(5);
    await expect.poll(() => chat.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeGreaterThan(48);
  });

  test("manual scrolling up survives late tool-step updates", async ({ visual }) => {
    const original = workingConversation();
    const page = await visual.openPanel(original);
    const chat = page.locator(".chat");
    await expect(page.locator(".bubble-streaming details.dp-step-trail")).toHaveAttribute("open", "");
    await expect.poll(() => chat.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(1);

    // Exercise real user intent, not just an injected scrollTop assignment.
    await chat.hover();
    await page.mouse.wheel(0, -1200);
    await expect.poll(() => chat.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeGreaterThan(48);

    const updated = {
      ...original,
      messages: original.messages.map((message) => message.status === "streaming" && message.steps?.length
        ? { ...message, steps: [...message.steps, { ...message.steps[0], id: "late-step", title: "Read another lengthy file during the stream" }] }
        : message),
    };
    await visual.setSnapshot(updated);
    await expect(chat.locator(".bubble-streaming .dp-step")).toHaveCount(5);
    await expect.poll(() => chat.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeGreaterThan(48);
    expect(await visual.actions()).toEqual([]);
  });

  test("a streaming reply shows its steps, Stop and the queued message without crowding the composer", async ({ visual }) => {
    const page = await visual.openPanel(workingConversation());
    const chat = page.locator(".chat");
    const stop = page.getByRole("button", { name: "Cancel current reply" });
    const queue = page.getByRole("button", { name: "Queue", exact: true });
    const context = page.getByRole("button", { name: "Choose conversation context" });

    await expect(page.locator(".panel-header").getByRole("status")).toContainText("harbor-notes");
    // StepTrail expands after the initial bottom-scroll. The panel must follow it without
    // Playwright manually scrolling the page into the passing position.
    const trail = chat.locator(".bubble-streaming details.dp-step-trail");
    await expect(trail).toHaveAttribute("open", "");
    await expect.poll(() => chat.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop),
      { message: "the panel follows expanded streaming steps" }).toBeLessThanOrEqual(1);
    await scrollTo(page, chat, "bottom");
    await expectConversationLayout(page);

    // The running reply's steps are open, each on its own row inside the list.
    await expect(trail).toHaveAttribute("open", "");
    await expect(trail.locator("summary")).toHaveText("4 steps · 2 done · 1 denied");
    await expect(trail.locator(".dp-step")).toHaveCount(4);
    await expectWithinWidth(trail.locator(".dp-step"), chat, "tool steps");

    // The queued message and its Remove are the latest thing in view.
    const remove = page.getByRole("button", { name: "Remove queued message" });
    await expectFullyVisible(remove, "Remove queued message");
    await expect(page.getByText("Waiting to send. Mid-turn steering is not available.")).toBeVisible();

    for (const [name, control] of [["Stop", stop], ["Queue", queue], ["context chip", context]] as const) {
      await expectFullyVisible(control, name);
    }
    await expectNoOverlap([
      { name: "context chip", locator: context },
      { name: "Stop", locator: stop },
      { name: "Queue", locator: queue },
    ]);

    const caret = chat.locator(".bubble-streaming .dp-stream-caret");
    const copy = chat.locator(".bubble-streaming button.copy");
    const caretBox = await box(caret);
    const copyBox = await box(copy);
    expect(copyBox.top - caretBox.bottom, "the streaming caret has space above Copy").toBeGreaterThanOrEqual(8);

    await expect(page).toHaveScreenshot("panel-conversation-working-night.png");
    // Nothing was cancelled, queued or removed by looking.
    expect(await visual.actions()).toEqual([]);
  });
});
