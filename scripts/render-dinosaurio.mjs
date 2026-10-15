/**
 * Draws Dinosaurio's original pixel frames and writes transparent PNGs.
 *
 * The concept sheet is a pose reference, not a sprite sheet. These frames are
 * drawn here. Run `node scripts/render-dinosaurio.mjs` after adding a pose,
 * then register the file in src/pet/catalog.mjs.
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

const SIZE = 64;
const OUT = 1;
const FUR = 2;
const LIGHT = 3;
const DARK = 4;
const DEEP = 5;
const INNER = 6;
const EYE = 7;
const PUPIL = 8;
const EYEHI = 9;
const NOSE = 10;
const COLLAR = 11;
const COLLAR2 = 12;
const TAG = 13;
const LAPTOP = 14;
const SCREEN = 15;
const KEY = 16;
const PROMPT = 17;

const COLOR = {
  [OUT]: [58, 32, 14, 255],
  [FUR]: [224, 122, 34, 255],
  [LIGHT]: [240, 164, 68, 255],
  [DARK]: [176, 78, 22, 255],
  [DEEP]: [122, 52, 16, 255],
  [INNER]: [186, 86, 28, 255],
  [EYE]: [42, 140, 54, 255],
  [PUPIL]: [14, 40, 20, 255],
  [EYEHI]: [150, 210, 110, 255],
  [NOSE]: [150, 62, 20, 255],
  [COLLAR]: [36, 104, 186, 255],
  [COLLAR2]: [20, 58, 120, 255],
  [TAG]: [214, 164, 64, 255],
  [LAPTOP]: [44, 49, 56, 255],
  [SCREEN]: [18, 42, 30, 255],
  [KEY]: [90, 98, 110, 255],
  [PROMPT]: [110, 190, 118, 255],
};

const EAR_NEAR = ["..o..", ".olo.", "olilo", "olilo", "oliio", "oimio", "mmmmm", "mmmmm"];
const EAR_FAR = [".o.", "olo", "oio", "mmm"];
const EAR_FLAT = ["ooooooo", "oliiiio", "mmmmmmm"];

function blank() {
  return new Uint8Array(SIZE * SIZE);
}

function at(buf, x, y) {
  x = Math.round(x);
  y = Math.round(y);
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return 0;
  return buf[y * SIZE + x];
}

function put(buf, x, y, value) {
  x = Math.round(x);
  y = Math.round(y);
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE || !value) return;
  buf[y * SIZE + x] = value;
}

function fillPoly(buf, points, value) {
  if (!points || points.length < 3) return;
  let minY = SIZE;
  let maxY = 0;
  for (const point of points) {
    minY = Math.min(minY, Math.floor(point.y));
    maxY = Math.max(maxY, Math.ceil(point.y));
  }
  minY = Math.max(0, minY);
  maxY = Math.min(SIZE - 1, maxY);
  for (let y = minY; y <= maxY; y++) {
    const nodes = [];
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const a = points[i];
      const b = points[j];
      if ((a.y < y && b.y >= y) || (b.y < y && a.y >= y)) {
        nodes.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
      }
    }
    nodes.sort((p, q) => p - q);
    for (let i = 0; i + 1 < nodes.length; i += 2) {
      for (let x = Math.ceil(nodes[i]); x <= Math.floor(nodes[i + 1]); x++) put(buf, x, y, value);
    }
  }
}

function ribbon(points, startW, endW) {
  const left = [];
  const right = [];
  for (let i = 0; i < points.length; i++) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    const t = points.length === 1 ? 0 : i / (points.length - 1);
    const w = startW + (endW - startW) * t;
    const px = (-dy / len) * w;
    const py = (dx / len) * w;
    left.push({ x: points[i].x + px, y: points[i].y + py });
    right.push({ x: points[i].x - px, y: points[i].y - py });
  }
  return [...left, ...right.reverse()];
}

function limb(hip, knee, paw, width) {
  return [ribbon([hip, knee], width, width * 0.86), ribbon([knee, paw], width * 0.86, width * 0.72)];
}

function paw(point, width) {
  return [
    { x: point.x - width, y: point.y - 2 },
    { x: point.x + width + 1, y: point.y - 2 },
    { x: point.x + width + 1, y: point.y + 1 },
    { x: point.x - width, y: point.y + 1 },
  ];
}

function outline(buf) {
  const next = buf.slice();
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (!buf[y * SIZE + x]) continue;
      if (!at(buf, x - 1, y) || !at(buf, x + 1, y) || !at(buf, x, y - 1) || !at(buf, x, y + 1)) {
        next[y * SIZE + x] = OUT;
      }
    }
  }
  buf.set(next);
}

function isBody(value) {
  return value === FUR || value === LIGHT || value === DARK || value === DEEP;
}

function shade(buf) {
  const next = buf.slice();
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (buf[y * SIZE + x] !== FUR) continue;
      let up = 1;
      while (up < 16 && isBody(at(buf, x, y - up))) up += 1;
      let down = 1;
      while (down < 16 && isBody(at(buf, x, y + down))) down += 1;
      if (up <= 2) next[y * SIZE + x] = LIGHT;
      else if (down <= 3 || down + 1 < up) next[y * SIZE + x] = DARK;
    }
  }
  buf.set(next);
}

function stampRows(buf, rows, anchor, map) {
  const width = rows[0].length;
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const value = map[row[x]];
      if (!value) continue;
      put(buf, anchor.x + x - Math.floor(width / 2), anchor.y + y, value);
    }
  });
}

function paintEar(buf, pose) {
  const map = { o: OUT, l: LIGHT, i: INNER, m: FUR };
  if (pose.flatEar) {
    stampRows(buf, EAR_FLAT, { x: pose.earNear.x + 2, y: pose.earNear.y + 4 }, map);
    return;
  }
  stampRows(buf, EAR_FAR, pose.earFar, map);
  stampRows(buf, EAR_NEAR, pt(pose.earNear.x, pose.earNear.y - 2), map);
}

function paintEye(buf, pose) {
  const { x, y } = pose.eye;
  if (pose.blink) {
    for (let i = -2; i <= 2; i++) put(buf, x + i, y + 1, OUT);
    return;
  }
  if (pose.squint) {
    for (let i = -2; i <= 2; i++) put(buf, x + i, y + 1, OUT);
    put(buf, x - 1, y + 2, EYE);
    put(buf, x, y + 2, PUPIL);
    put(buf, x + 1, y + 2, EYE);
    return;
  }
  const look = pose.look ?? 0;
  for (let dy = 0; dy < 3; dy++) {
    for (let dx = -1; dx <= 1; dx++) put(buf, x + dx, y + dy, EYE);
  }
  put(buf, x + look, y + 1, PUPIL);
  put(buf, x + 1, y, EYEHI);
  for (let dx = -2; dx <= 2; dx++) {
    if (!at(buf, x + dx, y - 1)) put(buf, x + dx, y - 1, OUT);
    if (!at(buf, x + dx, y + 3)) put(buf, x + dx, y + 3, OUT);
  }
}

function paintNose(buf, pose) {
  const x = pose.nose.x;
  const y = pose.nose.y;
  if (at(buf, x, y)) put(buf, x, y, NOSE);
  if (at(buf, x, y + 1)) put(buf, x, y + 1, NOSE);
}

function paintCollar(buf, pose) {
  const { x, y } = pose.collar;
  for (let i = 0; i < 6; i++) {
    if (at(buf, x + i, y)) put(buf, x + i, y, COLLAR2);
    if (at(buf, x + i, y + 1)) put(buf, x + i, y + 1, COLLAR);
  }
  if (at(buf, x + 2, y + 2)) put(buf, x + 2, y + 2, TAG);
  if (at(buf, x + 3, y + 2)) put(buf, x + 3, y + 2, TAG);
}

function paintLaptop(buf, origin, typed) {
  const { x, y } = origin;
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 12; col++) {
      const screen = row > 0 && row < 6 && col > 0 && col < 11;
      put(buf, x + col, y + row, screen ? SCREEN : LAPTOP);
    }
  }
  if (typed) put(buf, x + 3, y + 3, PROMPT);
  for (let col = -1; col < 14; col++) put(buf, x + col, y + 8, LAPTOP);
  put(buf, x + 3, y + 8, KEY);
  put(buf, x + 6, y + 8, KEY);
  put(buf, x + 9, y + 8, KEY);
}

function paintLeg(buf, joints, width, color) {
  for (const part of limb(joints[0], joints[1], joints[2], width)) fillPoly(buf, part, color);
  fillPoly(buf, paw(joints[2], width + 0.4), color);
}

function drawPose(pose) {
  const buf = blank();
  fillPoly(buf, ribbon(pose.tail, pose.tailW ?? 3.3, 1.15), DARK);
  paintLeg(buf, pose.hindFar, 3.0, DEEP);
  paintLeg(buf, pose.frontFar, 2.8, DEEP);
  fillPoly(buf, pose.body, FUR);
  paintLeg(buf, pose.hindNear, 3.2, DARK);
  paintLeg(buf, pose.frontNear, 3.0, DARK);
  fillPoly(buf, pose.head, FUR);
  outline(buf);
  shade(buf);
  paintEar(buf, pose);
  paintEye(buf, pose);
  paintNose(buf, pose);
  paintCollar(buf, pose);
  if (pose.laptop) paintLaptop(buf, pose.laptop, pose.typed);
  return buf;
}

function toRgba(buf) {
  const rgba = Buffer.alloc(SIZE * SIZE * 4);
  for (let i = 0; i < buf.length; i++) {
    const color = COLOR[buf[i]];
    if (!color) continue;
    rgba[i * 4] = color[0];
    rgba[i * 4 + 1] = color[1];
    rgba[i * 4 + 2] = color[2];
    rgba[i * 4 + 3] = color[3];
  }
  return rgba;
}

function pt(x, y) {
  return { x, y };
}

function shift(points, dx, dy) {
  return points.map((point) => pt(point.x + dx, point.y + dy));
}

function nudge(pose, dx, dy) {
  const next = clone(pose);
  for (const key of ["tail", "body", "head", "hindFar", "hindNear", "frontFar", "frontNear"]) {
    next[key] = shift(next[key], dx, dy);
  }
  for (const key of ["earFar", "earNear", "eye", "nose", "collar"]) {
    next[key] = pt(next[key].x + dx, next[key].y + dy);
  }
  return next;
}

const sitTail = [pt(18, 40), pt(12, 48), pt(18, 55), pt(30, 57), pt(40, 52)];
const sitTailA = [pt(18, 40), pt(10, 46), pt(16, 54), pt(28, 56), pt(36, 50)];
const sitTailB = [pt(20, 40), pt(14, 50), pt(24, 56), pt(36, 55), pt(44, 48)];
const tailHigh = [pt(18, 38), pt(12, 26), pt(14, 14), pt(22, 6)];
const tailHigher = [pt(18, 36), pt(10, 22), pt(16, 8), pt(26, 4)];
const tailLow = [pt(16, 44), pt(10, 50), pt(8, 56)];

const sit = {
  tail: sitTail,
  hindFar: [pt(24, 42), pt(22, 50), pt(30, 57)],
  frontFar: [pt(36, 40), pt(36, 50), pt(36, 57)],
  body: [pt(20, 34), pt(28, 30), pt(38, 32), pt(42, 40), pt(40, 50), pt(30, 54), pt(20, 50), pt(16, 42)],
  hindNear: [pt(22, 44), pt(18, 52), pt(26, 57)],
  frontNear: [pt(40, 42), pt(44, 50), pt(46, 57)],
  head: [pt(34, 26), pt(40, 20), pt(48, 18), pt(54, 22), pt(55, 28), pt(52, 33), pt(44, 35), pt(36, 32), pt(32, 26)],
  earFar: pt(40, 16),
  earNear: pt(48, 13),
  eye: pt(50, 24),
  nose: pt(53, 28),
  collar: pt(38, 36),
};

function clone(pose) {
  return structuredClone(pose);
}

function withSit(mods = {}) {
  const pose = clone(sit);
  if (mods.blink) pose.blink = true;
  if (mods.squint) pose.squint = true;
  if (mods.look) pose.look = mods.look;
  if (mods.flatEar) pose.flatEar = true;
  if (mods.ear) pose.earNear = pt(pose.earNear.x + 1, pose.earNear.y - 2);
  if (mods.earsUp) {
    pose.earNear = pt(pose.earNear.x, pose.earNear.y - 2);
    pose.earFar = pt(pose.earFar.x, pose.earFar.y - 2);
    pose.head = shift(pose.head, 0, -1);
  }
  if (mods.breath) {
    pose.body = pose.body.map((point, index) => (index >= 4 ? pt(point.x, point.y + 1) : point));
  }
  if (mods.tail) pose.tail = mods.tail;
  if (mods.frontNear) pose.frontNear = mods.frontNear;
  return pose;
}

const standBody = [pt(16, 26), pt(28, 22), pt(40, 24), pt(44, 30), pt(42, 38), pt(30, 40), pt(18, 38), pt(14, 32)];
const standHead = [pt(40, 24), pt(44, 19), pt(50, 18), pt(54, 22), pt(55, 27), pt(53, 32), pt(48, 33), pt(42, 31), pt(38, 26)];

function walking(legs, bob = 0) {
  const pose = {
    tail: [pt(18, 28), pt(12, 20), pt(10, 12), pt(16, 6)].map((point) => pt(point.x, point.y + bob)),
    hindFar: shift(legs.hindFar, 0, bob),
    frontFar: shift(legs.frontFar, 0, bob),
    body: shift(standBody, 0, bob),
    hindNear: shift(legs.hindNear, 0, bob),
    frontNear: shift(legs.frontNear, 0, bob),
    head: shift(standHead, 0, bob),
    earFar: pt(44, 16 + bob),
    earNear: pt(50, 13 + bob),
    eye: pt(52, 22 + bob),
    nose: pt(53, 27 + bob),
    collar: pt(42, 33 + bob),
    tailW: 3.2,
  };
  return pose;
}

const frames = {
  "idle-sit": withSit(),
  "idle-breath": withSit({ breath: true }),
  "idle-blink": withSit({ blink: true }),
  "idle-ear": withSit({ ear: true }),
  "idle-tail-a": withSit({ tail: sitTailA }),
  "idle-tail-b": withSit({ tail: sitTailB }),
  "work-look": {
    ...withSit(),
    tail: [pt(16, 44), pt(12, 36), pt(14, 28), pt(20, 24)],
    body: [pt(16, 40), pt(28, 38), pt(42, 40), pt(46, 46), pt(42, 52), pt(28, 54), pt(16, 52), pt(12, 46)],
    hindFar: [pt(20, 48), pt(22, 52), pt(26, 56)],
    hindNear: [pt(18, 48), pt(16, 52), pt(20, 56)],
    frontFar: [pt(36, 48), pt(38, 52), pt(40, 56)],
    frontNear: [pt(40, 46), pt(44, 50), pt(46, 55)],
    head: shift(sit.head, 2, 8),
    earFar: pt(42, 24),
    earNear: pt(50, 21),
    eye: pt(52, 32),
    nose: pt(54, 36),
    collar: pt(40, 42),
    laptop: pt(46, 40),
    typed: false,
  },
  "work-type": null,
  "work-blink": null,
  "wait-up": withSit({ earsUp: true }),
  "wait-blink": withSit({ earsUp: true, blink: true }),
  "wait-glance": withSit({ earsUp: true, look: -1 }),
  "done-rise": withSit({ tail: tailHigh, earsUp: true }),
  "done-high": withSit({ tail: tailHigher, earsUp: true }),
  "done-settle": withSit({ tail: sitTailB }),
  "err-flat": withSit({ flatEar: true, tail: tailLow }),
  "err-squint": withSit({ flatEar: true, squint: true, tail: tailLow }),
  "err-flick": withSit({ flatEar: true, tail: [pt(16, 46), pt(8, 52), pt(4, 48), pt(8, 44)] }),
  "err-aside": withSit({ flatEar: true, look: -1, squint: true, tail: tailLow }),
  "walk-1": walking({
    hindFar: [pt(24, 36), pt(30, 46), pt(34, 57)],
    frontFar: [pt(36, 38), pt(32, 48), pt(28, 57)],
    hindNear: [pt(20, 36), pt(14, 46), pt(10, 57)],
    frontNear: [pt(38, 36), pt(44, 46), pt(50, 57)],
  }),
  "walk-2": walking({
    hindFar: [pt(22, 36), pt(22, 46), pt(22, 57)],
    frontFar: [pt(34, 38), pt(34, 48), pt(34, 57)],
    hindNear: [pt(20, 36), pt(20, 46), pt(18, 57)],
    frontNear: [pt(38, 36), pt(40, 48), pt(42, 57)],
  }, -1),
  "walk-3": walking({
    hindFar: [pt(24, 36), pt(18, 46), pt(14, 57)],
    frontFar: [pt(36, 38), pt(42, 48), pt(48, 57)],
    hindNear: [pt(20, 36), pt(28, 46), pt(32, 57)],
    frontNear: [pt(38, 36), pt(34, 48), pt(30, 57)],
  }),
  "walk-4": walking({
    hindFar: [pt(23, 36), pt(24, 46), pt(26, 57)],
    frontFar: [pt(35, 38), pt(34, 48), pt(32, 57)],
    hindNear: [pt(20, 36), pt(18, 46), pt(16, 57)],
    frontNear: [pt(38, 36), pt(40, 48), pt(44, 57)],
  }, -1),
  "stretch-1": withSit({
    tail: [pt(18, 36), pt(14, 28), pt(16, 20)],
    frontNear: [pt(42, 44), pt(50, 50), pt(56, 56)],
    frontFar: [pt(38, 44), pt(46, 52), pt(52, 57)],
  }),
  "stretch-2": nudge({
    tail: [pt(22, 18), pt(24, 8), pt(30, 4)],
    hindFar: [pt(24, 30), pt(26, 44), pt(30, 57)],
    frontFar: [pt(36, 40), pt(46, 50), pt(54, 56)],
    body: [pt(18, 22), pt(28, 28), pt(40, 38), pt(46, 44), pt(40, 48), pt(26, 42), pt(16, 36), pt(14, 28)],
    hindNear: [pt(20, 32), pt(16, 46), pt(18, 57)],
    frontNear: [pt(42, 42), pt(52, 50), pt(60, 55)],
    head: [pt(46, 40), pt(50, 36), pt(56, 38), pt(60, 44), pt(58, 50), pt(52, 52), pt(46, 48), pt(44, 44)],
    earFar: pt(50, 34),
    earNear: pt(54, 32),
    eye: pt(56, 42),
    nose: pt(58, 46),
    collar: pt(48, 48),
    tailW: 2.8,
  }, -4, 0),
  "stretch-3": withSit({ tail: tailHigh }),
  "groom-1": withSit({ frontNear: [pt(40, 40), pt(46, 32), pt(50, 26)] }),
  "groom-2": withSit({ frontNear: [pt(40, 40), pt(48, 30), pt(52, 26)], blink: true }),
  "groom-3": withSit({ frontNear: [pt(40, 38), pt(46, 24), pt(50, 16)] }),
  "sleep-1": {
    tail: [pt(18, 46), pt(14, 54), pt(28, 58), pt(42, 54), pt(44, 46)],
    hindFar: [pt(22, 48), pt(24, 54), pt(30, 57)],
    frontFar: [pt(34, 48), pt(38, 54), pt(42, 57)],
    body: [pt(16, 42), pt(28, 38), pt(40, 40), pt(46, 46), pt(44, 54), pt(30, 56), pt(18, 54), pt(14, 48)],
    hindNear: [pt(20, 48), pt(18, 54), pt(24, 57)],
    frontNear: [pt(36, 46), pt(40, 52), pt(44, 56)],
    head: [pt(40, 40), pt(46, 36), pt(52, 38), pt(56, 44), pt(54, 50), pt(48, 52), pt(42, 48), pt(38, 44)],
    earFar: pt(44, 36),
    earNear: pt(50, 34),
    eye: pt(52, 42),
    nose: pt(54, 46),
    collar: pt(42, 48),
    blink: true,
  },
  "sleep-2": null,
};

frames["work-type"] = {
  ...clone(frames["work-look"]),
  typed: true,
  frontNear: [pt(40, 46), pt(46, 44), pt(50, 46)],
};
frames["work-blink"] = { ...clone(frames["work-look"]), blink: true };
frames["sleep-2"] = {
  ...clone(frames["sleep-1"]),
  body: frames["sleep-1"].body.map((point, index) => (index >= 4 ? pt(point.x, point.y + 1) : point)),
};

const order = Object.keys(frames);

mkdirSync(spriteDir, { recursive: true });
const rendered = new Map();
for (const name of order) {
  const rgba = toRgba(drawPose(frames[name]));
  rendered.set(name, rgba);
  writeFileSync(path.join(spriteDir, `${name}.png`), encodePng(SIZE, SIZE, rgba));
  const bounds = boundsOf(rgba);
  const edge = bounds.minX < 1 || bounds.minY < 1 || bounds.maxX > SIZE - 2 || bounds.maxY > SIZE - 2;
  console.log(`${name} bounds ${bounds.minX},${bounds.minY} ${bounds.maxX},${bounds.maxY}${edge ? " CLIP" : ""}`);
}

function boundsOf(rgba) {
  let minX = SIZE;
  let minY = SIZE;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (rgba[(y * SIZE + x) * 4 + 3] === 0) continue;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return { minX, minY, maxX, maxY };
}

function scale(rgba, factor) {
  const dw = SIZE * factor;
  const dh = SIZE * factor;
  const out = Buffer.alloc(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy = Math.floor(y / factor);
    for (let x = 0; x < dw; x++) {
      const sx = Math.floor(x / factor);
      const si = (sy * SIZE + sx) * 4;
      const di = (y * dw + x) * 4;
      out[di] = rgba[si];
      out[di + 1] = rgba[si + 1];
      out[di + 2] = rgba[si + 2];
      out[di + 3] = rgba[si + 3];
    }
  }
  return out;
}

function blit(dest, dw, src, sw, sh, dx, dy) {
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const si = (y * sw + x) * 4;
      if (src[si + 3] === 0) continue;
      const tx = dx + x;
      const ty = dy + y;
      if (tx < 0 || ty < 0 || tx >= dw) continue;
      const di = (ty * dw + tx) * 4;
      dest[di] = src[si];
      dest[di + 1] = src[si + 1];
      dest[di + 2] = src[si + 2];
      dest[di + 3] = 255;
    }
  }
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
        dest[di] = 58;
        dest[di + 1] = 32;
        dest[di + 2] = 14;
        dest[di + 3] = 255;
      }
    });
    cursor += 6;
  }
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

function contactSheet() {
  const scaleFactor = 2;
  const cell = SIZE * scaleFactor;
  const labelW = 78;
  const gap = 8;
  const rowH = cell + 22;
  const width = labelW + groups[0][1].length * (cell + gap) + gap;
  const height = groups.length * rowH + gap;
  const board = checker(width, height, 8);
  groups.forEach(([label, names], row) => {
    const y = gap + row * rowH;
    drawLabel(board, width, label, 8, y + 4);
    names.forEach((name, col) => {
      const x = labelW + col * (cell + gap);
      blit(board, width, scale(rendered.get(name), scaleFactor), cell, cell, x, y + 16);
    });
  });
  return { rgba: board, width, height };
}

function referenceCompare() {
  const refJpg = path.join(storeMedia, "dinosaurio-reference.jpg");
  const rawPath = "/tmp/dinosaurio-reference.rgba";
  execFileSync("ffmpeg", ["-y", "-i", refJpg, "-f", "rawvideo", "-pix_fmt", "rgba", rawPath], { stdio: "ignore" });
  const raw = readFileSync(rawPath);
  const sw = 1536;
  const sh = 1024;
  const dw = 920;
  const dh = Math.round((sh / sw) * dw);
  const small = Buffer.alloc(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(sh - 1, Math.floor((y * sh) / dh));
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(sw - 1, Math.floor((x * sw) / dw));
      const si = (sy * sw + sx) * 4;
      const di = (y * dw + x) * 4;
      small[di] = raw[si];
      small[di + 1] = raw[si + 1];
      small[di + 2] = raw[si + 2];
      small[di + 3] = 255;
    }
  }
  const stripNames = ["idle-sit", "walk-1", "stretch-2", "groom-2", "sleep-1", "work-look", "wait-up", "done-high", "err-squint"];
  const factor = 3;
  const cell = SIZE * factor;
  const width = Math.max(dw, stripNames.length * (cell + 12) + 24);
  const height = dh + cell + 64;
  const board = Buffer.alloc(width * height * 4, 244);
  for (let i = 3; i < board.length; i += 4) board[i] = 255;
  blit(board, width, small, dw, dh, Math.floor((width - dw) / 2), 8);
  drawLabel(board, width, "SPRITES", 16, dh + 16);
  stripNames.forEach((name, index) => {
    blit(board, width, scale(rendered.get(name), factor), cell, cell, 16 + index * (cell + 12), dh + 32);
  });
  return { rgba: board, width, height };
}

mkdirSync(previewDir, { recursive: true });
mkdirSync(storeMedia, { recursive: true });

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

const idleLarge = onBackdrop(scale(rendered.get("idle-sit"), 8), SIZE * 8, SIZE * 8, 244, 239, 230);
const desktop = onBackdrop(scale(rendered.get("idle-sit"), 2), SIZE * 2, SIZE * 2, 244, 239, 230);
const sheet = contactSheet();
const versus = referenceCompare();

const previews = {
  "dinosaurio-idle.png": encodePng(SIZE * 8, SIZE * 8, idleLarge),
  "dinosaurio-contact-sheet.png": encodePng(sheet.width, sheet.height, sheet.rgba),
  "dinosaurio-desktop-size.png": encodePng(SIZE * 2, SIZE * 2, desktop),
  "dinosaurio-vs-reference.png": encodePng(versus.width, versus.height, versus.rgba),
};

for (const [name, png] of Object.entries(previews)) {
  writeFileSync(path.join(previewDir, name), png);
  writeFileSync(path.join(storeMedia, name), png);
  console.log(`preview ${name} ${png.length} bytes`);
}
