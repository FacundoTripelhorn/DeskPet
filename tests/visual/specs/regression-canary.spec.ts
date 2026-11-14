import { emptyPanel } from "../fixtures/snapshots";
import { expect, settle, test } from "../support/app";
import { expectFullyVisible, expectInside, expectNoHorizontalOverflow, expectNoOverlap } from "../support/layout";

/*
 * The suite must fail when the UI regresses. These tests break the real panel on purpose, in
 * the page only (no source file changes), and require the screenshot comparison and the layout
 * assertions to notice. If one of these fails, the suite has stopped protecting anything.
 */

test.describe("a deliberate regression is caught", () => {
  test("a small shift fails the screenshot comparison", async ({ visual }) => {
    const page = await visual.openPanel(emptyPanel());
    // The untouched panel matches its reviewed baseline.
    await expect(page).toHaveScreenshot("panel-empty-day.png");

    // Two pixels more space above the composer: the kind of change nobody means to ship. All it
    // moves is the hairline between the conversation and the composer, the faintest edge in the
    // panel, so this also fails if the comparison is ever made tolerant enough to miss borders.
    const composer = page.locator("form.composer");
    const before = await composer.evaluate((node) => ({ top: node.getBoundingClientRect().top, padding: Number.parseFloat(getComputedStyle(node).paddingTop) }));
    await composer.evaluate((node: HTMLElement, padding) => { node.style.paddingTop = `${padding}px`; }, before.padding + 2);
    await settle(page);
    expect(await composer.evaluate((node) => node.getBoundingClientRect().top)).toBe(before.top - 2);
    await expect(page).not.toHaveScreenshot("panel-empty-day.png", { timeout: 5_000 });

    // Put back, the panel matches again: the difference was the regression and nothing else.
    await composer.evaluate((node: HTMLElement) => { node.style.paddingTop = ""; });
    await settle(page);
    await expect(page).toHaveScreenshot("panel-empty-day.png");
  });

  test("a changed colour fails the screenshot comparison", async ({ visual }) => {
    const page = await visual.openPanel(emptyPanel());
    // A slightly different line colour, everywhere it is used.
    await page.evaluate(() => {
      const root = document.documentElement;
      const line = getComputedStyle(root).getPropertyValue("--dp-line").trim();
      root.style.setProperty("--dp-line", `color-mix(in srgb, ${line} 85%, black)`);
    });
    await settle(page);
    await expect(page).not.toHaveScreenshot("panel-empty-day.png", { timeout: 5_000 });
  });

  test("a clipped, overflowing or overlapping control fails the layout assertions", async ({ visual }) => {
    const page = await visual.openPanel(emptyPanel());
    const card = page.locator(".panel-card");
    const send = page.getByRole("button", { name: "Send", exact: true });
    const context = page.getByRole("button", { name: "Choose conversation context" });
    const close = page.getByRole("button", { name: "Close panel" });
    const settings = page.getByRole("button", { name: "Settings and diagnostics" });

    // Healthy first, so a failure below can only come from the damage.
    await expectFullyVisible(send, "Send");
    await expectInside(send, card, "Send");
    await expectNoHorizontalOverflow(page, [".panel-card", "form.composer"]);
    await expectNoOverlap([{ name: "Settings", locator: settings }, { name: "Close", locator: close }]);

    // A toolbar wider than the card pushes Send past the card's clipped edge.
    await page.locator(".composer-toolbar").evaluate((node: HTMLElement) => { node.style.width = "460px"; });
    await settle(page);
    await expect(expectFullyVisible(send, "Send"), "a clipped button is reported").rejects.toThrow(/not cut off/);
    await expect(expectInside(send, card, "Send"), "a button outside its container is reported").rejects.toThrow(/stays inside/);
    await expect(expectNoHorizontalOverflow(page, ["form.composer"]), "horizontal overflow is reported").rejects.toThrow(/no horizontal overflow/);
    await page.locator(".composer-toolbar").evaluate((node: HTMLElement) => { node.style.width = ""; });

    // Close pulled left lands on top of Settings.
    await close.evaluate((node: HTMLElement) => { node.style.marginLeft = "-30px"; });
    await settle(page);
    await expect(expectNoOverlap([{ name: "Settings", locator: settings }, { name: "Close", locator: close }]), "overlapping controls are reported").rejects.toThrow(/do not overlap/);
    await expect(expectFullyVisible(settings, "Settings"), "a covered control is reported").rejects.toThrow(/not covered/);
    await close.evaluate((node: HTMLElement) => { node.style.marginLeft = ""; });

    // The context chip moved out of the window altogether.
    await context.evaluate((node: HTMLElement) => { node.style.transform = "translateX(-200px)"; });
    await settle(page);
    await expect(expectFullyVisible(context, "context chip"), "a control outside the window is reported").rejects.toThrow(/not cut off/);

    expect(await visual.actions()).toEqual([]);
  });
});
