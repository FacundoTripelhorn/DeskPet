import assert from "node:assert/strict";
import test from "node:test";
import { CLIPS, PetAnimation, RestClip } from "./catalog.mjs";
import { createPetPlayer } from "./player.mjs";

function harness({ initialAgent, reducedMotion = false, ...options }) {
  let next = null;
  const player = createPetPlayer({
    initialAgent, reducedMotion, ...options,
    schedule(fn) { next = fn; return fn; },
    cancel() { next = null; },
  });
  return { player, step: () => next?.(), pending: () => next !== null };
}

function stepTimes(step, count) {
  for (let i = 0; i < count; i++) step();
}

test("a persistent completed turn follows the open surface after celebrating just once", () => {
  const { player, step } = harness({ initialAgent: PetAnimation.COMPLETED });
  const panel = { attentive: true };
  const history = { attentive: true, historyId: "saved" };
  step();
  player.setAgentState(PetAnimation.COMPLETED, panel);
  assert.equal(player.getState().index, 1);
  assert.equal(player.getState().clip, PetAnimation.COMPLETED);
  stepTimes(step, CLIPS.completed.frames.length - 1);
  assert.equal(player.getState().clip, PetAnimation.ATTENTIVE);
  player.setAgentState(PetAnimation.COMPLETED, history);
  assert.equal(player.getState().clip, PetAnimation.HISTORY);
  step();
  player.setAgentState(PetAnimation.COMPLETED, history);
  assert.equal(player.getState().index, 1);
  player.setAgentState(PetAnimation.COMPLETED, { ...history, historyId: "second" });
  assert.equal(player.getState().index, 0);
  stepTimes(step, CLIPS.history.frames.length);
  assert.equal(player.getState().clip, PetAnimation.ATTENTIVE);
  player.setAgentState(PetAnimation.COMPLETED);
  assert.equal(player.getState().clip, RestClip.REST);
  player.setAgentState(PetAnimation.COMPLETED, panel);
  assert.equal(player.getState().clip, PetAnimation.ATTENTIVE);
  player.setAgentState(PetAnimation.WAITING, history);
  assert.equal(player.getState().clip, PetAnimation.WAITING);
  player.dispose();
});

test("reduced motion still allows a saved conversation after completion", () => {
  const { player, pending } = harness({ initialAgent: PetAnimation.COMPLETED, reducedMotion: true });
  player.setAgentState(PetAnimation.COMPLETED, { historyId: "saved" });
  assert.equal(player.getState().file, "archive-8.png");
  assert.equal(pending(), false);
  player.dispose();
});

test("only the live permission badge supplies the exclamation mark", () => {
  assert.deepEqual([...new Set(CLIPS.waiting.frames.map((frame) => frame.file))],
    [...[1, 2, 3, 4, 5, 6, 9, 10, 11].map((n) => `waiting-${n}.png`), "look-1.png", "head-1.png", "head-2.png", "blink-1.png"]);
});

/** How many distinct drawings each activity plays. */
const DRAWINGS = { [RestClip.PLAY]: 27, [RestClip.EAT]: 8 };

for (const clip of [RestClip.PLAY, RestClip.EAT]) {
  test(`${clip} finishes once and can be interrupted by work`, () => {
    const range = { min: 1, max: 1 };
    const { player, step } = harness({
      initialAgent: PetAnimation.IDLE,
      behaviors: [{ clip, weight: 1 }],
      pacing: { restDwell: range, sleepLoops: range, accentGap: range },
    });
    stepTimes(step, CLIPS.rest.frames.length);
    assert.equal(player.getState().clip, clip);
    assert.equal(new Set(CLIPS[clip].frames.map((frame) => frame.file)).size, DRAWINGS[clip]);
    stepTimes(step, CLIPS[clip].frames.length);
    assert.equal(player.getState().clip, RestClip.REST);
    stepTimes(step, CLIPS.rest.frames.length + 1);
    assert.equal(player.getState().clip, clip);
    player.setAgentState(PetAnimation.WORKING);
    step();
    assert.equal(player.getState().clip, PetAnimation.WORKING);
    player.dispose();
  });
}

test("the folder picker does not make an already finished turn celebrate again", () => {
  const { player, step } = harness({ initialAgent: PetAnimation.COMPLETED });
  stepTimes(step, CLIPS.completed.frames.length);
  player.setAgentState(PetAnimation.FOLDER);
  player.setAgentState(PetAnimation.COMPLETED, { attentive: true });
  assert.equal(player.getState().clip, PetAnimation.ATTENTIVE);
  player.setAgentState(PetAnimation.FOLDER);
  player.setAgentState(PetAnimation.WORKING);
  player.setAgentState(PetAnimation.COMPLETED);
  assert.equal(player.getState().clip, PetAnimation.COMPLETED);
  player.dispose();
});
