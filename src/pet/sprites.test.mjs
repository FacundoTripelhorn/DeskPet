import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { decodePng } from "../../scripts/png-rgba.mjs";
import { CLIPS, FRAME_HEIGHT, FRAME_WIDTH, HEADER_MARK_WIDTH, REST_BEHAVIORS, clipForAgent, headerMarkBox } from "./catalog.mjs";

const spriteDir = join(dirname(fileURLToPath(import.meta.url)), "sprites/dinosaurio");

function loadFrames() {
  const decoded = new Map();
  for (const clip of Object.values(CLIPS)) {
    assert.equal(typeof clip.loop, "boolean");
    for (const frame of clip.frames) {
      assert.equal(Number.isInteger(frame.ms), true);
      assert.ok(frame.ms >= 40 && frame.ms <= 2000);
      if (decoded.has(frame.file)) continue;
      const buffer = readFileSync(join(spriteDir, frame.file));
      const image = decodePng(buffer);
      decoded.set(frame.file, image);
    }
  }
  return decoded;
}

function whitish(red, green, blue) {
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  return min > 230 && max - min < 14;
}

test("sprite metadata, dimensions, and palette stay intact", () => {
  const decoded = loadFrames();
  const referenced = new Set(decoded.keys());
  const onDisk = new Set(readdirSync(spriteDir).filter((name) => name.endsWith(".png")));
  assert.deepEqual([...onDisk].sort(), [...referenced].sort());

  let minX = FRAME_WIDTH;
  let minY = FRAME_HEIGHT;
  let maxX = 0;
  let maxY = 0;
  for (const image of decoded.values()) {
    assert.equal(image.width, FRAME_WIDTH);
    assert.equal(image.height, FRAME_HEIGHT);
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        const i = (y * image.width + x) * 4;
        if (image.rgba[i + 3] < 16) continue;
        assert.equal(whitish(image.rgba[i], image.rgba[i + 1], image.rgba[i + 2]), false);
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
  }
  assert.ok(minX <= 4, `left padding ${minX}`);
  assert.ok(minY <= 4, `top padding ${minY}`);
  assert.ok(maxX >= FRAME_WIDTH - 5, `right padding ${maxX}`);
  assert.ok(maxY >= FRAME_HEIGHT - 5, `bottom padding ${maxY}`);
});

test("sitting poses share one scale and one ground line", () => {
  const decoded = loadFrames();
  const idle = opaqueBox(decoded.get("idle-1.png"));
  const wait = opaqueBox(decoded.get("wait-1.png"));
  const groom = opaqueBox(decoded.get("groom-1.png"));
  assert.ok(Math.abs(idle.h - wait.h) <= 4, `sit heights ${idle.h} ${wait.h}`);
  assert.ok(groom.h > idle.h * 0.65, `groom height ${groom.h}`);
  const feet = ["idle-1.png", "wait-1.png", "groom-1.png", "walk-1.png", "sleep-1.png", "work-1.png", "done-1.png", "error-1.png"];
  const grounds = feet.map((file) => opaqueBox(decoded.get(file)).maxY);
  assert.equal(new Set(grounds).size, 1, `grounds ${grounds.join(",")}`);
});

test("idle shows eyes and a collar, and only working shows the computer", () => {
  const decoded = loadFrames();
  assert.ok(countWhere(decoded.get("idle-1.png"), isEye) > 8, "idle eyes");
  assert.ok(countWhere(decoded.get("idle-1.png"), isCollar) > 8, "idle collar");
  assert.ok(countWhere(decoded.get("work-1.png"), isComputer) > 400, "working laptop");
  assert.ok(countWhere(decoded.get("work-2.png"), isComputer) > 20, "working keyboard");
  assert.equal(edgeOpaque(decoded.get("work-1.png"), 2), 0);
  assert.equal(edgeOpaque(decoded.get("work-2.png"), 2), 0);
  for (const name of REST_BEHAVIORS) {
    for (const frame of CLIPS[name].frames) {
      assert.ok(countWhere(decoded.get(frame.file), isComputer) < 15, frame.file);
    }
  }
  assert.equal(clipForAgent("working"), "working");
});

test("a catalog frame that is not on disk fails", () => {
  assert.throws(() => readFileSync(join(spriteDir, "missing-dino.png")));
});

test("the header mark keeps the frame aspect inside 40 to 48px", () => {
  const box = headerMarkBox();
  assert.ok(HEADER_MARK_WIDTH >= 40 && HEADER_MARK_WIDTH <= 48);
  assert.equal(box.width, HEADER_MARK_WIDTH);
  assert.equal(box.scale, box.width / FRAME_WIDTH);
  assert.equal(box.height / box.width, FRAME_HEIGHT / FRAME_WIDTH);
  assert.equal(box.width, headerMarkBox(FRAME_WIDTH, FRAME_HEIGHT).width);
});

test("sprite url metadata matches the committed frames", () => {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../renderer/sprite-urls.ts"), "utf8");
  const keys = [...source.matchAll(/"([^"]+\.png)":/g)].map((match) => match[1]).sort();
  const onDisk = readdirSync(spriteDir).filter((name) => name.endsWith(".png")).sort();
  const catalog = [...new Set(Object.values(CLIPS).flatMap((clip) => clip.frames.map((frame) => frame.file)))].sort();
  assert.deepEqual(keys, onDisk);
  assert.deepEqual(keys, catalog);
});

function opaqueBox(image) {
  let minX = image.width;
  let minY = image.height;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (image.rgba[(y * image.width + x) * 4 + 3] < 16) continue;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return { minX, minY, maxX, maxY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

function edgeOpaque(image, inset) {
  let count = 0;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (x >= inset && y >= inset && x < image.width - inset && y < image.height - inset) continue;
      if (image.rgba[(y * image.width + x) * 4 + 3] >= 16) count++;
    }
  }
  return count;
}

function countWhere(image, predicate) {
  let count = 0;
  for (let i = 0; i < image.rgba.length; i += 4) {
    if (image.rgba[i + 3] < 16) continue;
    if (predicate(image.rgba[i], image.rgba[i + 1], image.rgba[i + 2])) count++;
  }
  return count;
}

function isEye(red, green, blue) {
  return green > red + 8 && green > 70 && green < 210 && green >= blue;
}

function isCollar(red, green, blue) {
  return blue > red + 12 && blue > green - 10 && blue > 90 && blue < 210;
}

function isComputer(red, green, blue) {
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  return max < 88 && max - min < 22 && blue + 6 >= red && green + 6 >= red;
}
