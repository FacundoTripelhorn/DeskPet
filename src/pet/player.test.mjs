import assert from "node:assert/strict";
import test from "node:test";
import { CLIPS, PET_ANIMATIONS, PetAnimation, REST_BEHAVIORS, RestClip, clipForAgent } from "./catalog.mjs";
import { createPetPlayer } from "./player.mjs";

function harness(options = {}) {
  let queued = null;
  const scheduled = [];
  const player = createPetPlayer({
    random: options.random ?? (() => 0),
    reducedMotion: options.reducedMotion === true,
    initialAgent: options.initialAgent,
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
  assert.equal(REST_BEHAVIORS[0].clip, RestClip.REST, "the resting pose comes first");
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

test("resting can groom, stretch, or sleep, and never work", () => {
  const rolls = [0.75, 0.85, 0.95, 0.1];
  let cursor = 0;
  const { player, step } = harness({ random: () => rolls[cursor++] ?? 0 });
  const restFrames = CLIPS.rest.frames.length;
  stepTimes(step, restFrames);
  assert.equal(player.getState().clip, RestClip.GROOM);
  stepTimes(step, CLIPS.groom.frames.length);
  assert.equal(player.getState().clip, RestClip.REST);
  stepTimes(step, restFrames);
  assert.equal(player.getState().clip, RestClip.STRETCH);
  stepTimes(step, CLIPS.stretch.frames.length);
  stepTimes(step, restFrames);
  assert.equal(player.getState().clip, RestClip.SLEEP);
  stepTimes(step, CLIPS.sleep.frames.length);
  assert.equal(player.getState().clip, RestClip.REST, "one sleep cycle, then back to resting");
  stepTimes(step, restFrames);
  assert.equal(player.getState().clip, RestClip.REST);
  player.setAgentState("working");
  for (let i = 0; i < 12; i++) step();
  assert.equal(player.getState().clip, "working");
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

test("reduced motion keeps the first frame and does not schedule", () => {
  const { player, scheduled, pending } = harness({ reducedMotion: true, initialAgent: "working" });
  assert.equal(scheduled.length, 0);
  assert.equal(pending(), false);
  assert.equal(player.getState().file, CLIPS.working.frames[0].file);
  player.setAgentState("idle");
  assert.equal(player.getState().file, CLIPS.rest.frames[0].file);
  assert.equal(scheduled.length, 0);
  player.dispose();
});

function stepTimes(step, count) {
  for (let i = 0; i < count; i++) step();
}
