/**
 * Traces Dinosaurio's frames from the approved concept sheet.
 *
 * The sheet is a pose and palette reference, not a sprite sheet. Each pose is
 * cut out, quantized to colors sampled from the sitting cat, cleaned of the
 * paper background and JPEG fringe, scaled to one cat size, and placed on one
 * shared ground line.
 * Run `node scripts/render-dinosaurio.mjs` after changing a source box.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encodePng } from "./png-rgba.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const spriteDir = path.join(root, "src/pet/sprites/dinosaurio");
const previewDir = path.join(root, "docs/previews");
const storeMedia = "/cursor/stores/bc-01a13c88-7bd3-74da-a046-c3c222263a31/media";
const refJpg = path.join(storeMedia, "dinosaurio-reference.jpg");

const REF_W = 1536;
const REF_H = 1024;

/** Colors sampled from the sitting cat on the concept sheet. No white fur. */
export const PALETTE = {
  highlight: [248, 198, 116],
  light: [244, 186, 94],
  base: [242, 178, 76],
  mid: [228, 158, 70],
  shade: [204, 140, 68],
  outline: [168, 110, 60],
  eye: [46, 122, 58],
  pupil: [24, 56, 26],
  eyehi: [142, 190, 118],
  collar: [78, 124, 172],
  collar2: [50, 90, 142],
  tag: [176, 198, 208],
  laptop: [44, 49, 56],
  screen: [22, 44, 36],
  key: [96, 104, 114],
};

const ORANGE = new Set(["shade", "mid", "base", "light", "highlight", "outline"]);
const NAMES = ["", ...Object.keys(PALETTE)];
const ID = Object.fromEntries(NAMES.map((name, index) => [name, index]));

function luma(r, g, b) {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function loadReference() {
  const rawPath = "/tmp/dinosaurio-reference.rgba";
  execFileSync("ffmpeg", ["-y", "-i", refJpg, "-f", "rawvideo", "-pix_fmt", "rgba", rawPath], { stdio: "ignore" });
  const raw = readFileSync(rawPath);
  if (raw.length !== REF_W * REF_H * 4) throw new Error(`Reference is ${raw.length} bytes`);
  return raw;
}

function classifyPixel(r, g, b, allowLaptop) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const sat = max - min;
  if (max > 242 && sat < 32) return 0;
  if (sat < 18 && max > 150) return 0;
  if (g > r + 6 && g > b - 4 && g > 55 && r < 220 && g > 70) {
    const tone = luma(r, g, b);
    if (tone < 78) return ID.pupil;
    if (tone > 155) return ID.eyehi;
    return ID.eye;
  }
  if (b > 85 && b > r + 8 && b >= g - 18 && r < 190 && g < 200 && g > 40) {
    return luma(r, g, b) < 112 ? ID.collar2 : ID.collar;
  }
  if (allowLaptop && max < 110 && sat < 42 && r < 130 && max > 12) {
    if (g > r + 8 && g >= b) return ID.screen;
    if (max > 68) return ID.key;
    return ID.laptop;
  }
  if (r > 145 && r + 12 >= g && g > b + 12 && max < 252) return -1;
  return 0;
}

function extract(raw, box, allowLaptop) {
  const [x0, y0, w, h] = box;
  const idx = new Uint8Array(w * h);
  const orange = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = x0 + x;
      const sy = y0 + y;
      if (sx < 0 || sy < 0 || sx >= REF_W || sy >= REF_H) continue;
      const si = (sy * REF_W + sx) * 4;
      const kind = classifyPixel(raw[si], raw[si + 1], raw[si + 2], allowLaptop);
      if (kind === -1) orange.push({ i: y * w + x, tone: medianOrangeLuma(raw, sx, sy) });
      else idx[y * w + x] = kind;
    }
  }
  orange.sort((a, b) => a.tone - b.tone);
  orange.forEach((pixel, index) => {
    const t = orange.length <= 1 ? 1 : index / (orange.length - 1);
    let name = "base";
    if (t < 0.16) name = "shade";
    else if (t < 0.36) name = "mid";
    else if (t < 0.68) name = "base";
    else if (t < 0.88) name = "light";
    else name = "highlight";
    idx[pixel.i] = ID[name];
  });
  // The tag hangs on the collar. Keep only light pixels that touch the band.
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      if (idx[y * w + x]) continue;
      let collar = 0;
      const sx = x0 + x;
      const sy = y0 + y;
      const si = (sy * REF_W + sx) * 4;
      const r = raw[si];
      const g = raw[si + 1];
      const b = raw[si + 2];
      if (r < 150 || g < 160 || b < 150) continue;
      if (Math.max(r, g, b) > 232) continue;
      for (const [dx, dy] of [[0, -1], [-1, 0], [1, 0], [0, 1], [0, -2]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const name = NAMES[idx[ny * w + nx]];
        if (name === "collar" || name === "collar2") collar++;
      }
      if (collar >= 1) idx[y * w + x] = ID.tag;
    }
  }
  fillHoles(idx, w, h);
  smoothOrange(idx, w, h);
  smoothOrange(idx, w, h);
  keepMain(idx, w, h);
  silhouette(idx, w, h);
  relaxInteriorOutline(idx, w, h);
  ensureTag(idx, w, h);
  return { idx, w, h };
}

