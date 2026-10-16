/**
 * Samples Dinosaurio's frames from the approved concept sheet.
 *
 * Normal development uses the committed PNGs in src/pet/sprites/dinosaurio/.
 * The app builds and runs from those files. It does not need this script or
 * the concept sheet.
 *
 * Regeneration needs the approved 1536×1024 sheet and ffmpeg on PATH:
 *   node scripts/render-dinosaurio.mjs --reference <path-to-approved-sheet>
 *
 * The sheet is pixel art scaled by 2 with no phase offset and saved as JPEG.
 * Each sprite pixel is the median color of one 2×2 cell. Background, labels,
 * borders, and JPEG fringe are removed. Poses then share one cat scale and
 * one ground line. This script does not substitute another image.
 *
 * --out <dir> writes a scratch copy outside the repo and leaves committed
 * sprites alone. --skip-compare omits the side-by-side reference preview.
 *
 * Dependency, regeneration only: ffmpeg. No extra npm package and no network.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encodePng } from "./png-rgba.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const spriteDir = path.join(root, "src/pet/sprites/dinosaurio");
const previewDir = path.join(root, "docs/previews");
const spriteUrlsPath = path.join(root, "src/renderer/sprite-urls.ts");

const SRC_W = 1536;
const SRC_H = 1024;
export const GRID = 2;
export const GRID_OFFSET = { x: 0, y: 0 };

const PANELS = [
  ["idle", 0, 8, 465, 100, "small"],
  ["walk", 465, 8, 768, 100, "small"],
  ["run", 0, 100, 340, 195, "small"],
  ["jump", 340, 100, 572, 195, "small"],
  ["stretch", 572, 100, 768, 195, "small"],
  ["lie", 0, 195, 270, 268, "small"],
  ["sleep", 270, 195, 520, 268, "small"],
  ["groom", 520, 195, 768, 275, "small"],
  ["look", 0, 268, 238, 372, "small"],
  ["interact", 238, 268, 522, 372, "small"],
  ["work", 522, 268, 768, 378, "small"],
  ["wait", 0, 372, 155, 512, "large"],
  ["think", 155, 372, 268, 512, "large"],
  ["done", 268, 372, 420, 512, "large"],
  ["error", 420, 372, 575, 512, "large"],
  ["emote", 575, 372, 768, 512, "large"],
];

const EXPECTED = {
  idle: 9,
  walk: 3,
  run: 4,
  jump: 3,
  stretch: 2,
  lie: 3,
  sleep: 4,
  groom: 4,
  look: 5,
  interact: 4,
  work: 2,
  wait: 1,
  think: 1,
  done: 1,
  error: 1,
  emote: 4,
};

export function usageText() {
  return [
    "Dinosaurio's committed sprites live in src/pet/sprites/dinosaurio/.",
    "Normal development, npm test, and npm run build use those files.",
    "The app does not need the concept sheet.",
    "",
    "To regenerate from the approved concept image:",
    "  node scripts/render-dinosaurio.mjs --reference <path-to-approved-sheet>",
    "",
    `The image must be the approved ${SRC_W}×${SRC_H} concept sheet.`,
    "This script does not substitute another picture.",
    "ffmpeg must be on PATH. It is used only to decode that JPEG into raw RGBA.",
    "",
    "  --out <dir>         scratch directory outside this repo; committed sprites stay put",
    "  --skip-compare     do not write the side-by-side reference preview",
    "",
    "Without --reference, nothing is written.",
  ].join("\n");
}

export function parseArgs(argv) {
  const args = { reference: "", out: "", compare: true, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      args.help = true;
    } else if (arg === "--skip-compare") {
      args.compare = false;
    } else if (arg === "--reference" || arg.startsWith("--reference=")) {
      const value = arg === "--reference" ? argv[++i] : arg.slice("--reference=".length);
      if (!value || value.startsWith("--")) throw new Error(`--reference needs the path to the approved concept sheet.\n\n${usageText()}`);
      args.reference = value;
    } else if (arg === "--out" || arg.startsWith("--out=")) {
      const value = arg === "--out" ? argv[++i] : arg.slice("--out=".length);
      if (!value || value.startsWith("--")) throw new Error(`--out needs a scratch directory outside this repo.\n\n${usageText()}`);
      args.out = value;
    } else {
      throw new Error(`Unknown argument ${arg}.\n\n${usageText()}`);
    }
  }
  return args;
}

function assertScratchOut(outDir) {
  const resolved = path.resolve(outDir);
  if (resolved === root || resolved.startsWith(root + path.sep)) {
    throw new Error(`--out must be a scratch directory outside this repo. Refusing ${resolved}.`);
  }
}

function assertReferenceFile(referencePath) {
  if (!existsSync(referencePath)) {
    throw new Error(`Approved concept image not found: ${referencePath}\n\n${usageText()}`);
  }
  const stat = statSync(referencePath);
  if (!stat.isFile()) throw new Error(`--reference must be the approved concept sheet file. ${referencePath} is not a file.`);
  if (stat.size < 1024) throw new Error(`--reference is too small to be the approved ${SRC_W}×${SRC_H} concept sheet: ${referencePath}`);
}

function assertFfmpeg() {
  const probe = spawnSync("ffmpeg", ["-version"], { stdio: "ignore", windowsHide: true });
  if (probe.error && probe.error.code === "ENOENT") {
    throw new Error("ffmpeg is required to decode the approved concept sheet and was not found on PATH. Install ffmpeg and pass that sheet with --reference. DeskPet itself does not need ffmpeg.");
  }
  if (probe.status !== 0) {
    throw new Error("ffmpeg is required to decode the approved concept sheet, but `ffmpeg -version` failed. DeskPet itself does not need ffmpeg.");
  }
}

function decodeReference(referencePath, tempDir) {
  const rawPath = path.join(tempDir, "reference.rgba");
  const result = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", referencePath, "-f", "rawvideo", "-pix_fmt", "rgba", rawPath], {
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error && result.error.code === "ENOENT") {
    throw new Error("ffmpeg is required to decode the approved concept sheet and was not found on PATH.");
  }
  if (result.status !== 0 || !existsSync(rawPath)) {
    throw new Error(`ffmpeg could not decode ${referencePath}. Pass the approved ${SRC_W}×${SRC_H} concept sheet via --reference. This script will not substitute another image.`);
  }
  const raw = readFileSync(rawPath);
  if (raw.length !== SRC_W * SRC_H * 4) {
    throw new Error(`The reference must be ${SRC_W}×${SRC_H}. ${referencePath} decoded to ${raw.length} bytes, not ${SRC_W * SRC_H * 4}. Committed sprites were not changed.`);
  }
  return raw;
}

function nativeSize() {
  return {
    w: Math.floor((SRC_W - GRID_OFFSET.x) / GRID),
    h: Math.floor((SRC_H - GRID_OFFSET.y) / GRID),
  };
}

function sampleNative(raw) {
  const { w, h } = nativeSize();
  const img = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const rs = [];
      const gs = [];
      const bs = [];
      for (let dy = 0; dy < GRID; dy++) {
        for (let dx = 0; dx < GRID; dx++) {
          const sx = GRID_OFFSET.x + x * GRID + dx;
          const sy = GRID_OFFSET.y + y * GRID + dy;
          const i = (sy * SRC_W + sx) * 4;
          rs.push(raw[i]);
          gs.push(raw[i + 1]);
          bs.push(raw[i + 2]);
        }
      }
      rs.sort((a, b) => a - b);
      gs.sort((a, b) => a - b);
      bs.sort((a, b) => a - b);
      const mid = rs.length >> 1;
      const o = (y * w + x) * 4;
      img[o] = rs[mid];
      img[o + 1] = gs[mid];
      img[o + 2] = bs[mid];
      img[o + 3] = 255;
    }
  }
  return img;
}

function isCat(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const sat = max - min;
  if (g > r + 8 && g > 70 && g < 210 && r < 190 && g + 8 >= b) return true;
  if (b > 75 && b > r + 12 && b + 8 >= g && r < 175) return true;
  if (sat < 14) return false;
  if (r + 2 < g || g + 4 < b) return false;
  if (r - b < 22 || r < 70) return false;
  return true;
}

function isBackground(r, g, b) {
  const max = Math.max(r, g, b);
  return max > 210 && max - Math.min(r, g, b) < 24;
}

function isLaptop(r, g, b) {
  const max = Math.max(r, g, b);
  const sat = max - Math.min(r, g, b);
  if (sat > 32 || max >= 100 || max < 22) return false;
  if (r > b + 18 && r >= g) return false;
  return true;
}

function fillHoles(mask, img, w, h) {
  const outside = new Uint8Array(w * h);
  const stack = [];
  const push = (x, y) => {
    const i = y * w + x;
    if (outside[i] || mask[i]) return;
    outside[i] = 1;
    stack.push(i);
  };
  for (let x = 0; x < w; x++) {
    push(x, 0);
    push(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    push(0, y);
    push(w - 1, y);
  }
  while (stack.length) {
    const i = stack.pop();
    const x = i % w;
    const y = (i - x) / w;
    if (x > 0) push(x - 1, y);
    if (x + 1 < w) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y + 1 < h) push(x, y + 1);
  }
  let filled = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] || outside[i]) continue;
    const r = img[i * 4];
    const g = img[i * 4 + 1];
    const b = img[i * 4 + 2];
    if (isBackground(r, g, b)) continue;
    mask[i] = 1;
    filled++;
  }
  return filled;
}

function snapPalette(img, w, h, mask) {
  const counts = new Map();
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const key = `${img[i * 4]},${img[i * 4 + 1]},${img[i * 4 + 2]}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const palette = [];
  for (const [key, count] of ranked) {
    const [r, g, b] = key.split(",").map(Number);
    let nearest = null;
    let nearestD = 18 * 18;
    for (const color of palette) {
      const d = (color.r - r) ** 2 + (color.g - g) ** 2 + (color.b - b) ** 2;
      if (d < nearestD) {
        nearestD = d;
        nearest = color;
      }
    }
    if (nearest && nearest.count >= count) continue;
    if (nearest && nearest.count < count) {
      nearest.r = r;
      nearest.g = g;
      nearest.b = b;
      nearest.count += count;
      continue;
    }
    palette.push({ r, g, b, count });
  }
  for (let i = 0; i < mask.length; i++) {
    const o = i * 4;
    if (!mask[i]) {
      img[o + 3] = 0;
      continue;
    }
    const r = img[o];
    const g = img[o + 1];
    const b = img[o + 2];
    let best = palette[0];
    let bestD = Infinity;
    for (const color of palette) {
      const d = (color.r - r) ** 2 + (color.g - g) ** 2 + (color.b - b) ** 2;
      if (d < bestD) {
        bestD = d;
        best = color;
      }
    }
    img[o] = best.r;
    img[o + 1] = best.g;
    img[o + 2] = best.b;
    img[o + 3] = 255;
  }
  return palette.length;
}

function stripHalo(img, w, h) {
  const keep = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (img[i * 4 + 3] === 0) continue;
      let neighbors = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        if (img[(ny * w + nx) * 4 + 3] !== 0) neighbors++;
      }
      const r = img[i * 4];
      const g = img[i * 4 + 1];
      const b = img[i * 4 + 2];
      const max = Math.max(r, g, b);
      const sat = max - Math.min(r, g, b);
      const fringe = neighbors <= 1 && max > 188 && sat < 36;
      if (neighbors > 0 && !fringe) keep[i] = 1;
    }
  }
  for (let i = 0; i < keep.length; i++) if (!keep[i]) img[i * 4 + 3] = 0;
}

function components(img, w, h, accept) {
  const seen = new Uint8Array(w * h);
  const found = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (seen[start] || !accept(x, y)) continue;
      const stack = [start];
      const cells = [];
      seen[start] = 1;
      let minX = x;
      let minY = y;
      let maxX = x;
      let maxY = y;
      while (stack.length) {
        const i = stack.pop();
        cells.push(i);
        const cx = i % w;
        const cy = (i - cx) / w;
        if (cx < minX) minX = cx;
        if (cy < minY) minY = cy;
        if (cx > maxX) maxX = cx;
        if (cy > maxY) maxY = cy;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const ni = ny * w + nx;
          if (seen[ni] || !accept(nx, ny)) continue;
          seen[ni] = 1;
          stack.push(ni);
        }
      }
      found.push({ cells, minX, minY, maxX, maxY, n: cells.length, w: maxX - minX + 1, h: maxY - minY + 1 });
    }
  }
  return found;
}

function readingOrder(list) {
  const rows = [];
  for (const item of [...list].sort((a, b) => a.minY - b.minY || a.minX - b.minX)) {
    const row = rows.find((group) => Math.abs(group[0].minY - item.minY) < 18);
    if (row) row.push(item);
    else rows.push([item]);
  }
  rows.sort((a, b) => a[0].minY - b[0].minY);
  list.length = 0;
  for (const row of rows) {
    row.sort((a, b) => a.minX - b.minX);
    list.push(...row);
  }
}

function panelAt(x, y) {
  for (const panel of PANELS) {
    const [name, x0, y0, x1, y1, scale] = panel;
    if (x >= x0 && x < x1 && y >= y0 && y < y1) return { name, scale };
  }
  return null;
}

function cropOf(img, w, comp) {
  const cw = comp.w;
  const ch = comp.h;
  const rgba = Buffer.alloc(cw * ch * 4);
  for (const i of comp.cells) {
    const x = (i % w) - comp.minX;
    const y = Math.floor(i / w) - comp.minY;
    const o = (y * cw + x) * 4;
    rgba[o] = img[i * 4];
    rgba[o + 1] = img[i * 4 + 1];
    rgba[o + 2] = img[i * 4 + 2];
    rgba[o + 3] = 255;
  }
  return rgba;
}

function blitInto(dest, dw, src, sw, sh, dx, dy) {
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const si = (y * sw + x) * 4;
      if (src[si + 3] === 0) continue;
      const tx = dx + x;
      const ty = dy + y;
      if (tx < 0 || ty < 0 || tx >= dw || ty >= dest.length / 4 / dw) continue;
      const di = (ty * dw + tx) * 4;
      dest[di] = src[si];
      dest[di + 1] = src[si + 1];
      dest[di + 2] = src[si + 2];
      dest[di + 3] = 255;
    }
  }
}

function attachLaptops(img, w, h, sprites) {
  const work = sprites.filter((sprite) => sprite.panel === "work");
  const owned = new Map(work.map((sprite) => [sprite, []]));
  const top = Math.min(...work.map((sprite) => sprite.minY));
  const floor = Math.max(...work.map((sprite) => sprite.maxY));
  const parts = components(img, w, h, (x, y) => {
    const panel = panelAt(x, y);
    if (!panel || panel.name !== "work" || y < top - 2) return false;
    const i = (y * w + x) * 4;
    if (img[i + 3] !== 0) return false;
    return isLaptop(img[i], img[i + 1], img[i + 2]);
  });
  const kept = parts.filter((part) => part.n >= 18 && part.h > 3 && part.minY <= floor + 4);
  const groups = [];
  for (const part of kept) {
    const host = groups.find((group) => part.minX <= group.maxX + 3 && part.maxX >= group.minX - 3 && part.minY <= group.maxY + 3 && part.maxY >= group.minY - 3);
    if (host) {
      host.cells.push(...part.cells);
      host.minX = Math.min(host.minX, part.minX);
      host.maxX = Math.max(host.maxX, part.maxX);
      host.minY = Math.min(host.minY, part.minY);
      host.maxY = Math.max(host.maxY, part.maxY);
    } else {
      groups.push({ ...part, cells: [...part.cells] });
    }
  }
  for (const group of groups) {
    let best = null;
    let bestDistance = Infinity;
    const center = (group.minX + group.maxX) / 2;
    for (const sprite of work) {
      const distance = Math.abs(center - (sprite.minX + sprite.maxX) / 2);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = sprite;
      }
    }
    if (!best || bestDistance > 100) continue;
    for (const i of growLaptop(img, w, h, group.cells, floor)) owned.get(best).push(i);
  }
  for (const sprite of work) {
    const cells = owned.get(sprite);
    if (!cells.length) continue;
    let minX = sprite.minX;
    let minY = sprite.minY;
    let maxX = sprite.maxX;
    let maxY = sprite.maxY;
    for (const i of cells) {
      const x = i % w;
      const y = (i - x) / w;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const sw = maxX - minX + 1;
    const sh = maxY - minY + 1;
    const rgba = Buffer.alloc(sw * sh * 4);
    for (let y = 0; y < sprite.sh; y++) {
      for (let x = 0; x < sprite.sw; x++) {
        const si = (y * sprite.sw + x) * 4;
        if (sprite.rgba[si + 3] === 0) continue;
        const di = ((y + sprite.minY - minY) * sw + (x + sprite.minX - minX)) * 4;
        rgba[di] = sprite.rgba[si];
        rgba[di + 1] = sprite.rgba[si + 1];
        rgba[di + 2] = sprite.rgba[si + 2];
        rgba[di + 3] = 255;
      }
    }
    for (const i of cells) {
      const x = (i % w) - minX;
      const y = (i - (i % w)) / w - minY;
      const di = (y * sw + x) * 4;
      rgba[di] = img[i * 4];
      rgba[di + 1] = img[i * 4 + 1];
      rgba[di + 2] = img[i * 4 + 2];
      rgba[di + 3] = 255;
    }
    fillSpriteHoles(rgba, sw, sh, (x, y) => {
      const i = ((minY + y) * w + minX + x) * 4;
      return [img[i], img[i + 1], img[i + 2]];
    });
    dropSpecks(rgba, sw, sh);
    snapSprite(rgba);
    const box = bounds(rgba, sw, sh);
    const cropped = tight(rgba, sw, sh);
    sprite.rgba = cropped.rgba;
    sprite.sw = cropped.w;
    sprite.sh = cropped.h;
    sprite.minX = minX + box.minX;
    sprite.minY = minY + box.minY;
    sprite.maxX = sprite.minX + cropped.w - 1;
    sprite.maxY = sprite.minY + cropped.h - 1;
    sprite.laptop = cells.length;
  }
}

function growLaptop(img, w, h, seeds, floor) {
  const seen = new Uint8Array(w * h);
  const stack = [];
  let minX = w;
  let maxX = 0;
  for (const i of seeds) {
    seen[i] = 1;
    stack.push(i);
    const x = i % w;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
  }
  while (stack.length) {
    const i = stack.pop();
    const x = i % w;
    const y = (i - x) / w;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < minX - 6 || nx > maxX + 6 || ny < 0 || ny >= h || ny > floor + 3) continue;
      const ni = ny * w + nx;
      if (seen[ni] || img[ni * 4 + 3] !== 0) continue;
      const r = img[ni * 4];
      const g = img[ni * 4 + 1];
      const b = img[ni * 4 + 2];
      const max = Math.max(r, g, b);
      const sat = max - Math.min(r, g, b);
      if (sat > 28 || max >= 112 || max < 22 || (r > b + 18 && r >= g)) continue;
      seen[ni] = 1;
      stack.push(ni);
    }
  }
  const cells = [];
  for (let i = 0; i < seen.length; i++) if (seen[i]) cells.push(i);
  return cells;
}

function dropSpecks(rgba, sw, sh) {
  const parts = components(rgba, sw, sh, (x, y) => rgba[(y * sw + x) * 4 + 3] !== 0);
  if (parts.length < 2) return;
  const keep = new Uint8Array(sw * sh);
  for (const part of parts) {
    if (part.n < 40) continue;
    for (const i of part.cells) keep[i] = 1;
  }
  for (let i = 0; i < keep.length; i++) if (!keep[i]) rgba[i * 4 + 3] = 0;
}

function fillSpriteHoles(rgba, sw, sh, sample) {
  const outside = new Uint8Array(sw * sh);
  const stack = [];
  const push = (x, y) => {
    const i = y * sw + x;
    if (outside[i] || rgba[i * 4 + 3] !== 0) return;
    outside[i] = 1;
    stack.push(i);
  };
  for (let x = 0; x < sw; x++) {
    push(x, 0);
    push(x, sh - 1);
  }
  for (let y = 0; y < sh; y++) {
    push(0, y);
    push(sw - 1, y);
  }
  while (stack.length) {
    const i = stack.pop();
    const x = i % sw;
    const y = (i - x) / sw;
    if (x > 0) push(x - 1, y);
    if (x + 1 < sw) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y + 1 < sh) push(x, y + 1);
  }
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = y * sw + x;
      if (outside[i] || rgba[i * 4 + 3] !== 0) continue;
      const [r, g, b] = sample(x, y);
      if (isBackground(r, g, b)) continue;
      const o = i * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = 255;
    }
  }
}

function snapSprite(rgba) {
  const counts = new Map();
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) continue;
    const key = `${rgba[i]},${rgba[i + 1]},${rgba[i + 2]}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const palette = [];
  for (const [key, count] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
    const [r, g, b] = key.split(",").map(Number);
    const near = palette.find((color) => (color.r - r) ** 2 + (color.g - g) ** 2 + (color.b - b) ** 2 < 16 * 16);
    if (near) near.count += count;
    else palette.push({ r, g, b, count });
  }
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] === 0) continue;
    let best = palette[0];
    let bestD = Infinity;
    for (const color of palette) {
      const d = (color.r - rgba[i]) ** 2 + (color.g - rgba[i + 1]) ** 2 + (color.b - rgba[i + 2]) ** 2;
      if (d < bestD) {
        bestD = d;
        best = color;
      }
    }
    rgba[i] = best.r;
    rgba[i + 1] = best.g;
    rgba[i + 2] = best.b;
  }
}

function bounds(rgba, w, h) {
  let minX = w;
  let minY = h;
  let maxX = 0;
  let maxY = 0;
  let n = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (rgba[(y * w + x) * 4 + 3] === 0) continue;
      n++;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return { minX, minY, maxX, maxY, w: maxX - minX + 1, h: maxY - minY + 1, n };
}

function tight(rgba, w, h) {
  const box = bounds(rgba, w, h);
  const out = Buffer.alloc(box.w * box.h * 4);
  for (let y = 0; y < box.h; y++) {
    for (let x = 0; x < box.w; x++) {
      const si = ((box.minY + y) * w + box.minX + x) * 4;
      const di = (y * box.w + x) * 4;
      out[di] = rgba[si];
      out[di + 1] = rgba[si + 1];
      out[di + 2] = rgba[si + 2];
      out[di + 3] = rgba[si + 3];
    }
  }
  return { rgba: out, w: box.w, h: box.h };
}

function scaleNearest(rgba, w, h, factor) {
  const dw = Math.max(1, Math.round(w * factor));
  const dh = Math.max(1, Math.round(h * factor));
  if (dw === w && dh === h) return { rgba, w, h };
  const out = Buffer.alloc(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(h - 1, Math.floor((y * h) / dh));
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(w - 1, Math.floor((x * w) / dw));
      const si = (sy * w + sx) * 4;
      const di = (y * dw + x) * 4;
      out[di] = rgba[si];
      out[di + 1] = rgba[si + 1];
      out[di + 2] = rgba[si + 2];
      out[di + 3] = rgba[si + 3];
    }
  }
  return { rgba: out, w: dw, h: dh };
}

function anchorX(rgba, w, h) {
  let n = 0;
  let sum = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (rgba[o + 3] === 0) continue;
      const r = rgba[o];
      const g = rgba[o + 1];
      const b = rgba[o + 2];
      if (!(b > 75 && b > r + 12 && b + 8 >= g)) continue;
      n++;
      sum += x;
    }
  }
  if (n > 6) return sum / n;
  const box = bounds(rgba, w, h);
  return (box.minX + box.maxX) / 2;
}

function cellColor(raw, x, y) {
  const rs = [];
  const gs = [];
  const bs = [];
  for (let dy = 0; dy < GRID; dy++) {
    for (let dx = 0; dx < GRID; dx++) {
      const i = ((GRID_OFFSET.y + y * GRID + dy) * SRC_W + GRID_OFFSET.x + x * GRID + dx) * 4;
      rs.push(raw[i]);
      gs.push(raw[i + 1]);
      bs.push(raw[i + 2]);
    }
  }
  rs.sort((a, b) => a - b);
  gs.sort((a, b) => a - b);
  bs.sort((a, b) => a - b);
  const mid = rs.length >> 1;
  return [rs[mid], gs[mid], bs[mid]];
}

function alignScore(raw, sprite) {
  let opaque = 0;
  let precise = 0;
  for (let y = 0; y < sprite.sh; y++) {
    for (let x = 0; x < sprite.sw; x++) {
      if (sprite.rgba[(y * sprite.sw + x) * 4 + 3] === 0) continue;
      opaque++;
      const [r, g, b] = cellColor(raw, sprite.minX + x, sprite.minY + y);
      if (!isBackground(r, g, b)) precise++;
    }
  }
  let catCells = 0;
  let recalled = 0;
  for (let y = sprite.catMinY; y <= sprite.catMaxY; y++) {
    for (let x = sprite.catMinX; x <= sprite.catMaxX; x++) {
      const [r, g, b] = cellColor(raw, x, y);
      if (!isCat(r, g, b)) continue;
      catCells++;
      const sx = x - sprite.minX;
      const sy = y - sprite.minY;
      if (sx < 0 || sy < 0 || sx >= sprite.sw || sy >= sprite.sh) continue;
      if (sprite.rgba[(sy * sprite.sw + sx) * 4 + 3] !== 0) recalled++;
    }
  }
  const precision = opaque ? precise / opaque : 0;
  const recall = catCells ? recalled / catCells : 0;
  return { miss: 1 - Math.min(precision, recall), precision, recall };
}

function placeAll(sprites) {
  let maxW = 0;
  let maxH = 0;
  for (const sprite of sprites) {
    const box = bounds(sprite.scaled, sprite.scaledW, sprite.scaledH);
    maxW = Math.max(maxW, box.w);
    maxH = Math.max(maxH, box.h);
  }
  const width = maxW + 64;
  const height = maxH + 64;
  const ground = height - 20;
  const placed = new Map();
  for (const sprite of sprites) {
    const box = bounds(sprite.scaled, sprite.scaledW, sprite.scaledH);
    const ax = anchorX(sprite.scaled, sprite.scaledW, sprite.scaledH);
    let dx = Math.round(width / 2 - ax);
    const dy = ground - box.maxY;
    if (box.minX + dx < 2) dx += 2 - (box.minX + dx);
    if (box.maxX + dx > width - 3) dx -= box.maxX + dx - (width - 3);
    const rgba = Buffer.alloc(width * height * 4);
    blitInto(rgba, width, sprite.scaled, sprite.scaledW, sprite.scaledH, dx, dy);
    placed.set(sprite.file, rgba);
  }
  return { placed, width, height };
}

function unionBounds(placed, width, height) {
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  for (const rgba of placed.values()) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (rgba[(y * width + x) * 4 + 3] === 0) continue;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { minX, minY, maxX, maxY };
}

function fitFrame(placed, width, height) {
  const union = unionBounds(placed, width, height);
  const margin = 4;
  const left = Math.max(0, union.minX - margin);
  const top = Math.max(0, union.minY - margin);
  const right = Math.min(width - 1, union.maxX + margin);
  const bottom = Math.min(height - 1, union.maxY + margin);
  const dw = right - left + 1;
  const dh = bottom - top + 1;
  const fitted = new Map();
  for (const [file, rgba] of placed) {
    const next = Buffer.alloc(dw * dh * 4);
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const si = (y * width + x) * 4;
        if (rgba[si + 3] === 0) continue;
        const di = ((y - top) * dw + (x - left)) * 4;
        next[di] = rgba[si];
        next[di + 1] = rgba[si + 1];
        next[di + 2] = rgba[si + 2];
        next[di + 3] = 255;
      }
    }
    fitted.set(file, next);
  }
  return { placed: fitted, width: dw, height: dh };
}

function checker(width, height, cell) {
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const on = ((Math.floor(x / cell) + Math.floor(y / cell)) & 1) === 0;
      const tone = on ? 236 : 214;
      const i = (y * width + x) * 4;
      rgba[i] = tone;
      rgba[i + 1] = tone - 6;
      rgba[i + 2] = tone - 16;
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

function onBackdrop(rgba, red, green, blue) {
  const out = Buffer.from(rgba);
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 3] !== 0) continue;
    out[i] = red;
    out[i + 1] = green;
    out[i + 2] = blue;
    out[i + 3] = 255;
  }
  return out;
}

function spriteUrlSource(files) {
  const lines = files.map((file, index) => {
    const id = `frame${index}`;
    return { id, file };
  });
  return [
    ...lines.map(({ id, file }) => `import ${id} from "../pet/sprites/dinosaurio/${file}";`),
    "",
    "export const SPRITE_URLS: Record<string, string> = {",
    ...lines.map(({ id, file }) => `  "${file}": ${id},`),
    "};",
    "",
  ].join("\n");
}

function sourceCrop(raw, sprite) {
  const x0 = GRID_OFFSET.x + sprite.minX * GRID;
  const y0 = GRID_OFFSET.y + sprite.minY * GRID;
  const sw = sprite.sw * GRID;
  const sh = sprite.sh * GRID;
  const rgba = Buffer.alloc(sw * sh * 4);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = ((y0 + y) * SRC_W + x0 + x) * 4;
      const o = (y * sw + x) * 4;
      rgba[o] = raw[i];
      rgba[o + 1] = raw[i + 1];
      rgba[o + 2] = raw[i + 2];
      rgba[o + 3] = 255;
    }
  }
  return { rgba, w: sw, h: sh };
}

function eyeSpan(sprite) {
  let min = Infinity;
  let max = -1;
  for (let y = 0; y < sprite.sh; y++) {
    for (let x = 0; x < sprite.sw; x++) {
      const o = (y * sprite.sw + x) * 4;
      if (sprite.rgba[o + 3] === 0) continue;
      const r = sprite.rgba[o];
      const g = sprite.rgba[o + 1];
      const b = sprite.rgba[o + 2];
      if (!(g > r + 8 && g > 70 && g < 210 && g >= b)) continue;
      if (x < min) min = x;
      if (x > max) max = x;
    }
  }
  return max < 0 ? 0 : max - min;
}

function partialReason(sprite) {
  if (sprite.panel === "walk" && sprite.sw < 40) return "rear view is legs and a tail";
  if (sprite.panel === "emote" && eyeSpan(sprite) < 8) return "side or back head";
  return "";
}

function isLaptopPixel(red, green, blue) {
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  if (red >= green - 4 && red >= blue && red - blue > 12 && red > 90) return false;
  if (blue > red + 14 && blue > green - 6 && blue > 80) return false;
  if (green > red + 6 && green >= blue && green > 30) return false;
  return max - min < 48 && max < 200 && max > 20;
}

function boxGap(a, b) {
  const dx = Math.max(0, Math.max(a.minX, b.minX) - Math.min(a.maxX, b.maxX) - 1);
  const dy = Math.max(0, Math.max(a.minY, b.minY) - Math.min(a.maxY, b.maxY) - 1);
  return Math.max(dx, dy);
}

function screenGlyph(work1, laptop, width, height) {
  const counts = new Map();
  for (const index of laptop.cells) {
    const o = index * 4;
    const key = `${work1[o]},${work1[o + 1]},${work1[o + 2]}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let modeKey = "";
  let modeCount = 0;
  for (const [key, count] of counts) {
    if (count > modeCount) {
      modeCount = count;
      modeKey = key;
    }
  }
  const mode = modeKey.split(",").map(Number);
  const modeMax = Math.max(mode[0], mode[1], mode[2]);
  const inset = 5;
  const screenBottom = laptop.minY + Math.round((laptop.maxY - laptop.minY) * 0.62);
  const light = new Set();
  for (const index of laptop.cells) {
    const x = index % width;
    const y = (index - x) / width;
    if (x < laptop.minX + inset || x > laptop.maxX - inset) continue;
    if (y < laptop.minY + inset || y > screenBottom) continue;
    const o = index * 4;
    const max = Math.max(work1[o], work1[o + 1], work1[o + 2]);
    const min = Math.min(work1[o], work1[o + 1], work1[o + 2]);
    if (max >= modeMax + 20 && max - min < 36) light.add(index);
  }
  const parts = components(work1, width, height, (x, y) => light.has(y * width + x))
    .filter((part) => part.n >= 4)
    .sort((a, b) => b.n - a.n);
  const empty = { cells: new Set(), mode, clean: false };
  if (!parts.length) return empty;
  const group = [parts[0]];
  let grew = true;
  while (grew) {
    grew = false;
    const union = {
      minX: Math.min(...group.map((part) => part.minX)),
      maxX: Math.max(...group.map((part) => part.maxX)),
      minY: Math.min(...group.map((part) => part.minY)),
      maxY: Math.max(...group.map((part) => part.maxY)),
    };
    for (const part of parts) {
      if (group.includes(part) || boxGap(union, part) > 4) continue;
      group.push(part);
      grew = true;
    }
  }
  const cells = new Set(group.flatMap((part) => part.cells));
  let minX = width;
  let maxX = 0;
  let minY = height;
  let maxY = 0;
  for (const index of cells) {
    const x = index % width;
    const y = (index - x) / width;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const index = y * width + x;
      if (cells.has(index)) continue;
      const o = index * 4;
      if (work1[o + 3] === 0) continue;
      const red = work1[o];
      const green = work1[o + 1];
      const blue = work1[o + 2];
      if (red >= green - 4 && red >= blue && red - blue > 12 && red > 90) continue;
      const max = Math.max(red, green, blue);
      const min = Math.min(red, green, blue);
      if (max < modeMax + 20 || max - min >= 48) continue;
      cells.add(index);
    }
  }
  const glyphW = maxX - minX + 1;
  const glyphH = maxY - minY + 1;
  const laptopW = laptop.maxX - laptop.minX + 1;
  const clean = cells.size >= 8 && cells.size <= 140 && glyphW < laptopW * 0.45 && glyphH <= 16 && glyphH >= 3;
  return { cells, minX, maxX, minY, maxY, mode, clean };
}

function giveWork2ALaptop(placed, width, height) {
  const work1 = placed.get("work-1.png");
  const work2 = placed.get("work-2.png");
  if (!work1 || !work2) return;
  const parts = components(work1, width, height, (x, y) => {
    const o = (y * width + x) * 4;
    return work1[o + 3] !== 0 && isLaptopPixel(work1[o], work1[o + 1], work1[o + 2]);
  });
  parts.sort((a, b) => b.n - a.n);
  const laptop = parts[0];
  if (!laptop || laptop.n < 200) return;
  const columnCount = new Array(width).fill(0);
  for (const index of laptop.cells) columnCount[index % width]++;
  let screenLeft = laptop.maxX;
  for (let x = laptop.minX; x <= laptop.maxX; x++) {
    if (columnCount[x] >= 14) {
      screenLeft = x;
      break;
    }
  }
  laptop.cells = laptop.cells.filter((index) => index % width >= screenLeft);
  let minX = width;
  let maxX = 0;
  let minY = height;
  let maxY = 0;
  for (const index of laptop.cells) {
    const x = index % width;
    const y = (index - x) / width;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  laptop.minX = minX;
  laptop.maxX = maxX;
  laptop.minY = minY;
  laptop.maxY = maxY;
  const glyph = screenGlyph(work1, laptop, width, height);
  const cat = bounds(work2, width, height);
  const margin = 4;
  let dx = cat.minX + 24 - laptop.maxX;
  const dy = cat.maxY - laptop.maxY;
  if (laptop.minX + dx < margin) dx += margin - (laptop.minX + dx);
  if (laptop.maxX + dx > width - 1 - margin) dx -= laptop.maxX + dx - (width - 1 - margin);
  const out = Buffer.from(work2);
  const paint = (index, tx, color) => {
    const y = (index - (index % width)) / width;
    const ty = y + dy;
    if (tx < margin || ty < margin || tx > width - 1 - margin || ty > height - 1 - margin) return;
    const di = (ty * width + tx) * 4;
    out[di] = color[0];
    out[di + 1] = color[1];
    out[di + 2] = color[2];
    out[di + 3] = 255;
  };
  for (const index of laptop.cells) {
    if (glyph.cells.has(index)) continue;
    const x = index % width;
    paint(index, laptop.minX + laptop.maxX - x + dx, work1.subarray(index * 4, index * 4 + 3));
  }
  for (const index of glyph.cells) {
    const x = index % width;
    const flippedX = laptop.minX + laptop.maxX - x + dx;
    if (!glyph.clean) {
      paint(index, flippedX, glyph.mode);
      continue;
    }
    const mirroredX = laptop.minX + laptop.maxX - glyph.minX - glyph.maxX + x + dx;
    paint(index, mirroredX, work1.subarray(index * 4, index * 4 + 3));
  }
  placed.set("work-2.png", out);
  const glyphNote = glyph.cells.size === 0 ? "none" : glyph.clean ? `mirrored ${glyph.minX}-${glyph.maxX},${glyph.minY}-${glyph.maxY} n${glyph.cells.size}` : `blanked n${glyph.cells.size}`;
  console.log(`work-2 laptop flipped toward the cat dx ${dx} dy ${dy} glyph ${glyphNote}`);
}

function renderFrames(raw, compare) {
  const { w, h } = nativeSize();
  const img = sampleNative(raw);
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      if (isCat(img[o], img[o + 1], img[o + 2])) mask[y * w + x] = 1;
    }
  }
  const holes = fillHoles(mask, img, w, h);
  const colors = snapPalette(img, w, h, mask);
  stripHalo(img, w, h);
  console.log(`grid ${GRID} offset ${GRID_OFFSET.x},${GRID_OFFSET.y} native ${w}x${h} palette ${colors} holes ${holes}`);

  const comps = components(img, w, h, (x, y) => img[(y * w + x) * 4 + 3] !== 0);
  const grouped = new Map(PANELS.map(([name]) => [name, []]));
  for (const comp of comps) {
    const cx = (comp.minX + comp.maxX) / 2;
    const cy = (comp.minY + comp.maxY) / 2;
    const panel = panelAt(cx, cy);
    if (!panel) continue;
    if (comp.n < 180 || comp.h < 20 || comp.w < 18) continue;
    const rgba = cropOf(img, w, comp);
    grouped.get(panel.name).push({
      ...comp,
      rgba,
      sw: comp.w,
      sh: comp.h,
      catMinX: comp.minX,
      catMinY: comp.minY,
      catMaxX: comp.maxX,
      catMaxY: comp.maxY,
      panel: panel.name,
      scale: panel.scale,
    });
  }
  const dropped = [];
  for (const [name, list] of grouped) {
    readingOrder(list);
    const kept = [];
    for (const sprite of list) {
      const reason = partialReason(sprite);
      if (reason) dropped.push(`${name} ${sprite.w}x${sprite.h}@${sprite.minX},${sprite.minY} (${reason})`);
      else kept.push(sprite);
    }
    list.length = 0;
    list.push(...kept);
  }
  if (dropped.length) console.log(`DROPPED ${dropped.join("; ")}`);
  const countErrors = [];
  for (const [name, list] of grouped) {
    if (list.length !== EXPECTED[name]) {
      console.log(name, list.map((item) => `${item.w}x${item.h}@${item.minX},${item.minY}`).join(" "));
      countErrors.push(`${name} has ${list.length} poses, expected ${EXPECTED[name]}`);
    }
  }
  if (countErrors.length) throw new Error(countErrors.join("; "));
  const sprites = [];
  for (const [name] of PANELS) {
    grouped.get(name).forEach((sprite, index) => {
      sprite.file = `${name}-${index + 1}.png`;
      sprites.push(sprite);
    });
  }
  attachLaptops(img, w, h, sprites);

  const idleHeights = sprites.filter((sprite) => sprite.panel === "idle").map((sprite) => sprite.sh);
  idleHeights.sort((a, b) => a - b);
  const idleH = idleHeights[Math.floor(idleHeights.length / 2)];
  const waitH = sprites.find((sprite) => sprite.panel === "wait").sh;
  const smallFactor = waitH / idleH;
  console.log(`scale small x${smallFactor.toFixed(3)} from idle ${idleH} to wait ${waitH}`);

  for (const sprite of sprites) {
    const factor = sprite.scale === "small" ? smallFactor : 1;
    const tightSprite = tight(sprite.rgba, sprite.sw, sprite.sh);
    const scaled = scaleNearest(tightSprite.rgba, tightSprite.w, tightSprite.h, factor);
    sprite.scaled = scaled.rgba;
    sprite.scaledW = scaled.w;
    sprite.scaledH = scaled.h;
    sprite.factor = factor;
    const box = bounds(scaled.rgba, scaled.w, scaled.h);
    console.log(`${sprite.file} native ${sprite.sw}x${sprite.sh} x${factor.toFixed(3)} -> ${box.w}x${box.h}`);
  }

  const draft = placeAll(sprites);
  const fitted = fitFrame(draft.placed, draft.width, draft.height);
  giveWork2ALaptop(fitted.placed, fitted.width, fitted.height);
  console.log(`FRAME ${fitted.width}x${fitted.height}`);

  const files = [...fitted.placed.keys()];
  const spritesOut = files.map((file) => [file, encodePng(fitted.width, fitted.height, fitted.placed.get(file))]);
  const previews = corePreviews(fitted, grouped);
  const compared = referenceComparison(raw, sprites, fitted, compare);
  Object.assign(previews, compared);
  return {
    sprites: spritesOut,
    previews,
    spriteUrls: spriteUrlSource(files),
  };
}

function corePreviews(fitted, grouped) {
  const groups = PANELS.map(([name]) => [name.toUpperCase(), grouped.get(name).map((sprite) => sprite.file)]);
  const cellW = fitted.width;
  const cellH = fitted.height;
  const labelW = 96;
  const gap = 8;
  const columns = Math.max(...groups.map(([, files]) => files.length));
  const rowH = cellH + 18;
  const sheetW = labelW + columns * (cellW + gap) + gap;
  const sheetH = groups.length * rowH + gap;
  const sheet = checker(sheetW, sheetH, 8);
  groups.forEach(([, files], row) => {
    const y = gap + row * rowH;
    files.forEach((file, col) => {
      const x = labelW + col * (cellW + gap);
      blitInto(sheet, sheetW, onBackdrop(fitted.placed.get(file), 244, 239, 230), cellW, cellH, x, y + 4);
    });
  });
  const idleFile = "idle-1.png";
  const idleLarge = scaleNearest(onBackdrop(fitted.placed.get(idleFile), 244, 239, 230), fitted.width, fitted.height, 2);
  const desktop = onBackdrop(fitted.placed.get(idleFile), 244, 239, 230);
  return {
    "dinosaurio-idle.png": encodePng(idleLarge.w, idleLarge.h, idleLarge.rgba),
    "dinosaurio-contact-sheet.png": encodePng(sheetW, sheetH, sheet),
    "dinosaurio-desktop-size.png": encodePng(fitted.width, fitted.height, desktop),
  };
}

function referenceComparison(raw, sprites, fitted, compare) {
  if (!compare || !raw) {
    console.log(raw
      ? "Skipping reference comparison (--skip-compare)."
      : "Skipping reference comparison: the approved concept image was not provided.");
    return {};
  }
  const missed = [];
  for (const sprite of sprites) {
    const score = alignScore(raw, sprite);
    if (score.miss > 0.08) missed.push(`${sprite.file} ${(score.miss * 100).toFixed(1)}%`);
    console.log(`${sprite.file} align ${(100 - score.miss * 100).toFixed(1)}% p${(score.precision * 100).toFixed(0)} r${(score.recall * 100).toFixed(0)}`);
  }
  if (missed.length) console.log(`MISALIGNED ${missed.join(", ")}`);
  else console.log("MISALIGNED none");

  const cellW = fitted.width;
  const cellH = fitted.height;
  const pairs = sprites.map((sprite) => ({
    source: sourceCrop(raw, sprite),
    frame: fitted.placed.get(sprite.file),
  }));
  const maxSourceW = Math.max(...pairs.map((pair) => pair.source.w));
  const maxSourceH = Math.max(...pairs.map((pair) => pair.source.h));
  const versusCols = 4;
  const versusCellW = maxSourceW + 12 + cellW;
  const versusCellH = Math.max(maxSourceH, cellH) + 8;
  const versusW = versusCols * versusCellW + 16;
  const versusH = Math.ceil(pairs.length / versusCols) * versusCellH + 16;
  const versus = Buffer.alloc(versusW * versusH * 4, 244);
  for (let i = 3; i < versus.length; i += 4) versus[i] = 255;
  pairs.forEach((pair, index) => {
    const col = index % versusCols;
    const row = Math.floor(index / versusCols);
    const x = 8 + col * versusCellW;
    const y = 8 + row * versusCellH;
    blitInto(versus, versusW, pair.source.rgba, pair.source.w, pair.source.h, x, y);
    blitInto(versus, versusW, onBackdrop(pair.frame, 236, 230, 214), cellW, cellH, x + maxSourceW + 8, y);
  });
  return {
    "dinosaurio-vs-reference.png": encodePng(versusW, versusH, versus),
  };
}

function writeStaging(staging, generated) {
  const spritesOut = path.join(staging, "sprites");
  const previewsOut = path.join(staging, "previews");
  mkdirSync(spritesOut, { recursive: true });
  mkdirSync(previewsOut, { recursive: true });
  for (const [file, png] of generated.sprites) writeFileSync(path.join(spritesOut, file), png);
  writeFileSync(path.join(staging, "sprite-urls.ts"), generated.spriteUrls);
  for (const [file, png] of Object.entries(generated.previews)) {
    writeFileSync(path.join(previewsOut, file), png);
    console.log(`preview ${file} ${png.length}`);
  }
}

function copyTree(fromDir, toDir) {
  mkdirSync(toDir, { recursive: true });
  for (const entry of readdirSync(fromDir, { withFileTypes: true })) {
    const from = path.join(fromDir, entry.name);
    const to = path.join(toDir, entry.name);
    if (entry.isDirectory()) copyTree(from, to);
    else copyFileSync(from, to);
  }
}

function publishRepo(staging) {
  const spriteStaging = path.join(staging, "sprites");
  const names = readdirSync(spriteStaging).filter((name) => name.endsWith(".png")).sort();
  const expected = Object.values(EXPECTED).reduce((sum, count) => sum + count, 0);
  if (names.length !== expected) {
    throw new Error(`Refusing to replace committed sprites: staging has ${names.length} frames, expected ${expected}.`);
  }
  mkdirSync(spriteDir, { recursive: true });
  const incoming = names.map((name) => path.join(spriteDir, `${name}.incoming`));
  try {
    names.forEach((name, index) => copyFileSync(path.join(spriteStaging, name), incoming[index]));
    names.forEach((name, index) => copyFileSync(incoming[index], path.join(spriteDir, name)));
  } catch (error) {
    for (const file of incoming) rmSync(file, { force: true });
    throw error;
  }
  for (const file of incoming) rmSync(file, { force: true });
  const keep = new Set(names);
  for (const name of readdirSync(spriteDir)) {
    if (name.endsWith(".png") && !keep.has(name)) rmSync(path.join(spriteDir, name));
  }
  copyFileSync(path.join(staging, "sprite-urls.ts"), spriteUrlsPath);
  mkdirSync(previewDir, { recursive: true });
  copyTree(path.join(staging, "previews"), previewDir);
}

export function run(argv = []) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(usageText());
    return;
  }
  if (!args.reference) throw new Error(usageText());
  if (args.out) assertScratchOut(args.out);
  const referencePath = path.resolve(args.reference);
  assertReferenceFile(referencePath);
  assertFfmpeg();
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "dinosaurio-"));
  try {
    const raw = decodeReference(referencePath, tempRoot);
    const generated = renderFrames(raw, args.compare);
    const staging = path.join(tempRoot, "staging");
    writeStaging(staging, generated);
    if (args.out) {
      copyTree(staging, path.resolve(args.out));
      console.log(`Wrote a scratch render to ${path.resolve(args.out)}. Committed sprites were not changed.`);
      return;
    }
    publishRepo(staging);
    console.log("Replaced committed sprites from the approved concept sheet.");
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
