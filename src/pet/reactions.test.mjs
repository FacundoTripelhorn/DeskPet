import assert from "node:assert/strict";
import test from "node:test";
import { CLIPS, PetAnimation as Pet, Scene, RestClip } from "./catalog.mjs";
import { createPetPlayer } from "./player.mjs";

function clock(options = {}) {
  let due;
  const player = createPetPlayer({
    clips: CLIPS,
    schedule(fn) { due = fn; return fn; },
    cancel() { due = undefined; },
    ...options,
  });
  function step(times = 1) {
    for (let i = 0; i < times; i++) due();
  }
  return { ...player, step, clip: () => player.getState().clip, pending: () => Boolean(due) };
}

const CURRENT = { conversationId: "one", attentive: true };

test("thinking yields to typing, the lid opens once and closes before success", () => {
  const p = clock();
  p.setAgentState(Pet.WORKING, { ...CURRENT, cue: Scene.THINK });
  assert.equal(p.clip(), Scene.THINK);
  p.step();
  p.setAgentState(Pet.WORKING, CURRENT);
  assert.equal(p.getState().index, 0);
  p.step(CLIPS.working.frames.length);
  assert.equal(p.getState().index, CLIPS.working.loopFrom);
  p.setAgentState(Pet.COMPLETED, CURRENT);
  assert.equal(p.clip(), Scene.CLOSE);
  p.step(CLIPS.close.frames.length);
  assert.equal(p.clip(), Pet.COMPLETED);
  p.step(CLIPS.completed.frames.length);
  assert.equal(p.clip(), Pet.ATTENTIVE);
  p.dispose();
});

test("real alerts interrupt opening or closing the laptop", () => {
  for (const interrupt of [Pet.WAITING, Pet.ERROR, Pet.DISCONNECTED, Pet.STALLED]) {
    for (const close of [true, false]) {
      const p = clock({ initialAgent: Pet.WORKING });
      if (close) {
        p.step(CLIPS.working.loopFrom);
        p.setAgentState(Pet.COMPLETED);
        assert.equal(p.clip(), Scene.CLOSE);
      }
      p.setAgentState(interrupt);
      assert.equal(p.clip(), interrupt);
      p.step();
      assert.equal(p.clip(), interrupt);
      p.dispose();
    }
  }
});

test("a new chat waves once per draft and the same snapshot never restarts a reaction", () => {
  const p = clock();
  const hello = { ...CURRENT, cue: Scene.HELLO };
  p.setAgentState(Pet.ATTENTIVE, hello);
  p.step();
  p.setAgentState(Pet.ATTENTIVE, hello);
  assert.equal(p.getState().index, 1);
  p.step(CLIPS.hello.frames.length - 1);
  assert.equal(p.clip(), Pet.ATTENTIVE);
  p.setAgentState(Pet.IDLE);
  p.setAgentState(Pet.ATTENTIVE, hello);
  assert.equal(p.clip(), Pet.ATTENTIVE);
  p.setAgentState(Pet.ATTENTIVE, { ...hello, conversationId: "two" });
  assert.equal(p.clip(), Scene.HELLO);
  p.dispose();
});

test("a nap may end in one cushion stretch before the next rest", () => {
  const range = { min: 1, max: 1 };
  const p = clock({
    random: () => 0, behaviors: [{ clip: RestClip.SLEEP, weight: 1 }],
    pacing: { restDwell: range, sleepLoops: range, accentGap: range },
  });
  p.step(CLIPS.rest.frames.length + CLIPS.sleep.frames.length + CLIPS.wake.frames.length);
  assert.equal(p.clip(), RestClip.STRETCH);
  p.step(CLIPS.stretch.frames.length);
  assert.equal(p.clip(), RestClip.REST);
  p.dispose();
});

for (const cue of [Scene.INSPECT, Scene.KEY, Scene.NOT_FOUND, Scene.STOP]) {
  test(`${cue} plays once, with a static outcome under reduced motion`, () => {
    for (const reducedMotion of [false, true]) {
      const p = clock({ reducedMotion });
      const surface = { ...CURRENT, cue };
      p.setAgentState(Pet.ATTENTIVE, surface);
      assert.equal(p.clip(), cue);
      if (reducedMotion) {
        assert.equal(p.pending(), false);
        assert.equal(p.getState().index, CLIPS[cue].still);
      } else {
        p.step(CLIPS[cue].frames.length);
        p.setAgentState(Pet.ATTENTIVE, surface);
        assert.equal(p.clip(), Pet.ATTENTIVE);
      }
      p.setAgentState(Pet.WAITING);
      assert.equal(p.clip(), Pet.WAITING);
      p.dispose();
    }
  });
}

test("a catalog without a cue's clip leaves the player on its real agent animation", () => {
  const cues = new Set(Object.values(Scene));
  const p = clock({ clips: Object.fromEntries(Object.entries(CLIPS).filter(([name]) => !cues.has(name))) });
  p.setAgentState(Pet.ATTENTIVE, { ...CURRENT, cue: Scene.HELLO });
  assert.equal(p.clip(), Pet.ATTENTIVE);
  p.setAgentState(Pet.WORKING, { ...CURRENT, cue: Scene.THINK });
  assert.equal(p.clip(), Pet.WORKING);
  p.step();
  p.setAgentState(Pet.COMPLETED);
  assert.equal(p.clip(), Pet.COMPLETED);
  p.dispose();
});

test("a stale cue cannot mask a newer request or start work while idle", () => {
  const p = clock();
  p.setAgentState(Pet.WAITING, { ...CURRENT, cue: Scene.THINK });
  assert.equal(p.clip(), Pet.WAITING);
  p.setAgentState(Pet.DISCONNECTED, { ...CURRENT, cue: Scene.HELLO });
  assert.equal(p.clip(), Pet.DISCONNECTED);
  p.setAgentState(Pet.IDLE, { cue: Scene.THINK });
  assert.equal(p.clip(), RestClip.REST);
  p.dispose();
});