function keepMain(idx, w, h) {
  const seen = new Uint8Array(idx.length);
  let best = [];
  const laptopParts = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (!idx[start] || seen[start]) continue;
      const stack = [start];
      const cells = [];
      seen[start] = 1;
      let laptop = false;
      while (stack.length) {
        const i = stack.pop();
        cells.push(i);
        const name = NAMES[idx[i]];
        if (name === "laptop" || name === "screen" || name === "key") laptop = true;
        const cx = i % w;
        const cy = (i - cx) / w;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const ni = ny * w + nx;
          if (!idx[ni] || seen[ni]) continue;
          seen[ni] = 1;
          stack.push(ni);
        }
      }
      if (laptop) laptopParts.push(cells);
      if (cells.length > best.length) best = cells;
    }
  }
  const keep = new Uint8Array(idx.length);
  for (const i of best) keep[i] = 1;
  for (const cells of laptopParts) for (const i of cells) keep[i] = 1;
  for (let i = 0; i < idx.length; i++) if (!keep[i]) idx[i] = 0;
}

function relaxInteriorOutline(idx, w, h) {
  const next = idx.slice();
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      if (NAMES[idx[y * w + x]] !== "outline") continue;
      let empty = 0;
      const votes = new Map();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const value = idx[(y + dy) * w + x + dx];
        if (!value) empty++;
        else if (ORANGE.has(NAMES[value]) && NAMES[value] !== "outline") votes.set(value, (votes.get(value) ?? 0) + 1);
      }
      if (empty > 0) continue;
      let best = ID.shade;
      let bestN = 0;
      for (const [value, count] of votes) {
        if (count > bestN) {
          bestN = count;
          best = value;
        }
      }
      next[y * w + x] = best;
    }
  }
  idx.set(next);
}

function medianOrangeLuma(raw, sx, sy) {
  const tones = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const x = sx + dx;
      const y = sy + dy;
      if (x < 0 || y < 0 || x >= REF_W || y >= REF_H) continue;
      const i = (y * REF_W + x) * 4;
      const r = raw[i];
      const g = raw[i + 1];
      const b = raw[i + 2];
      if (r > 145 && r + 12 >= g && g > b + 12) tones.push(luma(r, g, b));
    }
  }
  tones.sort((a, b) => a - b);
  return tones[Math.floor(tones.length / 2)] ?? 0;
}

function fillHoles(idx, w, h) {
  const outside = new Uint8Array(idx.length);
  const stack = [];
  for (let x = 0; x < w; x++) {
    stack.push(x, 0, x, h - 1);
  }
  for (let y = 0; y < h; y++) stack.push(0, y, w - 1, y);
  for (let n = 0; n < stack.length; n += 2) {
    const x = stack[n];
    const y = stack[n + 1];
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const i = y * w + x;
    if (idx[i] || outside[i]) continue;
    outside[i] = 1;
    stack.push(x + 1, y, x - 1, y, x, y + 1, x, y - 1);
  }
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (idx[i] || outside[i]) continue;
      const votes = new Map();
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const v = idx[(y + dy) * w + x + dx];
          if (!v) continue;
          votes.set(v, (votes.get(v) ?? 0) + 1);
        }
      }
      let best = ID.base;
      let bestN = 0;
      for (const [value, count] of votes) {
        if (count > bestN) {
          bestN = count;
          best = value;
        }
      }
      idx[i] = best;
    }
  }
}

