import { LiveStatus } from "../../src/app/live-status.mjs";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { expectedRow } from "./ground-rows.mjs";
import { decodePng } from "../../scripts/png-rgba.mjs";
import { FRAME_HEIGHT, FRAME_WIDTH } from "../../src/pet/catalog.mjs";

/*
 * The approved Dinosaurio art (docs/interface.md section 7): every file is in the manifest and
 * the manifest names only files that exist, frames keep the window's geometry and one ground
 * line, and no frame grows white fur.
 */

const ART = path.resolve(import.meta.dirname, "../../docs/design/dinosaurio");
const FRAMES = path.join(ART, "frames");
const PORTRAITS = path.join(ART, "portraits");
/**
 * @typedef {{ source: string, status: string, irisesRecoloured?: boolean }} ArtEntry
 * @typedef {{ frames: Record<string, ArtEntry>, portraits: Record<string, ArtEntry> }} ArtManifest
 * @typedef {{ width: number, height: number, rgba: Buffer }} DecodedPng
 */

/** @type {ArtManifest} */
const manifest = JSON.parse(readFileSync(path.join(ART, "manifest.json"), "utf8"));

const SCALE_2X = 2;
const PNG = ".png";
const SUFFIX_2X = "@2x";
/** The last row with a mostly opaque pixel, at 2× (row 104 at 1×). */
const GROUND_ROW_2X = 208;
const OPAQUE_ALPHA = 128;
const Source = Object.freeze({ PROTOTYPE: "prototype", SUMMARY: "summary", EDITED: "edited" });
const Status = Object.freeze({ PROPOSED: "proposed", APPROVED: "approved" });
/** @type {Set<string>} */
const SOURCES = new Set(Object.values(Source));
/** @type {Set<string>} */
const STATUSES = new Set(Object.values(Status));
const ROW_FACES = Object.values(LiveStatus);
const FACES = Object.freeze(["neutral", "curious", "happy", "grumpy", "surprised", "sleepy"]);
/** Portrait uses and their 1× sizes (docs/interface.md 7.3). */
const PORTRAIT_SIZES = Object.freeze({ head: [58, 52], row: [30, 27], bub: [26, 23], tray: [24, 22] });
/** "White": lighter than 230 on every channel and nearly grey. */
const WHITE_MIN_CHANNEL = 230;
const WHITE_MAX_SPREAD = 14;
/** Whiskers and eye highlights are light grey; a white patch of fur would be far more. */
const MAX_WHITE_PIXELS = 16;
// Exact limits for the approved paper card, broken cable and running highlights at 2×.
const HIGHLIGHTS = new Map([
  ["archive-6.png", 26], ["archive-7.png", 17], ["archive-8.png", 32],
  ["cable-13.png", 27], ["sprint-1.png", 19],
]);

/** @type {(dir: string) => string[]} */
const pngNames = (dir) => readdirSync(dir).filter((name) => name.endsWith(PNG)).sort();
/** @type {(file: string) => DecodedPng} */
const load = (file) => decodePng(readFileSync(file));

/**
 * @param {Buffer} rgba
 * @param {number} i index of the pixel's red byte
 * @returns {boolean}
 */
function isWhite(rgba, i) {
  const channels = [rgba[i], rgba[i + 1], rgba[i + 2]];
  return Math.min(...channels) > WHITE_MIN_CHANNEL && Math.max(...channels) - Math.min(...channels) < WHITE_MAX_SPREAD;
}

test("the manifest lists exactly the frames and faces on disk, each with a known source and status", () => {
  const frames = Object.keys(manifest.frames).map((name) => name + PNG).sort();
  assert.deepEqual(pngNames(FRAMES), frames);
  assert.deepEqual(Object.keys(manifest.portraits).sort(), [...FACES, ...ROW_FACES].sort());
  const expected = FACES.flatMap((face) =>
    Object.keys(PORTRAIT_SIZES).flatMap((use) => [`${use}-${face}${PNG}`, `${use}-${face}${SUFFIX_2X}${PNG}`]),
  );
  for (const face of ROW_FACES) expected.push(`row-${face}.png`, `row-${face}@2x.png`);
  expected.sort();
  assert.deepEqual(pngNames(PORTRAITS), expected);
  for (const entry of [...Object.values(manifest.frames), ...Object.values(manifest.portraits)]) {
    assert.ok(SOURCES.has(entry.source), entry.source);
    assert.ok(STATUSES.has(entry.status), entry.status);
  }
  for (const [name, entry] of Object.entries(manifest.frames)) {
    if (entry.irisesRecoloured) assert.equal(entry.source, Source.SUMMARY, `${name}: only summary frames are recoloured`);
  }
});

test("every frame is 2× the window, keeps its ground or flight height and has no white fur", () => {
  for (const name of pngNames(FRAMES)) {
    const { width, height, rgba } = load(path.join(FRAMES, name));
    assert.equal(width, FRAME_WIDTH * SCALE_2X, name);
    assert.equal(height, FRAME_HEIGHT * SCALE_2X, name);
    let lowest = -1;
    let white = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        if (rgba[i + 3] >= OPAQUE_ALPHA) lowest = y;
        if (rgba[i + 3] >= OPAQUE_ALPHA && isWhite(rgba, i)) white++;
      }
    }
    assert.equal(lowest, expectedRow(name.slice(0, -PNG.length), GROUND_ROW_2X), `${name} ground row`);
    assert.ok(white <= (HIGHLIGHTS.get(name) ?? MAX_WHITE_PIXELS), `${name} has ${white} white pixels`);
  }
});

test("every face has the size its use calls for, at 1× and @2x", () => {
  for (const face of [...FACES, ...ROW_FACES]) {
    for (const [use, [width, height]] of Object.entries(PORTRAIT_SIZES)) {
      if (ROW_FACES.includes(face) && use !== "row") continue;
      const one = load(path.join(PORTRAITS, `${use}-${face}${PNG}`));
      const two = load(path.join(PORTRAITS, `${use}-${face}${SUFFIX_2X}${PNG}`));
      assert.deepEqual([one.width, one.height], [width, height], `${use}-${face}`);
      assert.deepEqual([two.width, two.height], [width * SCALE_2X, height * SCALE_2X], `${use}-${face}${SUFFIX_2X}`);
    }
  }
});
