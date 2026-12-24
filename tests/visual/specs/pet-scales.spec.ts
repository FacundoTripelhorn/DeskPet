import type { Page } from "@playwright/test";
import { petLayout } from "../../../src/desktop/window-layout.mjs";
import { ALPHA_THRESHOLD, badgeAnchor } from "../../../src/pet/badge-anchor.mjs";
import { FRAME_HEIGHT, FRAME_WIDTH } from "../../../src/pet/catalog.mjs";
import { snapshot } from "../fixtures/snapshots";
import { CAT, DISPLAY, expect, test, type VisualApp } from "../support/app";

const CANVAS = "canvas.dino";
// His reduced-motion idle pose lies along the bottom of the frame.
const BODY_Y = 0.75;
// Moving between the middle and the edge changes the transparent window's width.
// Chromium processes the resolution media query as part of the viewport change.
const center = petLayout(CAT).bounds;
const edge = petLayout(CAT, { workArea: DISPLAY }).bounds;
const SAME_WIDTH_SCALES = [1, 1.5, 2, 1];
const DISPLAYS = [
  { width: edge.width, deviceScaleFactor: 1 },
  { width: center.width, deviceScaleFactor: 1.5 },
  { width: edge.width, deviceScaleFactor: 2 },
  { width: center.width, deviceScaleFactor: 1 },
];

/** Check the idle frame has actually repainted before testing the pointer. */
async function frame(page: Page) {
  return page.locator(CANVAS).evaluate((element, { alpha, bodyY }) => {
    const canvas = element as HTMLCanvasElement;
    const { width, height } = canvas;
    const rect = canvas.getBoundingClientRect();
    const body = canvas.getContext("2d")!.getImageData(Math.floor(width / 2), Math.floor(height * bodyY), 1, 1);
    return { width, height, cssWidth: rect.width, cssHeight: rect.height, painted: body.data[3] > alpha };
  }, { alpha: ALPHA_THRESHOLD, bodyY: BODY_Y });
}

/** The badge position is measured in DIP from the 1x artwork, even on a denser display. */
async function idleAnchor(page: Page) {
  const pixels = await page.locator(CANVAS).evaluate((element) => {
    const canvas = element as HTMLCanvasElement;
    const { width, height } = canvas;
    return Array.from(canvas.getContext("2d")!.getImageData(0, 0, width, height).data);
  });
  return badgeAnchor({ width: FRAME_WIDTH, height: FRAME_HEIGHT, data: pixels });
}

async function checkHitTest(page: Page, visual: VisualApp) {
  const box = await page.locator(CANVAS).boundingBox();
  if (!box) throw new Error("Missing desktop frame");
  const passthrough = async () => (await visual.calls()).filter((call) => call.channel === "deskpet:set-passthrough").at(-1)?.payload;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * BODY_Y);
  await expect.poll(passthrough).toBe(false);
  await page.mouse.move(box.x + 1, box.y + 1);
  await expect.poll(passthrough).toBe(true);
}

test("Dinosaurio keeps his size, badge and hit area across display scale changes", async ({ visual }) => {
  const page = await visual.openPet(snapshot({ panelOpen: false, unread: { total: 1, conversations: [] } }));
  const session = await page.context().newCDPSession(page);
  const badge = page.locator(".pet-badge");
  await expect(badge).toHaveText("1");
  await expect.poll(() => frame(page)).toMatchObject({ painted: true, width: FRAME_WIDTH });
  const anchor = await idleAnchor(page);
  expect(anchor.found).toBe(true);
  try {
    for (const { width, deviceScaleFactor } of DISPLAYS) {
      await session.send("Emulation.setDeviceMetricsOverride", { width, height: center.height, deviceScaleFactor, mobile: false });
      await expect.poll(() => frame(page)).toEqual({
        width: Math.round(FRAME_WIDTH * deviceScaleFactor),
        height: Math.round(FRAME_HEIGHT * deviceScaleFactor),
        cssWidth: FRAME_WIDTH, cssHeight: FRAME_HEIGHT, painted: true,
      });
      await expect(badge).toHaveCSS("left", `${anchor.x}px`);
      await expect(badge).toHaveCSS("top", `${anchor.y}px`);
      await checkHitTest(page, visual);
    }
  } finally {
    await session.send("Emulation.clearDeviceMetricsOverride");
    await session.detach();
  }
});

// The completed scene's check bubble starts in the top seventh of the frame; resting and sitting
// poses start below its top third, so the first opaque row tells them apart.
const CELEBRATION_TOP = 0.25;

async function silhouette(page: Page) {
  return page.locator(CANVAS).evaluate((element, { alpha, top }) => {
    const canvas = element as HTMLCanvasElement;
    const { width, height } = canvas;
    const { data } = canvas.getContext("2d")!.getImageData(0, 0, width, height);
    for (let offset = 3; offset < data.length; offset += 4) {
      if (data[offset] > alpha) return offset < data.length * top ? "celebrating" : "resting";
    }
    return "empty";
  }, { alpha: ALPHA_THRESHOLD, top: CELEBRATION_TOP });
}

test("a display change does not replay a completed celebration", async ({ visual }) => {
  const page = await visual.openPet(snapshot({ panelOpen: false, unread: { total: 1, conversations: [] } }));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const session = await page.context().newCDPSession(page);
  try {
    await expect.poll(() => silhouette(page)).toBe("resting");
    await visual.setSnapshot(snapshot({ panelOpen: false, pet: "completed", phase: "completed" }));
    await expect.poll(() => silhouette(page)).toBe("celebrating");
    await expect.poll(() => silhouette(page)).toBe("resting");
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: center.width, height: center.height, deviceScaleFactor: 2, mobile: false,
    });
    await expect.poll(() => frame(page)).toMatchObject({ width: FRAME_WIDTH * 2, painted: true });
    expect(await silhouette(page)).toBe("resting");
  } finally {
    await session.send("Emulation.clearDeviceMetricsOverride");
    await session.detach();
  }
});

test("a static pose repaints at a new density without any change in window size", async ({ visual }) => {
  const page = await visual.openPet(snapshot({ panelOpen: false, unread: { total: 1, conversations: [] } }));
  const session = await page.context().newCDPSession(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    await expect.poll(() => frame(page)).toMatchObject({ width: FRAME_WIDTH, painted: true });
    const anchor = await idleAnchor(page);
    expect(anchor.found).toBe(true);
    for (const deviceScaleFactor of SAME_WIDTH_SCALES) {
      await session.send("Emulation.setDeviceMetricsOverride", {
        width: center.width, height: center.height, deviceScaleFactor, mobile: false,
      });
      await expect.poll(() => frame(page)).toEqual({
        width: Math.round(FRAME_WIDTH * deviceScaleFactor),
        height: Math.round(FRAME_HEIGHT * deviceScaleFactor),
        cssWidth: FRAME_WIDTH, cssHeight: FRAME_HEIGHT, painted: true,
      });
      await expect(page.locator(".pet-badge")).toHaveCSS("left", `${anchor.x}px`);
      await expect(page.locator(".pet-badge")).toHaveCSS("top", `${anchor.y}px`);
    }
  } finally {
    await session.send("Emulation.clearDeviceMetricsOverride");
    await session.detach();
  }
});