function smoothOrange(idx, w, h) {
  const next = idx.slice();
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const name = NAMES[idx[y * w + x]];
      if (!ORANGE.has(name)) continue;
      const votes = new Map();
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const value = idx[(y + dy) * w + x + dx];
          if (!ORANGE.has(NAMES[value])) continue;
          votes.set(value, (votes.get(value) ?? 0) + 1);
        }
      }
      let best = idx[y * w + x];
      let bestN = 0;
      for (const [value, count] of votes) {
        if (count > bestN) {
          bestN = count;
          best = value;
        }
      }
      if (bestN >= 5) next[y * w + x] = best;
    }
  }
  idx.set(next);
}

function silhouette(idx, w, h) {
  const next = idx.slice();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = idx[y * w + x];
      if (!v) continue;
      const name = NAMES[v];
      if (name === "eye" || name === "pupil" || name === "eyehi" || name === "collar" || name === "collar2" || name === "tag" || name === "laptop" || name === "screen" || name === "key") continue;
      const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1
        || !idx[y * w + x - 1] || !idx[y * w + x + 1] || !idx[(y - 1) * w + x] || !idx[(y + 1) * w + x];
      if (edge) next[y * w + x] = ID.outline;
    }
  }
  idx.set(next);
}

function ensureTag(idx, w, h) {
  let count = 0;
  let sumX = 0;
  let bottom = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const name = NAMES[idx[y * w + x]];
      if (name !== "collar" && name !== "collar2") continue;
      count++;
      sumX += x;
      if (y > bottom) bottom = y;
    }
  }
  if (count < 8) return;
  for (let i = 0; i < idx.length; i++) if (NAMES[idx[i]] === "tag") idx[i] = ID.light;
  const cx = Math.round(sumX / count);
  for (let dy = 1; dy <= 7; dy++) {
    for (let dx = -3; dx <= 2; dx++) {
      const x = cx + dx;
      const y = bottom + dy;
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const edge = dx === -3 || dx === 2 || dy === 1 || dy === 7;
      idx[y * w + x] = edge ? ID.outline : ID.tag;
    }
  }
}

function boundsOf(img) {
  let minX = img.w;
  let minY = img.h;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      if (!img.idx[y * img.w + x]) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return { minX, minY, maxX, maxY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

function clone(img) {
  return { idx: img.idx.slice(), w: img.w, h: img.h };
}

function closeEyes(img) {
  const next = clone(img);
  for (let i = 0; i < next.idx.length; i++) {
    const name = NAMES[next.idx[i]];
    if (name === "eye" || name === "pupil" || name === "eyehi") next.idx[i] = ID.shade;
  }
  for (let y = 1; y < next.h - 1; y++) {
    for (let x = 1; x < next.w - 1; x++) {
      if (NAMES[img.idx[y * img.w + x]] !== "pupil" && NAMES[img.idx[y * img.w + x]] !== "eye") continue;
      const above = NAMES[img.idx[(y - 1) * img.w + x]];
      if (above !== "eye" && above !== "pupil" && above !== "eyehi") next.idx[y * next.w + x] = ID.outline;
    }
  }
  return next;
}

function shiftRegion(img, pred, dx, dy) {
  const next = clone(img);
  const moved = [];
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      if (!pred(x, y, NAMES[img.idx[y * img.w + x]])) continue;
      moved.push(x, y);
      next.idx[y * img.w + x] = 0;
    }
  }
  for (let n = 0; n < moved.length; n += 2) {
    const x = moved[n];
    const y = moved[n + 1];
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= img.w || ny >= img.h) continue;
    next.idx[ny * img.w + nx] = img.idx[y * img.w + x];
  }
  for (let n = 0; n < moved.length; n += 2) {
    const x = moved[n];
    const y = moved[n + 1];
    if (next.idx[y * img.w + x]) continue;
    next.idx[y * img.w + x] = ID.base;
  }
  return next;
}

function twitchEar(img) {
  const box = boundsOf(img);
  const top = box.minY + Math.round(box.h * 0.22);
  const mid = Math.round((box.minX + box.maxX) / 2);
  return shiftRegion(img, (x, y, name) => y <= top && x < mid && (name === "outline" || name === "shade" || name === "mid" || name === "base"), 3, 1);
}

