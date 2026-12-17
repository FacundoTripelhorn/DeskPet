/**
 * The docked panel in the real app (docs/interface.md 6.12): Dock pins the panel to the work-area
 * edge nearest Dinosaurio at full height and seats him at its inner corner; undocking or closing
 * the panel puts him back where he was, and his saved spot never changes.
 */
import type { Rectangle } from "electron";
import { DOCK_WIDTH } from "../../../src/desktop/dock-layout.mjs";
import { PAGE, expect, test, type DeskPet } from "../support/deskpet";

interface Placement {
  pet: Rectangle;
  panel: Rectangle;
  workArea: Rectangle;
}

/** Both windows' bounds and the work area Dinosaurio's window is on, read in the main process. */
function placement(deskpet: DeskPet): Promise<Placement> {
  return deskpet.app.evaluate(({ BrowserWindow, screen }, files) => {
    const find = (file: string) => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith(file));
    const pet = find(files.PET)!.getBounds();
    const panel = find(files.PANEL)!.getBounds();
    return { pet, panel, workArea: screen.getDisplayMatching(pet).workArea };
  }, PAGE);
}

function dockButton(deskpet: DeskPet) {
  return deskpet.panel.getByRole("button", { name: "Dock to screen edge" });
}

async function dock(deskpet: DeskPet): Promise<Placement> {
  await dockButton(deskpet).click();
  await expect(dockButton(deskpet)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await placement(deskpet)).panel.height, { message: "the panel takes the work area's height" })
    .toBe((await placement(deskpet)).workArea.height);
  return placement(deskpet);
}

test("Dock pins the panel to the nearest edge at full height, and Undock puts Dinosaurio back", async ({ deskpet }) => {
  await deskpet.openPanel();
  const before = await placement(deskpet);
  await expect(dockButton(deskpet)).toHaveAttribute("aria-pressed", "false");

  const docked = await dock(deskpet);
  const { panel, workArea } = docked;
  expect(panel.width).toBe(DOCK_WIDTH);
  expect(panel.y).toBe(workArea.y);
  const flushLeft = panel.x === workArea.x;
  const flushRight = panel.x + panel.width === workArea.x + workArea.width;
  expect(flushLeft || flushRight, "flush with a work-area edge").toBe(true);
  expect(docked.pet, "Dinosaurio moved to the panel's corner").not.toEqual(before.pet);
  await expect(deskpet.panel.locator(".panel-tail")).toHaveCount(0);

  await dockButton(deskpet).click();
  await expect(dockButton(deskpet)).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await placement(deskpet)).pet, { message: "he is back where he was" }).toEqual(before.pet);
  await expect(deskpet.panel.locator(".panel-tail")).toHaveCount(1);
});

test("closing the docked panel undocks it and puts Dinosaurio back", async ({ deskpet }) => {
  await deskpet.openPanel();
  const before = await placement(deskpet);
  await dock(deskpet);

  await deskpet.panel.getByRole("button", { name: "Close panel" }).click();
  await expect.poll(() => deskpet.panelVisible()).toBe(false);
  await expect.poll(async () => (await placement(deskpet)).pet, { message: "he is back where he was" }).toEqual(before.pet);

  await deskpet.openPanel();
  await expect(dockButton(deskpet), "it opens floating again").toHaveAttribute("aria-pressed", "false");
});
