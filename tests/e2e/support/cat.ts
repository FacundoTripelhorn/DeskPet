/**
 * Clicking Dinosaurio in the end-to-end suite. The pet page takes a click only on an opaque pixel
 * of the cat, so the suite picks one from the frame on screen instead of the middle of the canvas.
 */
import type { Page } from "@playwright/test";
import { ALPHA_THRESHOLD } from "../../../src/pet/badge-anchor.mjs";

/** How long one click on Dinosaurio may take to show its result. */
export const CLICK_RESULT_MS = 5_000;
export const STATE_POLL_MS = 50;
const CAT_CANVAS = "canvas.dino";
/** How far around the clicked pixel the cat must be opaque too, so the next frame still covers it. */
const CLICK_MARGIN = 3;

/**
 * Click Dinosaurio himself. The pet page takes a click only on an opaque pixel of the cat, and
 * his frames change shape, so the middle of the canvas can be see-through. This clicks the
 * opaque pixel nearest the middle of the frame on screen now.
 */
export async function clickCat(pet: Page): Promise<void> {
  const point = await catTarget(pet);
  await pet.mouse.click(point.x, point.y);
}

/** Shared by clicks and drags so both use a painted pixel on the current frame. */
export async function catTarget(pet: Page): Promise<{ x: number; y: number }> {
  let point = await catPoint(pet);
  const deadline = Date.now() + CLICK_RESULT_MS;
  // Right after launch the canvas can exist before its first sprite is drawn.
  while (!point && Date.now() < deadline) {
    await pet.waitForTimeout(STATE_POLL_MS);
    point = await catPoint(pet);
  }
  if (!point) throw new Error("Dinosaurio has no opaque pixel to click.");
  return point;
}

/** The point on screen of the opaque pixel to click, or null while nothing is drawn. */
function catPoint(pet: Page): Promise<{ x: number; y: number } | null> {
  return pet.locator(CAT_CANVAS).evaluate((element, { alpha, margin }) => {
    const canvas = element as HTMLCanvasElement;
    const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
    const opaque = (x: number, y: number) => x >= 0 && y >= 0 && x < canvas.width && y < canvas.height
      && data[(y * canvas.width + x) * 4 + 3] > alpha;
    const solid = (x: number, y: number) => {
      for (let dy = -margin; dy <= margin; dy += 1) {
        for (let dx = -margin; dx <= margin; dx += 1) if (!opaque(x + dx, y + dy)) return false;
      }
      return true;
    };
    const middle = { x: canvas.width / 2, y: canvas.height / 2 };
    let best: { x: number; y: number; score: number } | null = null;
    for (let y = 0; y < canvas.height; y += 1) {
      for (let x = 0; x < canvas.width; x += 1) {
        if (!opaque(x, y)) continue;
        // A pixel deep inside the cat always beats one on his edge; then the nearest to the middle.
        const score = (solid(x, y) ? 0 : canvas.width * canvas.height * 4) + (x - middle.x) ** 2 + (y - middle.y) ** 2;
        if (!best || score < best.score) best = { x, y, score };
      }
    }
    if (!best) return null;
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + ((best.x + 0.5) * rect.width) / canvas.width,
      y: rect.top + ((best.y + 0.5) * rect.height) / canvas.height,
    };
  }, { alpha: ALPHA_THRESHOLD, margin: CLICK_MARGIN });
}
