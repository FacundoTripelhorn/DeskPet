import assert from "node:assert/strict";
import test from "node:test";
import { panelPhaseForEvent, petAnimationForEvent } from "./pet-state.mjs";

test("run events map to pet animations and panel phases", () => {
  assert.equal(petAnimationForEvent("idle", { type: "run_started" }), "working");
  assert.equal(panelPhaseForEvent("idle", { type: "run_started" }), "working");

  assert.equal(petAnimationForEvent("working", { type: "assistant_delta", text: "Hi" }), "working");
  assert.equal(petAnimationForEvent("working", { type: "tool_started" }), "working");
  assert.equal(petAnimationForEvent("waiting", { type: "tool_updated" }), "waiting");

  assert.equal(petAnimationForEvent("working", { type: "permission_requested" }), "waiting");
  assert.equal(panelPhaseForEvent("working", { type: "permission_requested" }), "working");
  assert.equal(petAnimationForEvent("waiting", { type: "permission_decided" }), "working");

  assert.equal(petAnimationForEvent("working", { type: "run_completed" }), "completed");
  assert.equal(panelPhaseForEvent("working", { type: "run_completed" }), "completed");

  assert.equal(petAnimationForEvent("working", { type: "run_cancelled" }), "idle");
  assert.equal(panelPhaseForEvent("working", { type: "run_cancelled" }), "cancelled");

  assert.equal(petAnimationForEvent("working", { type: "run_failed" }), "error");
  assert.equal(panelPhaseForEvent("working", { type: "run_failed" }), "error");

  assert.equal(petAnimationForEvent("working", { type: "run_stalled" }), "error");
  assert.equal(panelPhaseForEvent("working", { type: "run_stalled" }), "stalled");
  assert.equal(panelPhaseForEvent("disconnected", { type: "run_stalled" }), "disconnected");
  assert.equal(petAnimationForEvent("error", { type: "run_resumed" }), "working");
  assert.equal(panelPhaseForEvent("stalled", { type: "run_resumed" }), "working");
  assert.equal(panelPhaseForEvent("stalled", { type: "assistant_delta" }), "working");

  assert.equal(petAnimationForEvent("working", { type: "provider_disconnected" }), "error");
  assert.equal(panelPhaseForEvent("working", { type: "provider_disconnected" }), "disconnected");
});

test("a queued instruction does not pretend the pet is working", () => {
  assert.equal(petAnimationForEvent("idle", { type: "instruction_queued" }), "idle");
  assert.equal(panelPhaseForEvent("idle", { type: "instruction_queued" }), "idle");
  assert.equal(petAnimationForEvent("working", { type: "instruction_discarded" }), "working");
  assert.equal(panelPhaseForEvent("cancelled", { type: "instruction_discarded" }), "cancelled");
});

test("a failure after disconnect stays disconnected in the panel", () => {
  assert.equal(panelPhaseForEvent("disconnected", { type: "run_failed" }), "disconnected");
  assert.equal(panelPhaseForEvent("disconnected", { type: "assistant_delta" }), "disconnected");
  assert.equal(petAnimationForEvent("error", { type: "run_failed" }), "error");
});

test("unknown events keep the current animation", () => {
  assert.equal(petAnimationForEvent("completed", { type: "session_update" }), "completed");
  assert.equal(petAnimationForEvent("completed", { type: "history_replay" }), "completed");
  assert.equal(panelPhaseForEvent("completed", {}), "completed");
  assert.equal(petAnimationForEvent(undefined, { type: "nope" }), "idle");
});
