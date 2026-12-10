import assert from "node:assert/strict";
import test from "node:test";
import { CapacityRefusal } from "./capacity-refusal.mjs";
import { PREVIOUS_STOPPING, RECOVERY_PENDING } from "./session-manager.mjs";
import { CAPACITY_REACHED, MAX_LIVE_SESSIONS, SHIPPED_MAX_LIVE_SESSIONS, capacityMessage, refusedAtLimit } from "./session-limits.mjs";

/* The refusal the at-capacity note explains, kept apart from every other refused start. */

const LIMIT = SHIPPED_MAX_LIVE_SESSIONS;
/** @param {string} id */
const runtime = (id) => ({ conversation: { id } });
/**
 * A start refused by the session manager, as `refuse` builds it.
 * @param {string} message
 */
const refusal = (message) => Object.assign(new Error(message), { capacity: true, unsent: true });
const FULL = { viewing: false, used: LIMIT, limit: LIMIT };

test("only a refusal for a full set of sessions counts as at the limit", () => {
  assert.equal(refusedAtLimit(refusal(capacityMessage(LIMIT)), LIMIT), true);
  assert.equal(refusedAtLimit(refusal(PREVIOUS_STOPPING), LIMIT), false, "a process still stopping");
  assert.equal(refusedAtLimit(refusal(RECOVERY_PENDING), LIMIT), false, "the startup sweep");
  assert.equal(refusedAtLimit(refusal("This Cursor session is already open."), LIMIT), false);
  assert.equal(refusedAtLimit(new Error(capacityMessage(LIMIT)), LIMIT), false, "not a manager refusal");
  assert.equal(refusedAtLimit(null, LIMIT), false);
  assert.equal(refusedAtLimit(refusal(CAPACITY_REACHED), MAX_LIVE_SESSIONS), true, "the limit-1 sentence is the limit-1 refusal");
});

test("the note follows its conversation, its next attempt and the free slots", () => {
  const refused = new CapacityRefusal();
  const draft = runtime("draft");
  const other = runtime("other");
  assert.equal(refused.shown(draft, FULL), false);

  refused.noteFailure(draft, refusal(capacityMessage(LIMIT)), LIMIT);
  assert.equal(refused.shown(draft, FULL), true);
  assert.equal(refused.shown(other, FULL), false, "another conversation on screen");
  assert.equal(refused.shown(draft, { ...FULL, viewing: true }), false, "a saved conversation over it");
  assert.equal(refused.shown(draft, FULL), true, "back on the draft");

  // A new attempt of another conversation changes nothing; the draft's own replaces the refusal.
  refused.noteAttempt(other);
  assert.equal(refused.shown(draft, FULL), true);
  refused.noteAttempt(draft);
  assert.equal(refused.shown(draft, FULL), false);
});

test("a freed slot forgets the refusal, so a set that fills again does not bring the note back", () => {
  const refused = new CapacityRefusal();
  const draft = runtime("draft");
  refused.noteFailure(draft, refusal(capacityMessage(LIMIT)), LIMIT);
  assert.equal(refused.shown(draft, { ...FULL, used: LIMIT - 1 }), false);
  assert.equal(refused.shown(draft, FULL), false);
});

test("other refusals, and one session allowed, record nothing", () => {
  const refused = new CapacityRefusal();
  const draft = runtime("draft");
  refused.noteFailure(draft, refusal(PREVIOUS_STOPPING), LIMIT);
  refused.noteFailure(draft, new Error("session/new failed"), LIMIT);
  assert.equal(refused.shown(draft, FULL), false);
  const single = { viewing: false, used: MAX_LIVE_SESSIONS, limit: MAX_LIVE_SESSIONS };
  refused.noteFailure(draft, refusal(capacityMessage(MAX_LIVE_SESSIONS)), MAX_LIVE_SESSIONS);
  assert.equal(refused.shown(draft, single), false);
});
