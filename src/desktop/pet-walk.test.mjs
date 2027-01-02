import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { decodePng } from "../../scripts/png-rgba.mjs";
import { ALPHA_CHANNEL, ALPHA_THRESHOLD, RGBA_CHANNELS, mirrorImage } from "../pet/badge-anchor.mjs";
import { CLIPS, Facing, PetAnimation, retinaFile } from "../pet/catalog.mjs";
import { CAT_BODY, bodyRect, containsRect } from "./geometry.mjs";
import { PetWalk, RUN, WALK, WalkPacing, walkRoom, walkTarget } from "./pet-walk.mjs";

/* Dinosaurio's short walks: inside the work area, in whole steps, and over at any interruption. */

const WORK_AREA = Object.freeze({ x: 0, y: 0, width: 1920, height: 1032 });
const ROW = 800;
const MIDDLE = 960;
const FIRST = () => 0;
const ROOM_AFTER_EDGE = 3;

/** A presence on one display that moves the cat wherever asked, unless held. */
function fakePresence(start = { x: MIDDLE, y: ROW }) {
  const presence = {
    cat: { ...start },
    /** @type {number | null} */ holdAt: null,
    moves: 0,
    catPosition: () => ({ ...presence.cat }),
    displayFor: () => ({ workArea: WORK_AREA }),
    /** @param {{ x: number, y: number }} point */
    moveTo(point) {
      presence.moves += 1;
      if (presence.holdAt == null || point.x <= presence.holdAt) presence.cat = { ...point };
      return { ...presence.cat };
    },
  };
  return presence;
}

/** A manual clock: the walk's one timer runs only when the test says so. */
function fakeTimers() {
  /** @type {{ fn: () => void, ms: number } | null} */
  let pending = null;
  return {
    schedule: (/** @type {() => void} */ fn, /** @type {number} */ ms) => (pending = { fn, ms }),
    cancel: () => (pending = null),
    pending: () => pending,
    run() {
      const next = pending;
      pending = null;
      next?.fn();
      return next;
    },
  };
}

function walker({ presence = fakePresence(), random = FIRST, canWalk = () => true } = {}) {
  const timers = fakeTimers();
  /** @type {Array<string | null>} */
  const facings = [];
  /** @type {Array<string | null>} */
  const gaits = [];
  /** @type {Array<{ x: number, y: number }>} */
  const reported = [];
  const walk = new PetWalk({
    presence,
    canWalk: () => canWalk(),
    onFacing: (facing, gait) => { facings.push(facing); gaits.push(gait); },
    onMoved: (cat) => reported.push(cat),
    random,
    schedule: timers.schedule,
    cancel: timers.cancel,
  });
  return { walk, timers, facings, gaits, presence, reported };
}

test("his whole body stays inside the work area at both ends of his room", () => {
  const room = walkRoom(WORK_AREA);
  for (const x of [room.min, room.max]) {
    assert.ok(containsRect(WORK_AREA, bodyRect({ x, y: ROW })), `body at ${x} leaves the work area`);
  }
  assert.equal(bodyRect({ x: room.min, y: ROW }).x, WORK_AREA.x + WalkPacing.EDGE);
});

test("a walk goes a short way toward the side with room, and not at all without room", () => {
  const room = walkRoom(WORK_AREA);
  const nearLeft = walkTarget({ x: room.min + ROOM_AFTER_EDGE, y: ROW }, WORK_AREA, FIRST);
  assert.equal(nearLeft?.facing, Facing.RIGHT);
  assert.equal(nearLeft?.x, room.min + ROOM_AFTER_EDGE + WalkPacing.DISTANCE.min);
  const nearRight = walkTarget({ x: room.max - ROOM_AFTER_EDGE, y: ROW }, WORK_AREA, FIRST);
  assert.equal(nearRight?.facing, Facing.LEFT);
  assert.ok(room.max - ROOM_AFTER_EDGE - (nearRight?.x ?? 0) <= WalkPacing.DISTANCE.max);
  const narrow = { ...WORK_AREA, width: CAT_BODY.width + 2 * WalkPacing.EDGE + WalkPacing.DISTANCE.min - 1 };
  assert.equal(walkTarget({ x: walkRoom(narrow).min, y: ROW }, narrow, FIRST), null);
});

test("he rests a long while, then walks in small whole steps and stops where he meant to", () => {
  const { walk, timers, facings, presence, reported } = walker();
  walk.start();
  assert.ok((timers.pending()?.ms ?? 0) >= WalkPacing.GAP_MS.min);
  timers.run();
  assert.deepEqual(facings, [Facing.RIGHT]);
  assert.equal(walk.walking(), true);
  const target = MIDDLE + WalkPacing.DISTANCE.min;
  while (walk.walking()) {
    const before = presence.cat.x;
    assert.equal(timers.run()?.ms, WALK.delay);
    assert.ok(presence.cat.x - before <= WALK.stride && presence.cat.y === ROW);
  }
  assert.equal(presence.cat.x, target);
  // Every step is reported as a drag is, so the page always knows where he really is.
  assert.equal(reported.length, presence.moves);
  assert.deepEqual(reported.at(-1), { x: target, y: ROW });
  assert.deepEqual(facings, [Facing.RIGHT, null]);
  assert.ok((timers.pending()?.ms ?? 0) >= WalkPacing.GAP_MS.min, "he waits again after a walk");
});

