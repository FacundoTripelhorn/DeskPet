import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { decodePng } from "../../scripts/png-rgba.mjs";
import { CLIPS, FRAME_HEIGHT, FRAME_WIDTH, REST_BEHAVIORS, clipForAgent } from "./catalog.mjs";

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
  return red > 230 && green > 230 && blue > 230;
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
  const idle = opaqueBox(decoded.get("idle-sit.png"));
  const wait = opaqueBox(decoded.get("wait-up.png"));
  const groom = opaqueBox(decoded.get("groom-1.png"));
  assert.ok(Math.abs(idle.h - wait.h) <= 4, `sit heights ${idle.h} ${wait.h}`);
  assert.ok(groom.h > idle.h * 0.65, `groom height ${groom.h}`);
  const feet = ["idle-sit.png", "wait-up.png", "groom-1.png", "walk-1.png", "sleep-1.png", "work-look.png", "done-high.png", "err-flat.png"];
  const grounds = feet.map((file) => opaqueBox(decoded.get(file)).maxY);
  assert.equal(new Set(grounds).size, 1, `grounds ${grounds.join(",")}`);
});

test("idle shows eyes and a collar, and only working shows the computer", () => {
  const decoded = loadFrames();
  assert.equal(hasColor(decoded.get("idle-sit.png"), 46, 122, 58), true);
  assert.equal(hasColor(decoded.get("idle-sit.png"), 78, 124, 172), true);
  assert.equal(hasColor(decoded.get("idle-sit.png"), 44, 49, 56), false);
  assert.equal(hasColor(decoded.get("work-look.png"), 44, 49, 56), true);
  assert.equal(edgeOpaque(decoded.get("work-look.png"), 2), 0);
  assert.equal(edgeOpaque(decoded.get("work-type.png"), 2), 0);
  assert.equal(hasColor(decoded.get("wait-up.png"), 44, 49, 56), false);
  for (const name of REST_BEHAVIORS) {
    for (const frame of CLIPS[name].frames) {
      assert.equal(hasColor(decoded.get(frame.file), 44, 49, 56), false, frame.file);
    }
  }
  assert.equal(clipForAgent("working"), "working");
});

test("a catalog frame that is not on disk fails", () => {
  assert.throws(() => readFileSync(join(spriteDir, "missing-dino.png")));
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

function hasColor(image, red, green, blue) {
  for (let i = 0; i < image.rgba.length; i += 4) {
    if (image.rgba[i + 3] < 16) continue;
    if (image.rgba[i] === red && image.rgba[i + 1] === green && image.rgba[i + 2] === blue) return true;
  }
  return false;
}