function moveTail(img, dx, dy) {
  const box = boundsOf(img);
  const x0 = box.minX + Math.round(box.w * 0.62);
  const y0 = box.minY + Math.round(box.h * 0.45);
  return shiftRegion(img, (x, y, name) => x >= x0 && y >= y0 && (name === "outline" || name === "shade" || name === "mid"), dx, dy);
}

function breath(img) {
  const box = boundsOf(img);
  const y0 = box.minY + Math.round(box.h * 0.42);
  const y1 = box.minY + Math.round(box.h * 0.62);
  return shiftRegion(img, (x, y, name) => y >= y0 && y <= y1 && (name === "highlight" || name === "light"), 0, 1);
}

const SOURCES = {
  idle: [22, 52, 86, 132],
  walk1: [950, 48, 170, 140],
  walk2: [1112, 46, 160, 140],
  walk3: [1278, 46, 170, 140],
  stretch: [1160, 220, 148, 145],
  stand: [1320, 230, 180, 140],
  groom1: [1070, 400, 110, 110],
  groom2: [1174, 408, 112, 110],
  groom3: [1284, 396, 100, 120],
  sleep: [558, 420, 140, 90],
  work1: [1076, 584, 188, 110],
  work2: [1342, 574, 172, 120],
  wait: [40, 770, 176, 186],
  done: [560, 760, 240, 200],
  error: [868, 820, 260, 140],
};

function traceAll(raw) {
  const sit = extract(raw, SOURCES.idle, false);
  const walks = [extract(raw, SOURCES.walk1, false), extract(raw, SOURCES.walk2, false), extract(raw, SOURCES.walk3, false)];
  const stretch = extract(raw, SOURCES.stretch, false);
  const stand = extract(raw, SOURCES.stand, false);
  const groom = [extract(raw, SOURCES.groom1, false), extract(raw, SOURCES.groom2, false), extract(raw, SOURCES.groom3, false)];
  const sleep = extract(raw, SOURCES.sleep, false);
  const workLook = extract(raw, SOURCES.work1, true);
  const workType = extract(raw, SOURCES.work2, true);
  const wait = extract(raw, SOURCES.wait, false);
  const done = extract(raw, SOURCES.done, false);
  const error = extract(raw, SOURCES.error, false);
  return {
    "idle-sit": sit,
    "work-look": workLook,
    "work-type": workType,
    "wait-up": wait,
    "done-high": done,
    "err-flat": error,
    "walk-1": walks[0],
    "walk-2": walks[1],
    "walk-3": walks[2],
    "stretch-1": stand,
    "stretch-2": stretch,
    "groom-1": groom[0],
    "groom-2": groom[1],
    "groom-3": groom[2],
    "sleep-1": sleep,
  };
}

function derivePlaced(placed, width, height) {
  const asImage = (idx) => ({ idx, w: width, h: height });
  const put = (name, img) => placed.set(name, img.idx);
  put("idle-breath", breath(asImage(placed.get("idle-sit").slice())));
  put("idle-blink", closeEyes(asImage(placed.get("idle-sit").slice())));
  put("idle-ear", twitchEar(asImage(placed.get("idle-sit").slice())));
  put("idle-tail-a", moveTail(asImage(placed.get("idle-sit").slice()), 3, -2));
  put("idle-tail-b", moveTail(asImage(placed.get("idle-sit").slice()), -2, 2));
  put("work-blink", closeEyes(asImage(placed.get("work-look").slice())));
  put("wait-blink", closeEyes(asImage(placed.get("wait-up").slice())));
  put("wait-glance", shiftRegion(asImage(placed.get("wait-up").slice()), (_x, _y, name) => name === "pupil" || name === "eyehi", 2, 0));
  put("done-rise", moveTail(asImage(placed.get("done-high").slice()), -3, 4));
  put("done-settle", moveTail(asImage(placed.get("done-high").slice()), 2, 2));
  put("err-squint", closeEyes(asImage(placed.get("err-flat").slice())));
  put("err-flick", moveTail(asImage(placed.get("err-flat").slice()), 4, -2));
  put("err-aside", shiftRegion(asImage(placed.get("err-flat").slice()), (x, _y, name) => (name === "pupil" || name === "eyehi") && x > width * 0.45, 2, 0));
  put("walk-4", asImage(placed.get("walk-2").slice()));
  put("stretch-3", asImage(placed.get("stretch-1").slice()));
  put("sleep-2", breath(asImage(placed.get("sleep-1").slice())));
}

