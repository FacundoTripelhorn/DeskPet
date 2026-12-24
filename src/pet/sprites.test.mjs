import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  APPROVED, ART_DIR, FRAME_TABLES, frameUrlsSource, PORTRAIT_DIR, SPRITE_DIR, catalogFrames, oneX, readManifest, spriteUrlsSource, trayIconsSource, traySize, unapprovedArt,
} from "../../scripts/build-dinosaurio.mjs";
import { expectedRow } from "../../tests/design/ground-rows.mjs";
import { decodePng } from "../../scripts/png-rgba.mjs";
import { CLIPS, FRAME_HEIGHT, FRAME_WIDTH, PetAnimation, Pose, RETINA_FROM_RATIO, RETINA_SUFFIX, REST_BEHAVIORS, RestClip, densitySuffix, poseName, retinaFile } from "./catalog.mjs";
import { Face, RowFace, PORTRAIT_SIZE, PortraitUse, TRAY_SIZES, portraitFile, trayFile } from "./portraits.mjs";

/*
 * The app's frames and faces are the approved art (docs/interface.md 7.1 and 7.3), built by
 * scripts/build-dinosaurio.mjs. These tests check what is committed against that source, so a
 * hand-edited, stale or unapproved file fails here.
 */

const here = dirname(fileURLToPath(import.meta.url));
const ALPHA_SOLID = 128;
const PROPOSED = "proposed";
const RETINA_SCALE = 2;
const GROUND_ROW = RETINA_SCALE * FRAME_HEIGHT - 10;
const manifest = readManifest();
const frames = catalogFrames();
const decoded = new Map(frames.map((name) => [name, decodePng(readFileSync(join(SPRITE_DIR, `${name}.png`)))]));
// Pixel rules read the 2× frames: averaging to 1× blends the ground row and small details.
const retina = new Map(frames.map((name) => [name, decodePng(readFileSync(join(SPRITE_DIR, retinaFile(`${name}.png`))))]));

test("every catalog frame is approved art, at 1× and 2×, and nothing else is shipped", () => {
  for (const name of frames) assert.equal(manifest.frames[name]?.status, APPROVED, name);
  const expected = frames.flatMap((name) => [`${name}.png`, `${name}${RETINA_SUFFIX}.png`]).sort();
  assert.deepEqual(readdirSync(SPRITE_DIR).sort(), expected);
});

test("art that is not approved is named before the build writes anything", () => {
  assert.deepEqual(unapprovedArt(manifest, frames), []);
  const proposed = { status: PROPOSED };
  const held = { frames: { ...manifest.frames, [frames[0]]: proposed }, portraits: { ...manifest.portraits, [Face.NEUTRAL]: proposed } };
  assert.deepEqual(unapprovedArt(held, frames), [frames[0], Face.NEUTRAL]);
});

test("the 2× frames are the approved files and the 1× frames are made from them", () => {
  for (const name of frames) {
    const source = readFileSync(join(ART_DIR, "frames", `${name}.png`));
    const shipped = readFileSync(join(SPRITE_DIR, retinaFile(`${name}.png`)));
    assert.ok(shipped.equals(source), `${name} 2× is the approved file`);
    assert.ok(readFileSync(join(SPRITE_DIR, `${name}.png`)).equals(oneX(source)), `${name} 1× is built from it`);
    const image = decoded.get(name);
    assert.equal(image.width, FRAME_WIDTH);
    assert.equal(image.height, FRAME_HEIGHT);
  }
});

test("ground contact and the height of each bound match the approved art", () => {
  for (const [name, image] of retina) assert.equal(lowestRow(image), expectedRow(name, GROUND_ROW), name);
});

test("the source keeps the iris ramp and collar, and only working shows the laptop", () => {
  assert.ok(countWhere(retina.get(CLIPS[RestClip.REST].frames[0].file.replace(".png", "")), isEye) > 40, "resting eyes");
  assert.ok(countWhere(retina.get(poseName(Pose.LOOK, 1)), isCollar) > 30, "collar");
  for (const file of CLIPS[PetAnimation.WORKING].frames.map((frame) => frame.file.replace(".png", ""))) {
    assert.ok(countWhere(retina.get(file), isLaptop) > 150, `${file} shows the laptop`);
  }
  // The darker contours and the props share the laptop's greys, so rest poses are told apart by drawing.
  for (const behavior of REST_BEHAVIORS) {
    for (const frame of CLIPS[behavior.clip].frames) assert.doesNotMatch(frame.file, LAPTOP_DRAWING, frame.file);
  }
});

test("the 2× file serves screens from a 1.5 ratio, like the frames", () => {
  for (const ratio of [1, 1.25]) assert.equal(densitySuffix(ratio), "", String(ratio));
  for (const ratio of [RETINA_FROM_RATIO, 1.75, 2, 3]) assert.equal(densitySuffix(ratio), RETINA_SUFFIX, String(ratio));
});

test("every face is the approved file at its size, and the tray sizes are made from it", () => {
  const rowFaces = new Set(Object.values(RowFace));
  for (const face of [...Object.values(Face), ...rowFaces]) {
    assert.equal(manifest.portraits[face]?.status, APPROVED, face);
    const rowOnly = rowFaces.has(face);
    for (const use of rowOnly ? [PortraitUse.ROW] : Object.values(PortraitUse)) {
      for (const [suffix, scale] of [["", 1], [RETINA_SUFFIX, 2]]) {
        const file = portraitFile(use, face, suffix);
        const shipped = readFileSync(join(PORTRAIT_DIR, file));
        assert.ok(shipped.equals(readFileSync(join(ART_DIR, "portraits", file))), file);
        const image = decodePng(shipped);
        assert.deepEqual([image.width, image.height], [PORTRAIT_SIZE[use].width * scale, PORTRAIT_SIZE[use].height * scale], file);
      }
    }
    if (rowOnly) continue;
    const tray = readFileSync(join(ART_DIR, "portraits", portraitFile(PortraitUse.TRAY, face, RETINA_SUFFIX)));
    for (const size of TRAY_SIZES) {
      const shipped = readFileSync(join(PORTRAIT_DIR, trayFile(face, size)));
      assert.ok(shipped.equals(traySize(tray, size)), trayFile(face, size));
    }
  }
});

test("the renderer's and the tray's import tables match what the build writes", () => {
  // Git may check the tables out with CRLF line endings on Windows.
  const text = (file) => readFileSync(join(here, file), "utf8").replace(/\r\n/g, "\n");
  for (const { module, suffix } of FRAME_TABLES) {
    assert.equal(text(`../renderer/${module}.ts`), frameUrlsSource(frames, suffix));
  }
  assert.equal(text("../renderer/sprite-urls.ts"), spriteUrlsSource());
  assert.equal(text("../main/tray-icons.ts"), trayIconsSource());
});

function lowestRow(image) {
  for (let y = image.height - 1; y >= 0; y -= 1) {
    for (let x = 0; x < image.width; x += 1) if (image.rgba[(y * image.width + x) * 4 + 3] >= ALPHA_SOLID) return y;
  }
  return -1;
}

function countWhere(image, predicate) {
  let count = 0;
  for (let i = 0; i < image.rgba.length; i += 4) {
    if (image.rgba[i + 3] < ALPHA_SOLID) continue;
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

/** The drawings with the laptop: working, opening and closing it. */
const LAPTOP_DRAWING = /^(?:work|laptop|stop)-/;

function isLaptop(red, green, blue) {
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  return max < 110 && max - min < 30 && blue + 6 >= red;
}
