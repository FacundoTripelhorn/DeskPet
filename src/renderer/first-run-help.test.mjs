import assert from "node:assert/strict";
import test from "node:test";
import { WELCOME, welcomeVisible } from "./first-run-help.mjs";
import { composerState } from "./composer.mjs";

function snapshot(overrides = {}) {
  return { sessions: [], setup: null, phase: "idle", queued: 0, messages: [], firstRun: { helpDismissed: false }, ...overrides };
}

test("the help shows in an empty first-run chat and nowhere else", () => {
  assert.equal(welcomeVisible(snapshot()), true);
  assert.equal(welcomeVisible(snapshot({ firstRun: { helpDismissed: true } })), false, "returning users never see it");
  assert.equal(welcomeVisible(snapshot({ messages: [{ id: "m" }] })), false);
  assert.equal(welcomeVisible(snapshot({ setup: "connecting" })), false);
  assert.equal(welcomeVisible(snapshot(), { readOnly: true }), false);
  assert.equal(welcomeVisible(snapshot(), { noticeVisible: true }), false, "a real problem outranks the greeting");
});

test("an unknown or missing preference shows no help", () => {
  assert.equal(welcomeVisible(snapshot({ firstRun: undefined })), false);
  assert.equal(welcomeVisible(snapshot({ firstRun: {} })), false);
  assert.equal(welcomeVisible(null), false);
});

test("the help never gates sending", () => {
  const state = snapshot();
  assert.equal(welcomeVisible(state), true);
  assert.equal(composerState(state, "hello").canSend, true);
});

test("the help is brief and makes no approval promise Dinosaurio cannot keep", () => {
  const copy = WELCOME.lines.join(" ");
  assert.ok(WELCOME.lines.length <= 3);
  assert.ok(copy.length < 420);
  assert.doesNotMatch(copy, /always asks|asks (you )?(first|for permission)|before (it )?(runs|executing|running)|you (approve|confirm)|safe(ly)?|sandbox/i);
  assert.match(copy, /declined/);
  // Issue #19: only what is true when Cursor sends a request; never "always" or "before it runs".
  assert.match(copy, /When it asks to run a command, you can allow it once or deny it in the panel\./);
  assert.match(copy, /read files without asking/);
  assert.equal(WELCOME.dismiss, "Got it");
});
