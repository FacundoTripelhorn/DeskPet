import test from "node:test";
import assert from "node:assert/strict";
import { PetAnimation as Pet, Scene } from "../pet/catalog.mjs";
import { desktopCue } from "./desktop-cue.mjs";

const draft = { panelOpen: true, pet: Pet.ATTENTIVE, phase: "idle", messages: [], conversation: { live: false } };
const signedOut = { ...draft, auth: { checked: true, authenticated: false } };
const missing = { ...signedOut, cli: { available: false } };

test("connection scenes follow the same checked state as the panel", () => {
  assert.equal(desktopCue(null), null);
  assert.equal(desktopCue(draft), Scene.HELLO);
  assert.equal(desktopCue({ ...draft, panelOpen: false }), null);
  assert.equal(desktopCue(signedOut), Scene.KEY);
  assert.equal(desktopCue(missing), Scene.NOT_FOUND);
  assert.equal(desktopCue({ ...missing, checkingCursor: true }), Scene.INSPECT);
  assert.equal(desktopCue({ ...missing, viewing: { id: "saved" } }), null);
  for (const pet of [Pet.FOLDER, Pet.HISTORY, Pet.WAITING, Pet.ERROR, Pet.STALLED, Pet.DISCONNECTED, Pet.CONNECTING, Pet.COMPLETED]) {
    assert.equal(desktopCue({ ...missing, pet }), null, pet);
  }
});

test("thinking needs a focused turn without output, stopping needs confirmed cancellation", () => {
  const running = { ...draft, phase: "working", pet: Pet.WORKING };
  assert.equal(desktopCue(running), Scene.THINK);
  assert.equal(desktopCue({ ...draft, pet: Pet.WORKING }), null);
  assert.equal(desktopCue({ ...running, activity: "Reading" }), null);
  assert.equal(desktopCue({ ...running, messages: [{ role: "assistant", status: "streaming", content: "Hi" }] }), null);
  assert.equal(desktopCue({ ...draft, phase: "cancelled" }), Scene.STOP);
});
