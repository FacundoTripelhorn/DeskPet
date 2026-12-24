import assert from "node:assert/strict";
import test from "node:test";
import { ACCENTS, CLIPS, PET_ANIMATIONS, PetAnimation, REST_BEHAVIORS, RestClip, clipForAgent } from "./catalog.mjs";
import { createPetPlayer } from "./player.mjs";

function harness(options = {}) {
  let queued = null;
  const scheduled = [];
  const player = createPetPlayer({
    random: options.random ?? (() => 0),
    reducedMotion: options.reducedMotion === true,
    initialAgent: options.initialAgent,
    pacing: options.pacing,
    schedule(fn, ms) {
      scheduled.push(ms);
      queued = fn;
      return scheduled.length;
    },
    cancel() {
      queued = null;
    },
  });
  return {
    player,
    scheduled,
    step() {
      const fn = queued;
      queued = null;
      fn?.();
    },
    pending() {
      return queued != null;
    },
  };
}

test("agent state maps to its own clip and working is not a rest behavior", () => {
  assert.equal(clipForAgent(PetAnimation.IDLE), RestClip.REST);
  for (const agent of PET_ANIMATIONS.filter((name) => name !== PetAnimation.IDLE)) assert.equal(clipForAgent(agent), agent);
  assert.equal(clipForAgent("nope"), RestClip.REST);
  const rest = new Set(REST_BEHAVIORS.map((behavior) => behavior.clip));
  for (const agent of PET_ANIMATIONS) assert.equal(rest.has(agent), false, agent);
  assert.equal(rest.has(RestClip.REST), false, "resting is the pose itself, not a behaviour");
});

test("a clip with an intro loops back to where its loop starts", () => {
  const { player, step } = harness({ initialAgent: PetAnimation.WAITING });
  // He meows twice, then listens: the meow never comes back while he waits.
  stepTimes(step, CLIPS.waiting.frames.length);
  assert.equal(player.getState().index, CLIPS.waiting.loopFrom);
  assert.doesNotMatch(player.getState().file, /needs/);
  player.setAgentState(PetAnimation.FOLDER);
  stepTimes(step, CLIPS.folder.frames.length);
  assert.equal(player.getState().index, CLIPS.folder.loopFrom, "he stays in the box and searches again");
  player.dispose();
});

test("the player shows the agent clip and does not restart the same state", () => {
  const { player } = harness({ initialAgent: "working" });
  assert.equal(player.getState().clip, "working");
  assert.equal(player.getState().file, CLIPS.working.frames[0].file);
  const first = player.getState().index;
  player.setAgentState("working");
  assert.equal(player.getState().index, first);
  player.setAgentState("waiting");
  assert.equal(player.getState().clip, "waiting");
  assert.equal(player.getState().file, CLIPS.waiting.frames[0].file);
  player.setAgentState("error");
  assert.equal(player.getState().clip, "error");
  player.dispose();
});

test("a completed one-shot returns to idle visuals while the agent stays completed", () => {
  const { player, step } = harness({ initialAgent: "completed" });
  assert.equal(player.getState().clip, "completed");
  assert.equal(player.getState().index, 0);
  const frames = CLIPS.completed.frames.length;
  for (let i = 1; i < frames; i++) {
    step();
    assert.equal(player.getState().index, i);
  }
  step();
  assert.equal(player.getState().agent, "completed");
  assert.equal(player.getState().clip, RestClip.REST);
  assert.equal(player.getState().file, CLIPS.rest.frames[0].file);
  player.dispose();
});

test("celebrations survive both gaits without replaying", () => {
  for (const gait of [PetAnimation.WALKING, PetAnimation.RUNNING]) {
    const { player, step } = harness({ initialAgent: PetAnimation.COMPLETED });
    stepTimes(step, CLIPS.completed.frames.length);
    assert.equal(player.getState().clip, RestClip.REST);
    player.setAgentState(gait);
    assert.equal(player.getState().clip, gait);
    player.setAgentState(PetAnimation.COMPLETED);
    assert.equal(player.getState().clip, RestClip.REST);
    player.setAgentState(PetAnimation.IDLE);
    player.setAgentState(gait);
    player.setAgentState(PetAnimation.COMPLETED);
    assert.equal(player.getState().clip, PetAnimation.COMPLETED);
    player.dispose();
  }
});

