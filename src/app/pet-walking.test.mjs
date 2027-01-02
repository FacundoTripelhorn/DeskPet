import assert from "node:assert/strict";
import test from "node:test";
import { PetAnimation } from "../pet/catalog.mjs";
import { Facing, setWalkFacing, walkFacing, walkGait } from "./pet-walking.mjs";

/* The walk's facing lives beside the controller and is published only when it changes. */

test("a walk's facing is published once per change and cleared when it ends", () => {
  let published = 0;
  const controller = { publish: () => (published += 1) };
  assert.equal(walkFacing(controller), null);
  setWalkFacing(controller, Facing.LEFT);
  setWalkFacing(controller, Facing.LEFT);
  assert.equal(walkFacing(controller), Facing.LEFT);
  assert.equal(published, 1);
  assert.equal(walkGait(controller), PetAnimation.WALKING);
  setWalkFacing(controller, Facing.LEFT, PetAnimation.RUNNING);
  assert.equal(walkGait(controller), PetAnimation.RUNNING);
  assert.equal(published, 2);
  setWalkFacing(controller, null);
  assert.equal(walkGait(controller), null);
  assert.equal(walkFacing(controller), null);
  assert.equal(published, 3);
});