function anchorOf(img) {
  const box = boundsOf(img);
  let n = 0;
  let sx = 0;
  let sy = 0;
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      const name = NAMES[img.idx[y * img.w + x]];
      if (name !== "collar" && name !== "collar2") continue;
      n++;
      sx += x;
      sy += y;
    }
  }
  if (n > 8) return { x: sx / n, y: sy / n, box };
  return { x: (box.minX + box.maxX) / 2, y: box.maxY, box };
}

function toRgba(idx, w, h) {
  const rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < idx.length; i++) {
    const color = PALETTE[NAMES[idx[i]]];
    if (!color) continue;
    rgba[i * 4] = color[0];
    rgba[i * 4 + 1] = color[1];
    rgba[i * 4 + 2] = color[2];
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

function placeAll(frames, width, height, groundInset = 4) {
  const ground = height - groundInset;
  const placed = new Map();
  for (const [name, img] of Object.entries(frames)) {
    const anchor = anchorOf(img);
    const box = anchor.box;
    let dx = Math.round(width / 2 - anchor.x);
    const dy = ground - box.maxY;
    if (box.minX + dx < 2) dx += 2 - (box.minX + dx);
    if (box.maxX + dx > width - 3) dx -= box.maxX + dx - (width - 3);
    const idx = new Uint8Array(width * height);
    for (let y = 0; y < img.h; y++) {
      for (let x = 0; x < img.w; x++) {
        const v = img.idx[y * img.w + x];
        if (!v) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        idx[ny * width + nx] = v;
      }
    }
    placed.set(name, idx);
  }
  return placed;
}

function unionBounds(placed, width, height) {
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  for (const idx of placed.values()) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!idx[y * width + x]) continue;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { minX, minY, maxX, maxY };
}

const FONT = {
  A: ["01110", "10001", "11111", "10001", "10001"],
  B: ["11110", "10001", "11110", "10001", "11110"],
  C: ["01111", "10000", "10000", "10000", "01111"],
  D: ["11110", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "11110", "10000", "11111"],
  F: ["11111", "10000", "11110", "10000", "10000"],
  G: ["01111", "10000", "10111", "10001", "01111"],
  H: ["10001", "10001", "11111", "10001", "10001"],
  I: ["11111", "00100", "00100", "00100", "11111"],
  K: ["10001", "10010", "11100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001"],
  O: ["01110", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "11110", "10000", "10000"],
  R: ["11110", "10001", "11110", "10010", "10001"],
  S: ["01111", "10000", "01110", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "01110"],
  W: ["10001", "10001", "10101", "11011", "10001"],
  Y: ["10001", "01010", "00100", "00100", "00100"],
  " ": ["00000", "00000", "00000", "00000", "00000"],
};

function drawLabel(dest, dw, text, x, y) {
  let cursor = x;
  for (const char of text) {
    const glyph = FONT[char] ?? FONT[" "];
    glyph.forEach((row, gy) => {
      for (let gx = 0; gx < row.length; gx++) {
        if (row[gx] !== "1") continue;
        const di = ((y + gy) * dw + cursor + gx) * 4;
        dest[di] = 90;
        dest[di + 1] = 62;
        dest[di + 2] = 36;
        dest[di + 3] = 255;
      }
    });
    cursor += 6;
  }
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

function blit(dest, dw, src, sw, sh, dx, dy) {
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

function scaleNearest(src, sw, sh, factor) {
  const dw = sw * factor;
  const dh = sh * factor;
  const out = Buffer.alloc(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy = Math.floor(y / factor);
    for (let x = 0; x < dw; x++) {
      const sx = Math.floor(x / factor);
      const si = (sy * sw + sx) * 4;
      const di = (y * dw + x) * 4;
      out[di] = src[si];
      out[di + 1] = src[si + 1];
      out[di + 2] = src[si + 2];
      out[di + 3] = src[si + 3];
    }
  }
  return out;
}

const groups = [
  ["IDLE", ["idle-sit", "idle-breath", "idle-blink", "idle-ear", "idle-tail-a", "idle-tail-b"]],
  ["WORKING", ["work-look", "work-type", "work-blink"]],
  ["WAITING", ["wait-up", "wait-blink", "wait-glance"]],
  ["DONE", ["done-rise", "done-high", "done-settle"]],
  ["ERROR", ["err-flat", "err-squint", "err-flick", "err-aside"]],
  ["WALK", ["walk-1", "walk-2", "walk-3", "walk-4"]],
  ["STRETCH", ["stretch-1", "stretch-2", "stretch-3"]],
  ["GROOM", ["groom-1", "groom-2", "groom-3"]],
  ["SLEEP", ["sleep-1", "sleep-2"]],
];

function scaleIndex(img, factor) {
  const dw = Math.max(1, Math.round(img.w * factor));
  const dh = Math.max(1, Math.round(img.h * factor));
  if (dw === img.w && dh === img.h) return img;
  const idx = new Uint8Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(img.h - 1, Math.floor((y * img.h) / dh));
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(img.w - 1, Math.floor((x * img.w) / dw));
      idx[y * dw + x] = img.idx[sy * img.w + sx];
    }
  }
  return { idx, w: dw, h: dh };
}

