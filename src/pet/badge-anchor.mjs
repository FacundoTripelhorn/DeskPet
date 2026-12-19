/**
 * Where the unread badge sits on a pet frame (approved design E: "follows his head").
 *
 * Pet-agnostic by design: nothing here knows Dinosaurio's anatomy, frame list or sizes. The
 * position comes from the frame's own pixels, so new art or another pet needs no
 * table, constant or build step to stay right. The rule:
 *
 * - The figure is every pixel with alpha above `ALPHA_THRESHOLD`.
 * - Its upper part is the top `UPPER_SHARE` of the figure's height (at least `MIN_BAND` rows,
 *   at most `MAX_BAND`). For a sitting or standing pet that is the head; lying down it is the
 *   top of the head; with a raised tail it can be the tail tip, which still reads as "on him".
 * - Height: from the upper part's top-right corner (the highest pixel near its right edge), the
 *   badge's bottom a third of the badge below that point, as an app-icon badge sits on the
 *   icon's corner.
 * - Across: `BADGE_GAP` pixels clear of the outline at the badge's own height (approved: a
 *   small separation, never touching). Measured on the rows the badge occupies, so a sloped or
 *   turned head gets the same gap as an upright one.
 *
 * Coordinates are frame pixels from the frame's top-left. `y` may be negative: the pet window
 * reserves room above the frame (docs/interface.md "Pet window geometry").
 */

/** The badge's height in frame pixels (and its minimum width). The stylesheet uses the same. */
export const BADGE_SIZE = 18;
/** Clear space between the figure's right edge and the badge, in frame pixels (approved: 6). */
export const BADGE_GAP = 6;
export const ALPHA_THRESHOLD = 24;
/** Bytes per pixel in RGBA image data, and where alpha sits among them. */
export const RGBA_CHANNELS = 4;
export const ALPHA_CHANNEL = 3;
const UPPER_SHARE = 0.3;
const MIN_BAND = 6;
const MAX_BAND = 30;

/**
 * @param {{ width: number, height: number, data: ArrayLike<number> }} image RGBA, row-major
 * @param {{ size?: number }} [options]
 * @returns {{ x: number, y: number, found: boolean }} the badge's top-left, in frame pixels
 */
export function badgeAnchor(image, { size = BADGE_SIZE } = {}) {
  const width = image?.width ?? 0;
  const height = image?.height ?? 0;
  const data = image?.data;
  // No pixels to go by (missing or blank frame): the frame's top-right corner, never off-frame.
  const fallback = { x: Math.max(0, width - size - 4), y: 0, found: false };
  if (!data || width <= 0 || height <= 0 || data.length < width * height * 4) return fallback;
  /** @type {(x: number, y: number) => boolean} */
  const opaque = (x, y) => data[(y * width + x) * 4 + 3] > ALPHA_THRESHOLD;

  let top = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!opaque(x, y)) continue;
      if (top < 0) top = y;
      bottom = y;
      break;
    }
  }
  if (top < 0) return fallback;

  const band = Math.min(MAX_BAND, Math.max(MIN_BAND, Math.round((bottom - top + 1) * UPPER_SHARE)));
  let right = -1;
  for (let y = top; y < Math.min(height, top + band); y += 1) {
    for (let x = width - 1; x > right; x -= 1) {
      if (opaque(x, y)) {
        right = x;
        break;
      }
    }
  }
  const overlap = Math.round(size / 3);
  // The corner itself: the highest opaque pixel near that right edge. A turned head can have its
  // highest point (an ear) on the left and its right edge lower down; the badge tucks onto the
  // right edge's own top, so it never hovers at a height unrelated to the head.
  let corner = top;
  const from = Math.max(0, right - 2 * overlap);
  search: for (let y = top; y < Math.min(height, top + band); y += 1) {
    for (let x = from; x <= right; x += 1) {
      if (opaque(x, y)) {
        corner = y;
        break search;
      }
    }
  }
  const y = corner - (size - overlap);
  // The outline beside the badge: the rightmost opaque pixel on the rows it covers, looking no
  // further right than the badge itself would reach (a tail far off to the side is not "beside").
  const reach = Math.min(width - 1, right + BADGE_GAP + size);
  let edge = -1;
  for (let row = Math.max(0, y); row < Math.min(height, y + size); row += 1) {
    for (let x = reach; x > edge; x -= 1) {
      if (opaque(x, row)) {
        edge = x;
        break;
      }
    }
  }
  if (edge < 0) edge = right;
  return {
    // Clear of the outline by the gap; never starting past the frame's right edge (the window
    // has room beside the frame for the badge itself).
    x: Math.min(width, edge + 1 + BADGE_GAP),
    y,
    found: true,
  };
}

/**
 * The same RGBA image flipped left to right, as the pet is drawn while walking left. The badge
 * anchor of the mirrored image keeps the rule above: it still sits on the figure's right side.
 * @param {{ width: number, height: number, data: ArrayLike<number> }} image RGBA, row-major
 * @returns {{ width: number, height: number, data: Uint8ClampedArray }}
 */
export function mirrorImage(image) {
  const { width, height, data } = image;
  const flipped = new Uint8ClampedArray(width * height * RGBA_CHANNELS);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const from = (y * width + x) * RGBA_CHANNELS;
      const to = (y * width + (width - 1 - x)) * RGBA_CHANNELS;
      for (let channel = 0; channel < RGBA_CHANNELS; channel += 1) flipped[to + channel] = data[from + channel];
    }
  }
  return { width, height, data: flipped };
}

/**
 * What the badge says: the unread reply count, capped at "9+". Null when nothing is unread.
 * @param {number} total
 */
export function badgeLabel(total) {
  if (!Number.isFinite(total) || total < 1) return null;
  return total > 9 ? "9+" : String(Math.floor(total));
}

/**
 * The pet's accessible name with the count, in words (the badge itself is decoration).
 * @param {number} total
 */
export function badgeDescription(total) {
  if (!Number.isFinite(total) || total < 1) return null;
  const count = Math.floor(total);
  return count === 1 ? "1 reply is waiting to be read." : `${count} replies are waiting to be read.`;
}