test("anything that needs him ends the walk on its next step", () => {
  let free = true;
  const { walk, timers, facings, presence } = walker({ canWalk: () => free });
  walk.start();
  timers.run();
  timers.run();
  const stoppedAt = presence.cat.x;
  free = false;
  timers.run();
  assert.equal(walk.walking(), false);
  assert.equal(presence.cat.x, stoppedAt);
  assert.deepEqual(facings, [Facing.RIGHT, null]);
  // Still busy when the next walk is due: he stays put and waits again.
  timers.run();
  assert.equal(walk.walking(), false);
  assert.ok(timers.pending());
});

test("window motion tracks each full loop within half a millisecond per move", () => {
  for (const motion of [WALK, RUN]) {
    const frames = CLIPS[motion.gait].frames;
    const duration = frames.reduce((sum, frame) => sum + frame.ms, 0);
    assert.ok(Math.abs(duration * motion.stride / motion.distance - motion.delay) <= 0.5);
    assert.ok(Number.isInteger(motion.stride));
    assert.ok(motion.delay >= 80);
  }
});

test("a long trip can run to the left and land exactly on the target, even on a partial stride", () => {
  const draws = [0, 0.9, 0.77, 0];
  const { walk, timers, facings, gaits, presence } = walker({ random: () => draws.shift() ?? 0 });
  walk.start();
  timers.run();
  assert.deepEqual(gaits, [PetAnimation.RUNNING]);
  assert.deepEqual(facings, [Facing.LEFT]);
  const distance = 203;
  for (let n = 0; n < Math.ceil(distance / RUN.stride); n++) assert.equal(timers.run()?.ms, RUN.delay);
  assert.equal(walk.walking(), false);
  assert.deepEqual(presence.cat, { x: MIDDLE - distance, y: ROW });
  assert.deepEqual(gaits, [PetAnimation.RUNNING, null]);
});

test("a reply interrupts a run and prevents the next move", () => {
  let free = true;
  const draws = [0, 0, 0.8, 0];
  const { walk, timers, gaits, presence } = walker({ random: () => draws.shift() ?? 0, canWalk: () => free });
  walk.start();
  timers.run();
  timers.run();
  free = false;
  timers.run();
  assert.deepEqual(gaits, [PetAnimation.RUNNING, null]);
  assert.equal(presence.moves, 1);
});

test("a walk ends when something else moves him, and never walks him back", () => {
  const { walk, timers, facings, presence } = walker();
  walk.start();
  timers.run();
  timers.run();
  const RESET_SPOT = { x: 400, y: 600 };
  presence.cat = { ...RESET_SPOT };
  const movesBefore = presence.moves;
  timers.run();
  assert.equal(walk.walking(), false);
  assert.deepEqual(presence.cat, RESET_SPOT);
  assert.equal(presence.moves, movesBefore);
  assert.deepEqual(facings, [Facing.RIGHT, null]);
});

test("a drag interrupts at once, a held-back move ends the walk, and dispose stops everything", () => {
  const dragged = walker();
  dragged.walk.start();
  dragged.timers.run();
  dragged.walk.interrupt();
  assert.deepEqual(dragged.facings, [Facing.RIGHT, null]);

  // Held where he stands (a display edge, a dock): the first move goes nowhere.
  const presence = fakePresence();
  presence.holdAt = MIDDLE;
  const held = walker({ presence });
  held.walk.start();
  held.timers.run();
  assert.equal(held.facings[0], Facing.RIGHT);
  held.timers.run();
  assert.equal(held.walk.walking(), false);
  assert.deepEqual(held.reported, [], "a move that went nowhere reports nothing");

  const gone = walker();
  gone.walk.start();
  gone.timers.run();
  gone.walk.dispose();
  assert.equal(gone.timers.pending(), null);
  assert.deepEqual(gone.facings, [Facing.RIGHT, null]);
});

test("the walk and run frames fit his body box facing either way at both densities", () => {
  const spriteDir = join(dirname(fileURLToPath(import.meta.url)), "../pet/sprites/dinosaurio");
  for (const frame of [WALK, RUN].flatMap(({ gait }) => CLIPS[gait].frames)) {
    for (const [file, scale] of [[frame.file, 1], [retinaFile(frame.file), 2]]) {
      const decoded = decodePng(readFileSync(join(spriteDir, file)));
      const image = { width: decoded.width, height: decoded.height, data: decoded.rgba };
      for (const pixels of [image, mirrorImage(image)]) {
        for (let y = 0; y < pixels.height; y++) {
          for (let x = 0; x < pixels.width; x++) {
            if (pixels.data[(y * pixels.width + x) * RGBA_CHANNELS + ALPHA_CHANNEL] <= ALPHA_THRESHOLD) continue;
            const dip = { x: Math.floor(x / scale), y: Math.floor(y / scale), width: 1, height: 1 };
            assert.ok(containsRect(CAT_BODY, dip), `${file} pixel ${x},${y} outside the body box`);
          }
        }
      }
    }
  }
});
