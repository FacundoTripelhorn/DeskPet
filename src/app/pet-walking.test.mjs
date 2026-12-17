import assert from "node:assert/strict";
import test from "node:test";
import { Facing, setWalkFacing, walkFacing } from "./pet-walking.mjs";

/* The walk's facing lives beside the controller and is published only when it changes. */

test("a walk's facing is published once per change and cleared when it ends", () => {
  let published = 0;
  const controller = { publish: () => (published += 1) };
  assert.equal(walkFacing(controller), null);
  setWalkFacing(controller, Facing.LEFT);
  setWalkFacing(controller, Facing.LEFT);
  assert.equal(walkFacing(controller), Facing.LEFT);
  assert.equal(published, 1);
  setWalkFacing(controller, null);
  assert.equal(walkFacing(controller), null);
  assert.equal(published, 2);
});