/**
 * The sheet draws the small panels (idle, groom, walk, stretch, sleep) at one
 * size and the large panels (waiting, completed, error) at another. Scale the
 * small drawings up to the waiting cat. Groom stays a crouched sit, so its
 * box is shorter, but the cat matches. Work is a lie; match its body
 * thickness to the error lie. Done is already the large standing scale.
 */
function normalizeScales(frames) {
  const idleH = boundsOf(frames["idle-sit"]).h;
  const waitH = boundsOf(frames["wait-up"]).h;
  const small = waitH / idleH;
  const errorH = boundsOf(frames["err-flat"]).h;
  const workH = Math.max(boundsOf(frames["work-look"]).h, boundsOf(frames["work-type"]).h);
  const work = errorH / workH;
  const factorFor = (name) => {
    if (name === "wait-up" || name === "done-high" || name === "err-flat") return 1;
    if (name.startsWith("work")) return work;
    return small;
  };
  const scaled = {};
  for (const [name, img] of Object.entries(frames)) {
    const factor = factorFor(name);
    scaled[name] = scaleIndex(img, factor);
    const box = boundsOf(scaled[name]);
    console.log(`${name} x${factor.toFixed(3)} -> ${box.w}x${box.h}`);
    if (box.w < 8) throw new Error(`empty trace ${name}`);
  }
  return scaled;
}

const DARK = new Set(["outline", "laptop", "pupil", "screen", "key"]);

function stripLooseDark(idx, w, h) {
  const seen = new Uint8Array(idx.length);
  for (let start = 0; start < idx.length; start++) {
    if (!idx[start] || seen[start]) continue;
    const stack = [start];
    const cells = [];
    seen[start] = 1;
    let dark = true;
    while (stack.length) {
      const i = stack.pop();
      cells.push(i);
      if (!DARK.has(NAMES[idx[i]])) dark = false;
      const x = i % w;
      const y = (i - x) / w;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const ni = ny * w + nx;
        if (!idx[ni] || seen[ni]) continue;
        seen[ni] = 1;
        stack.push(ni);
      }
    }
    if (dark && cells.length < 12) {
      for (const i of cells) idx[i] = 0;
    }
  }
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
  for (const [name, idx] of placed) {
    const next = new Uint8Array(dw * dh);
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const value = idx[y * width + x];
        if (value) next[(y - top) * dw + (x - left)] = value;
      }
    }
    fitted.set(name, next);
  }
  return { placed: fitted, width: dw, height: dh, union };
}

