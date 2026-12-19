import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decodePng } from "../../scripts/png-rgba.mjs";
import { ART_DIR, catalogFrames, oneX } from "../../scripts/build-dinosaurio.mjs";
import { join } from "node:path";
import { applyEyePalette } from "./eye-palette.mjs";
import { EYES } from "./eye-regions.mjs";

test("open eyes render yellow at both densities without changing the silhouette or props", () => {
  const shipped = new Set(catalogFrames());
  for (const [frame, region] of Object.entries(EYES)) {
    for (const suffix of ["", "@2x"]) {
      const path = new URL(`./sprites/dinosaurio/${frame}${suffix}.png`, import.meta.url);
      const source = readFileSync(join(ART_DIR, "frames", frame + ".png"));
      const png = shipped.has(frame) ? readFileSync(path) : suffix ? source : oneX(source);
      const { width, rgba } = decodePng(png);
      const before = Buffer.from(rgba);
      const scale = suffix ? 1 : 2;
      applyEyePalette(rgba, width, { frame });
      const [left, top, right, bottom] = region.map((edge) => edge / scale);
      let changed = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        assert.equal(rgba[i + 3], before[i + 3]);
        if (rgba[i] === before[i] && rgba[i + 1] === before[i + 1] && rgba[i + 2] === before[i + 2]) continue;
        const x = (i / 4) % width;
        const y = Math.floor(i / 4 / width);
        assert.ok(x >= Math.floor(left) && x < right && y >= Math.floor(top) && y < bottom, frame);
        assert.ok(rgba[i] >= rgba[i + 1] && rgba[i + 1] > rgba[i + 2], frame);
        changed++;
      }
      assert.ok(changed > 0, frame + suffix);
    }
  }
});

test("tray and renderer use the same yellow, keeping the pupil and catchlight", () => {
  const pixels = Uint8Array.of(0, 0, 0, 255, 110, 130, 50, 255, 255, 255, 255, 255);
  const tray = Uint8Array.from(pixels);
  tray.set([50, 130, 110], 4);
  applyEyePalette(pixels, 3);
  applyEyePalette(tray, 3, { bgra: true });
  assert.deepEqual([...pixels], [0, 0, 0, 255, 172, 146, 42, 255, 255, 255, 255, 255]);
  assert.deepEqual([...tray.slice(4, 8)], [42, 146, 172, 255]);
});
