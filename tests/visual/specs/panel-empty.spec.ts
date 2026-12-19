import { PORTRAIT_SIZE, PortraitUse } from "../../../src/pet/portraits.mjs";
import { emptyPanel, firstRunPanel } from "../fixtures/snapshots";
import { expect, test } from "../support/app";
import {
  expectFocusRing,
  expectFullyVisible,
  expectInside,
  expectNoHorizontalOverflow,
  expectNoOverlap,
  expectNoScrollbars,
  tabTo,
} from "../support/layout";

/* Scenario A: the panel as it first opens, with nothing started. */

test.describe("empty panel", () => {
  test("header, status, greeting and composer are laid out without clipping", async ({ visual }) => {
    const page = await visual.openPanel(emptyPanel());
    expect(visual.info().requested).toEqual({ width: 380, height: 560 });

    const card = page.locator(".panel-card");
    const header = page.locator(".panel-header");
    const portrait = page.getByRole("img", { name: "Dinosaurio, golden cat with yellow eyes" });
    const status = header.getByRole("status");
    const history = page.getByRole("button", { name: "History" });
    const settings = page.getByRole("button", { name: "Settings and diagnostics" });
    const close = page.getByRole("button", { name: "Close panel" });
    const composer = page.getByRole("textbox", { name: "Message" });
    const context = page.getByRole("button", { name: "Choose conversation context" });
    const send = page.getByRole("button", { name: "Send", exact: true });

    await expect(page.getByRole("heading", { level: 1, name: "Dinosaurio" })).toBeVisible();
    await expect(status).toHaveText("Listening · General");
    await expect(page.getByText("What can I help you with?")).toBeVisible();
    await expect(composer).toHaveAttribute("placeholder", "Write to Dinosaurio…");
    await expect(composer).toBeFocused();
    await expect(send).toBeDisabled();
    await expect(page.locator(".welcome")).toHaveCount(0);

    // Check the painted portrait itself, not just the accessible wrapper.
    await expect.poll(() => portrait.locator("canvas").evaluate((canvas: HTMLCanvasElement) => {
      const { width, height } = canvas;
      const { data } = canvas.getContext("2d")!.getImageData(0, 0, width, height);
      return { width, height, painted: data.some((value, index) => index % 4 === 3 && value > 0) };
    })).toEqual({ ...PORTRAIT_SIZE[PortraitUse.HEAD], painted: true });

    for (const [name, control] of [["portrait", portrait], ["status", status], ["History", history], ["Settings", settings], ["Close", close], ["composer", composer], ["context chip", context], ["Send", send]] as const) {
      await expectFullyVisible(control, name);
      await expectInside(control, card, name);
    }
    await expectNoOverlap([
      { name: "portrait", locator: portrait },
      { name: "title", locator: page.locator(".panel-title") },
      { name: "History", locator: history },
      { name: "Settings", locator: settings },
      { name: "Close", locator: close },
    ]);
    await expectNoOverlap([
      { name: "conversation", locator: page.locator(".panel-scroll") },
      { name: "composer", locator: page.locator("form.composer") },
    ]);
    await expectNoOverlap([{ name: "context chip", locator: context }, { name: "Send", locator: send }]);

    // An empty chat has nothing to scroll, in the conversation or the page.
    await expectNoScrollbars(page.locator(".chat"), "empty conversation");
    await expectNoHorizontalOverflow(page, [".panel-card", ".panel-header", ".panel-scroll", ".chat", "form.composer"]);

    // The tail sits in the window's gutter, on the side main chose, and inside the window.
    await expect(page.locator(".panel-tail")).toHaveClass(/panel-tail-right/);
    await expectFullyVisible(page.locator(".panel-tail"), "tail");

    await expect(page).toHaveScreenshot("panel-empty-day.png");

    // Opening and inspecting the panel asked the app to do nothing.
    expect(await visual.actions()).toEqual([]);
  });

  test("keyboard focus reaches every header control and shows the focus ring", async ({ visual }) => {
    const page = await visual.openPanel(emptyPanel());
    const controls = [
      ["History", page.getByRole("button", { name: "History" })],
      ["Settings", page.getByRole("button", { name: "Settings and diagnostics" })],
      ["Close", page.getByRole("button", { name: "Close panel" })],
      ["composer", page.getByRole("textbox", { name: "Message" })],
      ["context chip", page.getByRole("button", { name: "Choose conversation context" })],
    ] as const;
    for (const [name, control] of controls) {
      await tabTo(page, control, name);
      await expectFocusRing(control, name);
    }
    await tabTo(page, page.getByRole("button", { name: "History" }), "History");
    await expect(page).toHaveScreenshot("panel-empty-focus-day.png");
    expect(await visual.actions()).toEqual([]);
  });
});

test.describe("first run, night", () => {
  test.use({ theme: "dark" });

  test("the welcome card fits in the empty chat and leaves the composer usable", async ({ visual }) => {
    const page = await visual.openPanel(firstRunPanel());
    const welcome = page.getByRole("complementary", { name: "Welcome" });
    const dismiss = welcome.getByRole("button", { name: "Got it" });
    const composer = page.getByRole("textbox", { name: "Message" });

    await expect(welcome).toBeVisible();
    await expectFullyVisible(dismiss, "Got it");
    await expectInside(welcome, page.locator(".chat"), "welcome card");
    await expectFullyVisible(composer, "composer");
    await expect(composer).toBeEnabled();
    await expectNoOverlap([
      { name: "conversation", locator: page.locator(".panel-scroll") },
      { name: "composer", locator: page.locator("form.composer") },
    ]);
    await expectNoHorizontalOverflow(page, [".panel-card", ".panel-scroll", ".chat", ".welcome"]);

    await expect(page).toHaveScreenshot("panel-first-run-night.png");
    expect(await visual.actions()).toEqual([]);
  });
});
