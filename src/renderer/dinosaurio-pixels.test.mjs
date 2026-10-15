import assert from "node:assert/strict";
import test from "node:test";
import { PET_ANIMATIONS } from "../app/pet-state.mjs";
import { FRAMES, PALETTE, PIXEL_WIDTH } from "./dinosaurio-pixels.mjs";

function whitish(hex) {
  const value = Number.parseInt(hex.slice(1), 16);
  const red = (value >> 16) & 255;
  const green = (value >> 8) & 255;
  const blue = value & 255;
  return red > 230 && green > 230 && blue > 230;
}

test("placeholder Dinosaurio frames are golden pixel art with no white fur", () => {
  assert.deepEqual(Object.keys(FRAMES).sort(), [...PET_ANIMATIONS].sort());
  const height = FRAMES.idle.length;
  assert.ok(height > 8);
  for (const name of PET_ANIMATIONS) {
    assert.equal(FRAMES[name].length, height);
    for (const row of FRAMES[name]) {
      assert.equal(row.length, PIXEL_WIDTH);
      for (const cell of row) {
        if (cell === ".") continue;
        const color = PALETTE[cell];
        assert.equal(whitish(color), false);
        assert.notEqual(color.toLowerCase(), "#ffffff");
        assert.notEqual(color.toLowerCase(), "#fff");
      }
    }
  }
});
