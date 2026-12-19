import { EYES } from "./eye-regions.mjs";
import { FRAME_WIDTH } from "./catalog.mjs";

const CHANNELS = 4;
const SOURCE_WIDTH = FRAME_WIDTH * 2;
const MIN_ALPHA = 160;
const MIN_LIGHT = 32;
const MIN_RED = 0.56;
const MAX_RED = 1.15;
const MAX_BLUE = 0.77;
const MAX_CHANNEL = 255;
const GOLD_RED = 1.32;
const GOLD_GREEN = 1.12;
const GOLD_BLUE = 0.32;
const PORTRAIT_TOP = 0.19;
const PORTRAIT_BOTTOM = 0.71;

/**
 * Select the yellow iris palette at presentation time. The reference art stays untouched.
 * The original olive ramp is distinct from pupils, catchlights, lashes and orange fur.
 * Electron tray bitmaps use BGRA. Browser canvases use RGBA.
 * @param {Uint8ClampedArray | Uint8Array} pixels
 * @param {number} width
 * @param {{ frame?: string, bgra?: boolean }} [options]
 */
export function applyEyePalette(pixels, width, { frame, bgra = false } = {}) {
  const height = pixels.length / CHANNELS / width;
  const box = frame ? EYES[frame] : [0, height * PORTRAIT_TOP, width, height * PORTRAIT_BOTTOM];
  if (!box) return;
  const scale = frame ? width / SOURCE_WIDTH : 1;
  const [left, top, right, bottom] = box.map((edge) => edge * scale);
  const red = bgra ? 2 : 0;
  const blue = bgra ? 0 : 2;
  for (let y = Math.floor(top); y < bottom; y++) {
    for (let x = Math.floor(left); x < right; x++) {
      const offset = (y * width + x) * CHANNELS;
      const r = pixels[offset + red];
      const g = pixels[offset + 1];
      const b = pixels[offset + blue];
      if (pixels[offset + 3] < MIN_ALPHA || g < MIN_LIGHT) continue;
      if (r < g * MIN_RED || r > g * MAX_RED || b > g * MAX_BLUE) continue;
      pixels[offset + red] = Math.min(MAX_CHANNEL, Math.round(g * GOLD_RED));
      pixels[offset + 1] = Math.min(MAX_CHANNEL, Math.round(g * GOLD_GREEN));
      pixels[offset + blue] = Math.round(g * GOLD_BLUE);
    }
  }
}
