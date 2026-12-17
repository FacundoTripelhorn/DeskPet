import assert from "node:assert/strict";
import test from "node:test";
import { IdlePacing, REST_BEHAVIORS, RestClip } from "./catalog.mjs";
import { between, createIdleSchedule, pickWeighted } from "./idle-schedule.mjs";

/* Idle pacing: long rests, naps of several breaths, and no behaviour twice in a row. */

const LOOP_MS = 6_000;
const MIDDLE = 0.5;
const FIRST = () => 0;
const LAST = () => 0.99;

test("a range is drawn between its ends", () => {
  assert.equal(between(FIRST, IdlePacing.REST_DWELL), IdlePacing.REST_DWELL.min);
  assert.equal(between(() => MIDDLE, { min: 10, max: 20 }), 15);
});

test("a weighted pick never repeats the last choice while another is open", () => {
  assert.equal(pickWeighted(FIRST, REST_BEHAVIORS, null), REST_BEHAVIORS[0].clip);
  assert.equal(pickWeighted(FIRST, REST_BEHAVIORS, REST_BEHAVIORS[0].clip), REST_BEHAVIORS[1].clip);
  assert.equal(pickWeighted(LAST, REST_BEHAVIORS, null), REST_BEHAVIORS.at(-1).clip);
  const only = [REST_BEHAVIORS[0]];
  assert.equal(pickWeighted(LAST, only, only[0].clip), only[0].clip, "a single choice can repeat");
});

test("he rests for at least the shortest dwell before doing anything, and a state change starts it over", () => {
  const idle = createIdleSchedule({ random: FIRST });
  const loopsBefore = Math.ceil(IdlePacing.REST_DWELL.min / LOOP_MS) - 1;
  for (let loop = 0; loop < loopsBefore; loop++) assert.equal(idle.afterRest(LOOP_MS), null, `loop ${loop}`);
  idle.restart();
  for (let loop = 0; loop < loopsBefore; loop++) assert.equal(idle.afterRest(LOOP_MS), null, `after restart, loop ${loop}`);
  assert.equal(idle.afterRest(LOOP_MS), REST_BEHAVIORS[0].clip);
  assert.equal(idle.afterRest(LOOP_MS), null, "the dwell starts again after a behaviour");
});

test("a nap lasts the drawn number of breaths", () => {
  const pacing = { restDwell: { min: 0, max: 0 }, sleepLoops: { min: 3, max: 3 }, accentGap: { min: 0, max: 0 } };
  const idle = createIdleSchedule({ random: LAST, pacing });
  assert.equal(idle.afterRest(LOOP_MS), RestClip.SLEEP);
  assert.deepEqual([idle.wakes(), idle.wakes(), idle.wakes()], [false, false, true]);
});

test("attentive gestures wait for their own quiet spell", () => {
  const idle = createIdleSchedule({ random: FIRST });
  const loopsBefore = Math.ceil(IdlePacing.ACCENT_GAP.min / LOOP_MS) - 1;
  for (let loop = 0; loop < loopsBefore; loop++) assert.equal(idle.afterAttentive(LOOP_MS), null);
  assert.notEqual(idle.afterAttentive(LOOP_MS), null);
});
