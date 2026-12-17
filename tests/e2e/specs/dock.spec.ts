/**
 * The docked panel in the real app (docs/interface.md 6.12): Dock pins the panel to the work-area
 * edge nearest Dinosaurio at full height and seats him at its inner corner; undocking or closing
 * the panel puts him back where he was, and his saved spot never changes. A closed docked panel
 * reopens docked until the person undocks it.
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

interface PetBridge {
  getSnapshot(): Promise<{ snapshot?: { petPosition: unknown } }>;
  onSnapshot(callback: (snapshot: { petPosition: unknown }) => void): unknown;
}
type PetWindow = Window & { deskpetPet: PetBridge; lastPetPosition?: unknown };

/** Keep the position in the last snapshot the pet page received: his next drag starts from it. */
function recordPetSnapshots(deskpet: DeskPet): Promise<void> {
  return deskpet.pet.evaluate(() => {
    const page = window as unknown as PetWindow;
    page.deskpetPet.onSnapshot((snapshot) => { page.lastPetPosition = snapshot.petPosition; });
  });
}

/** The last position the pet page was sent, and the controller's current one. */
function petPositions(deskpet: DeskPet): Promise<{ received: unknown; current: unknown }> {
  return deskpet.pet.evaluate(async () => {
    const page = window as unknown as PetWindow;
    return { received: page.lastPetPosition, current: (await page.deskpetPet.getSnapshot()).snapshot?.petPosition };
  });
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

test("closing the docked panel puts Dinosaurio back, and it reopens docked until undocked", async ({ deskpet }) => {
  await deskpet.openPanel();
  const before = await placement(deskpet);
  await dock(deskpet);
  await recordPetSnapshots(deskpet);

  await deskpet.panel.getByRole("button", { name: "Close panel" }).click();
  await expect.poll(() => deskpet.panelVisible()).toBe(false);
  await expect.poll(async () => (await placement(deskpet)).pet, { message: "he is back where he was" }).toEqual(before.pet);
  const positions = await petPositions(deskpet);
  expect(positions.received, "the pet page's last snapshot has him back, so his next drag starts there").toEqual(positions.current);

  await deskpet.openPanel();
  await expect(dockButton(deskpet), "it opens docked again until the person undocks it").toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await placement(deskpet)).panel.height).toBe((await placement(deskpet)).workArea.height);

  await dockButton(deskpet).click();
  await expect(dockButton(deskpet)).toHaveAttribute("aria-pressed", "false");
  await deskpet.panel.getByRole("button", { name: "Close panel" }).click();
  await expect.poll(() => deskpet.panelVisible()).toBe(false);
  await deskpet.openPanel();
  await expect(dockButton(deskpet), "after Undock it opens floating").toHaveAttribute("aria-pressed", "false");
});