test("both gaits play the full approved cycle without restarting on repeated snapshots", () => {
  for (const [gait, count, duration] of [[PetAnimation.WALKING, 6, 1120], [PetAnimation.RUNNING, 12, 660]]) {
    const { player, step } = harness({ initialAgent: gait });
    const files = new Set();
    let elapsed = 0;
    for (let n = 0; n < count; n++) {
      player.setAgentState(gait);
      files.add(player.getState().file);
      elapsed += player.getState().ms;
      step();
    }
    assert.equal(files.size, count);
    assert.equal(elapsed, duration);
    assert.equal(player.getState().index, 0);
    player.dispose();
  }
});

test("the jump and cable break happen once, then only the search and reaction repeat", () => {
  for (const [agent, start, file] of [[PetAnimation.FOLDER, 17, "search-18.png"], [PetAnimation.DISCONNECTED, 15, "cable-15.png"]]) {
    const { player, step } = harness({ initialAgent: agent });
    stepTimes(step, start);
    for (let pass = 0; pass < 3; pass++) {
      assert.equal(player.getState().file, file);
      stepTimes(step, CLIPS[agent].frames.length - start);
    }
    player.dispose();
  }
});

test("reduced motion shows the folder and the broken cable immediately without a timer", () => {
  const { player, pending } = harness({ reducedMotion: true, initialAgent: PetAnimation.FOLDER });
  assert.equal(player.getState().file, "search-37.png");
  assert.equal(pending(), false);
  player.setAgentState(PetAnimation.DISCONNECTED);
  assert.equal(player.getState().file, "cable-19.png");
  assert.equal(pending(), false);
  player.dispose();
});

test("History gets one card and returns to watching the panel", () => {
  const { player, step } = harness({ initialAgent: PetAnimation.HISTORY });
  stepTimes(step, CLIPS.history.frames.length);
  player.setAgentState(PetAnimation.HISTORY);
  assert.equal(player.getState().clip, PetAnimation.ATTENTIVE);
  player.dispose();
});
test("repeated transitions replay completed and keep error moving", () => {
  const { player, step } = harness();
  player.setAgentState("working");
  player.setAgentState("idle");
  assert.equal(player.getState().clip, RestClip.REST);
  player.setAgentState("working");
  assert.equal(player.getState().clip, "working");
  assert.equal(player.getState().index, 0);
  player.setAgentState("completed");
  assert.equal(player.getState().file, CLIPS.completed.frames[0].file);
  step();
  player.setAgentState("idle");
  player.setAgentState("completed");
  assert.equal(player.getState().clip, "completed");
  assert.equal(player.getState().index, 0);
  player.setAgentState("error");
  const seen = new Set([player.getState().file]);
  for (let i = 0; i < CLIPS.error.frames.length; i++) {
    step();
    seen.add(player.getState().file);
  }
  assert.equal(player.getState().clip, "error");
  assert.equal(player.getState().agent, "error");
  const distinct = new Set(CLIPS.error.frames.map((frame) => frame.file));
  if (distinct.size > 1) assert.ok(seen.size > 1);
  else assert.equal(seen.size, 1);
  player.setAgentState("error");
  assert.equal(player.getState().clip, "error");
  player.dispose();
});

// No wait between behaviours, and naps of two breaths, so each step of the pacing shows.
const QUICK = { restDwell: { min: 0, max: 0 }, sleepLoops: { min: 2, max: 2 }, accentGap: { min: 0, max: 0 } };
const LAST_CHOICE = 0.99;

