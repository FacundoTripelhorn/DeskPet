import { strict as assert } from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { ART_DIR, APPROVED, catalogFrames, oneX, readManifest } from "../../scripts/build-dinosaurio.mjs";
import { decodePng } from "../../scripts/png-rgba.mjs";
import { REVIEW_BEHAVIORS, REVIEW_CLIPS } from "../../src/pet/review-catalog.mjs";
import { PetAnimation, RestClip } from "../../src/pet/catalog.mjs";
import { CAT_BODY } from "../../src/desktop/geometry.mjs";
import { ALPHA_THRESHOLD } from "../../src/pet/badge-anchor.mjs";

const frames = new Set(Object.values(REVIEW_CLIPS).flatMap(({ frames }) => frames.map(({ file }) => file)));
const manifest = readManifest();

test("the review covers every proposed drawing and shipping excludes unapproved ones", () => {
  const shipped = new Set(catalogFrames());
  for (const [name, entry] of Object.entries(manifest.frames)) {
    if (entry.status === APPROVED) continue;
    assert.ok(frames.has(name + ".png"), name);
    assert.ok(!shipped.has(name), name);
  }
  for (const [name, clip] of Object.entries(REVIEW_CLIPS)) {
    for (const index of [clip.still, clip.loopFrom]) {
      if (index !== undefined) assert.ok(Number.isInteger(index) && index >= 0 && index < clip.frames.length, name);
    }
    for (const frame of clip.frames) {
      assert.ok(existsSync(join(ART_DIR, "frames", frame.file)), frame.file);
      assert.ok(Number.isInteger(frame.ms) && frame.ms > 0, frame.file);
    }
  }
});

test("review activities fit the idle footprint, including the outer edge of the ball", () => {
  const idle = [RestClip.REST, RestClip.WAKE, ...REVIEW_BEHAVIORS.map(({ clip }) => clip)];
  const poses = new Set(idle.flatMap((clip) => REVIEW_CLIPS[clip].frames.map(({ file }) => file)));
  const box = CAT_BODY;
  for (const file of poses) {
    assert.doesNotMatch(file, /^(?:work|laptop|stop)-/);
    const { width, rgba } = decodePng(oneX(readFileSync(join(ART_DIR, "frames", file))));
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] <= ALPHA_THRESHOLD) continue;
      const x = (i / 4) % width;
      const y = Math.floor(i / 4 / width);
      assert.ok(x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height, file);
    }
  }
});

test("the permission reaction leaves its sole exclamation mark to the live badge", () => {
  const { frames, loopFrom } = REVIEW_CLIPS[PetAnimation.WAITING];
  for (const { file } of frames.slice(0, loopFrom)) assert.match(file, /^waiting-\d+\.png$/);
  for (const { file } of frames.slice(loopFrom)) assert.match(file, /^(?:look|blink|head)-\d+\.png$/);
});
