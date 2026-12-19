import { catTarget } from "../support/cat";
import { PAGE, expect, test, type DeskPet } from "../support/deskpet";

const DRAG_DIP = 48;

/** The transparent window can change width near an edge. Its center follows the cat. */
function desktopPet(deskpet: DeskPet) {
  return deskpet.app.evaluate(({ BrowserWindow, screen }, file) => {
    const pet = BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith(file))!;
    const bounds = pet.getBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    return {
      center: bounds.x + bounds.width / 2,
      desktopCenter: area.x + area.width / 2,
      top: bounds.y,
      visible: pet.isVisible(),
      topmost: pet.isAlwaysOnTop(),
    };
  }, PAGE.PET);
}

test("dragging Dinosaurio moves his window without opening the chat or losing topmost", async ({ deskpet }) => {
  const { pet } = deskpet;
  const point = await catTarget(pet);
  const before = await desktopPet(deskpet);
  const surface = await deskpet.surface();
  const dx = before.center > before.desktopCenter ? -DRAG_DIP : DRAG_DIP;
  await pet.mouse.move(point.x, point.y);
  await pet.mouse.down();
  try {
    await pet.mouse.move(point.x + dx, point.y);
    await expect.poll(async () => (await desktopPet(deskpet)).center).toBe(before.center + dx);
  } finally {
    await pet.mouse.up();
  }
  await expect.poll(() => desktopPet(deskpet)).toMatchObject({
    center: before.center + dx, top: before.top, visible: true, topmost: true,
  });
  expect(await deskpet.surface()).toBe(surface);
});