test("after a rest he naps for several breaths, wakes, and never does the same thing twice running", () => {
  const { player, step } = harness({ random: () => LAST_CHOICE, pacing: QUICK });
  stepTimes(step, CLIPS.rest.frames.length);
  assert.equal(player.getState().clip, RestClip.SLEEP);
  const breath = CLIPS.sleep.frames.length - CLIPS.sleep.loopFrom;
  stepTimes(step, CLIPS.sleep.frames.length + breath - 1);
  assert.equal(player.getState().clip, RestClip.SLEEP, "still asleep after one breath");
  step();
  assert.equal(player.getState().clip, RestClip.WAKE, "he wakes after his second breath");
  stepTimes(step, CLIPS.wake.frames.length);
  assert.equal(player.getState().clip, RestClip.REST);
  stepTimes(step, CLIPS.rest.frames.length);
  assert.equal(player.getState().clip, RestClip.STRETCH, "not another nap straight away");
  player.setAgentState(PetAnimation.WORKING);
  stepTimes(step, 12);
  assert.equal(player.getState().clip, PetAnimation.WORKING);
  player.dispose();
});

test("attentive, he makes a small gesture now and then and sits back to looking at you", () => {
  const { player, step } = harness({ initialAgent: PetAnimation.ATTENTIVE, pacing: QUICK });
  stepTimes(step, CLIPS.attentive.frames.length);
  assert.equal(player.getState().clip, ACCENTS[0].clip);
  stepTimes(step, CLIPS[ACCENTS[0].clip].frames.length);
  assert.equal(player.getState().clip, PetAnimation.ATTENTIVE);
  assert.equal(player.getState().index, 0);
  // A state change mid-gesture wins at once.
  stepTimes(step, CLIPS.attentive.frames.length);
  player.setAgentState(PetAnimation.WAITING);
  assert.equal(player.getState().clip, PetAnimation.WAITING);
  player.dispose();
});

test("with the real pacing he keeps resting for long stretches", () => {
  const { player, step } = harness();
  const loops = Math.floor(45_000 / CLIPS.rest.frames.reduce((sum, frame) => sum + frame.ms, 0));
  stepTimes(step, loops * CLIPS.rest.frames.length);
  assert.equal(player.getState().clip, RestClip.REST, "nothing else for the first 45 seconds");
  player.dispose();
});

test("repeated agent changes keep a single timer", () => {
  let live = 0;
  let nextId = 1;
  const ids = new Set();
  const player = createPetPlayer({
    random: () => 0,
    schedule() {
      const id = nextId++;
      live += 1;
      ids.add(id);
      return id;
    },
    cancel(id) {
      if (ids.delete(id)) live -= 1;
    },
  });
  assert.equal(live, 1);
  for (const state of ["working", "waiting", "error", "completed", "idle", "working", "waiting", "idle"]) {
    player.setAgentState(state);
    assert.equal(live, 1, state);
  }
  player.setAgentState("working");
  player.setAgentState("working");
  assert.equal(live, 1);
  player.dispose();
  assert.equal(live, 0);
  player.setAgentState("error");
  assert.equal(live, 0);
});

test("idle arms one timeout per frame and dispose stops it", () => {
  const { player, scheduled, step, pending } = harness();
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0], CLIPS.rest.frames[0].ms);
  assert.equal(pending(), true);
  const fnCountBefore = scheduled.length;
  step();
  assert.equal(scheduled.length, fnCountBefore + 1);
  assert.equal(scheduled.at(-1), CLIPS.rest.frames[1].ms);
  assert.equal(player.getState().index, 1);
  player.dispose();
  assert.equal(pending(), false);
  assert.equal(player.getState().index, 1);
  player.setAgentState("working");
  assert.equal(player.getState().clip, RestClip.REST);
  player.dispose();
});

test("reduced motion holds the clip's still drawing, or its first, and does not schedule", () => {
  const { player, scheduled, pending } = harness({ reducedMotion: true, initialAgent: "working" });
  assert.equal(scheduled.length, 0);
  assert.equal(pending(), false);
  assert.equal(player.getState().file, CLIPS.working.frames[CLIPS.working.still ?? 0].file);
  player.setAgentState("idle");
  assert.equal(player.getState().file, CLIPS.rest.frames[0].file);
  assert.equal(scheduled.length, 0);
  player.dispose();
});

function stepTimes(step, count) {
  for (let i = 0; i < count; i++) step();
}
