import { DOCK_WIDTH } from "../../../src/desktop/dock-layout.mjs";
import { IpcChannel } from "../../../src/desktop/ipc-channels.mjs";
import { conversation } from "../fixtures/snapshots";
import { expect, settle, test } from "../support/app";
import { expectFullyVisible, expectNoHorizontalOverflow } from "../support/layout";

/*
 * The docked panel (docs/interface.md 6.12): the work area's full height, 420 wide, flush with the
 * screen edge, with no tail and no radius on that side. Its Dock button shows the state and asks
 * main to undock; floating, the same button asks to dock.
 */

/**
 * A work area that fits any test screen, with Dinosaurio near its right edge. The Windows CI
 * runner's screen is 1024×768 and Windows caps a window at its work area (720 high there), so a
 * taller docked panel would be shrunk and differ from the size main's geometry asked for.
 */
const WORK_AREA = { x: 0, y: 0, width: 1000, height: 700 };
const CAT = { x: 760, y: 520 };

test.describe("Docked panel", () => {
  test("docked: full height, no tail, square on the screen side, and Dock pressed", async ({ visual }) => {
    const page = await visual.openPanel(conversation(), { docked: true, workArea: WORK_AREA, cat: CAT });
    const card = page.locator(".panel-card");
    const dock = page.getByRole("button", { name: "Dock to screen edge" });
    await expect(page.locator(".panel-tail")).toHaveCount(0);
    await expect(page.locator("main.panel-root")).toHaveClass(/panel-docked-right/);
    await expect(dock).toHaveAttribute("aria-pressed", "true");
    await settle(page);
    const box = await card.boundingBox();
    expect(box).toEqual({ x: 0, y: 0, width: DOCK_WIDTH, height: WORK_AREA.height });
    await expect(card).toHaveCSS("border-top-right-radius", "0px");
    await expectFullyVisible(page.locator("form.composer"), "composer");
    await expectNoHorizontalOverflow(page, [".panel-card"]);
    await expect(page).toHaveScreenshot("panel-docked-day.png");

    await dock.click();
    await expect.poll(() => visual.actions()).toEqual([{ channel: IpcChannel.SET_PANEL_DOCKED, payload: { docked: false } }]);
  });

  test("floating: the tail points at him and Dock asks main to dock", async ({ visual }) => {
    const page = await visual.openPanel(conversation());
    const dock = page.getByRole("button", { name: "Dock to screen edge" });
    await expect(page.locator(".panel-tail")).toHaveCount(1);
    await expect(dock).toHaveAttribute("aria-pressed", "false");
    await dock.click();
    await expect.poll(() => visual.actions()).toEqual([{ channel: IpcChannel.SET_PANEL_DOCKED, payload: { docked: true } }]);
  });
});
