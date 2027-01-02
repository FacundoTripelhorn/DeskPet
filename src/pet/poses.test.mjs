import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { ART_DIR } from "../../scripts/build-dinosaurio.mjs";
import { Pose } from "./poses.mjs";

const NUMBERED_DRAWING = /-\d+\.png$/;

test("the pose names are exactly the poses of the character sheet", () => {
  const sheet = new Set(readdirSync(join(ART_DIR, "frames")).map((file) => file.replace(NUMBERED_DRAWING, "")));
  assert.deepEqual(new Set(Object.values(Pose)), sheet);
});