function main() {
  const raw = loadReference();
  const traced = normalizeScales(traceAll(raw));
  let maxW = 0;
  let maxH = 0;
  for (const img of Object.values(traced)) {
    const box = boundsOf(img);
    maxW = Math.max(maxW, box.w);
    maxH = Math.max(maxH, box.h);
  }
  const canvasW = maxW + 64;
  const canvasH = maxH + 64;
  const placed = placeAll(traced, canvasW, canvasH, 20);
  stripLooseDark(placed.get("work-look"), canvasW, canvasH);
  stripLooseDark(placed.get("work-type"), canvasW, canvasH);
  derivePlaced(placed, canvasW, canvasH);
  const fitted = fitFrame(placed, canvasW, canvasH);
  const width = fitted.width;
  const height = fitted.height;
  const union = unionBounds(fitted.placed, width, height);
  console.log(`frame ${width}x${height} content ${maxW}x${maxH} union ${union.minX},${union.minY}-${union.maxX},${union.maxY}`);
  for (const name of ["idle-sit", "wait-up", "groom-1", "groom-2", "groom-3", "walk-1", "sleep-1", "work-look", "done-high", "err-flat", "stretch-2"]) {
    const box = boundsOf({ idx: fitted.placed.get(name), w: width, h: height });
    console.log(`  placed ${name} ${box.w}x${box.h} feet ${box.maxY} top ${box.minY}`);
  }

  const frames = fitted.placed;
  mkdirSync(spriteDir, { recursive: true });
  mkdirSync(previewDir, { recursive: true });
  mkdirSync(storeMedia, { recursive: true });
  for (const [name, idx] of frames) {
    const png = encodePng(width, height, toRgba(idx, width, height));
    writeFileSync(path.join(spriteDir, `${name}.png`), png);
  }

  const scaleFactor = 2;
  const cellW = width * scaleFactor;
  const cellH = height * scaleFactor;
  const labelW = 78;
  const gap = 8;
  const rowH = cellH + 22;
  const sheetW = labelW + groups[0][1].length * (cellW + gap) + gap;
  const sheetH = groups.length * rowH + gap;
  const sheet = checker(sheetW, sheetH, 8);
  groups.forEach(([label, names], row) => {
    const y = gap + row * rowH;
    drawLabel(sheet, sheetW, label, 8, y + 4);
    names.forEach((name, col) => {
      const x = labelW + col * (cellW + gap);
      blit(sheet, sheetW, scaleNearest(toRgba(frames.get(name), width, height), width, height, scaleFactor), cellW, cellH, x, y + 16);
    });
  });

  const idleLarge = onBackdrop(scaleNearest(toRgba(frames.get("idle-sit"), width, height), width, height, 2), width * 2, height * 2, 244, 239, 230);
  const desktop = onBackdrop(scaleNearest(toRgba(frames.get("idle-sit"), width, height), width, height, 1), width, height, 244, 239, 230);

  const refRaw = raw;
  const dw = 920;
  const dh = Math.round((REF_H / REF_W) * dw);
  const small = Buffer.alloc(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(REF_H - 1, Math.floor((y * REF_H) / dh));
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(REF_W - 1, Math.floor((x * REF_W) / dw));
      const si = (sy * REF_W + sx) * 4;
      const di = (y * dw + x) * 4;
      small[di] = refRaw[si];
      small[di + 1] = refRaw[si + 1];
      small[di + 2] = refRaw[si + 2];
      small[di + 3] = 255;
    }
  }
  const stripNames = ["idle-sit", "walk-1", "stretch-2", "groom-2", "sleep-1", "work-look", "wait-up", "done-high", "err-flat"];
  const versusW = Math.max(dw, stripNames.length * (width + 12) + 24);
  const versusH = dh + height + 64;
  const versus = Buffer.alloc(versusW * versusH * 4, 244);
  for (let i = 3; i < versus.length; i += 4) versus[i] = 255;
  blit(versus, versusW, small, dw, dh, Math.floor((versusW - dw) / 2), 8);
  drawLabel(versus, versusW, "SPRITES", 16, dh + 16);
  stripNames.forEach((name, index) => {
    blit(versus, versusW, toRgba(frames.get(name), width, height), width, height, 16 + index * (width + 12), dh + 32);
  });

  const previews = {
    "dinosaurio-idle.png": encodePng(width * 2, height * 2, idleLarge),
    "dinosaurio-contact-sheet.png": encodePng(sheetW, sheetH, sheet),
    "dinosaurio-desktop-size.png": encodePng(width, height, desktop),
    "dinosaurio-vs-reference.png": encodePng(versusW, versusH, versus),
  };
  for (const [name, png] of Object.entries(previews)) {
    writeFileSync(path.join(previewDir, name), png);
    writeFileSync(path.join(storeMedia, name), png);
    console.log(`preview ${name} ${png.length}`);
  }
  console.log(`FRAME ${width}x${height}`);
}

function onBackdrop(rgba, width, height, red, green, blue) {
  const out = Buffer.alloc(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const alpha = rgba[i + 3] / 255;
    out[i] = Math.round(rgba[i] * alpha + red * (1 - alpha));
    out[i + 1] = Math.round(rgba[i + 1] * alpha + green * (1 - alpha));
    out[i + 2] = Math.round(rgba[i + 2] * alpha + blue * (1 - alpha));
    out[i + 3] = 255;
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
