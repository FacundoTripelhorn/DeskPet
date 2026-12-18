import assert from "node:assert/strict";
import test from "node:test";
import { PetAnimation, conversationPet, desktopPet, panelPhaseForEvent, petAnimationForEvent } from "./pet-state.mjs";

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

  assert.equal(petAnimationForEvent("working", { type: "run_stalled" }), "stalled");
  assert.equal(panelPhaseForEvent("working", { type: "run_stalled" }), "stalled");
  assert.equal(panelPhaseForEvent("disconnected", { type: "run_stalled" }), "disconnected");
  assert.equal(petAnimationForEvent("stalled", { type: "run_resumed" }), "working");
  assert.equal(panelPhaseForEvent("stalled", { type: "run_resumed" }), "working");
  assert.equal(panelPhaseForEvent("stalled", { type: "assistant_delta" }), "working");

  assert.equal(petAnimationForEvent("working", { type: "provider_disconnected" }), "disconnected");
  assert.equal(panelPhaseForEvent("working", { type: "provider_disconnected" }), "disconnected");
});

test("a queued instruction does not pretend the pet is working", () => {
  assert.equal(petAnimationForEvent("idle", { type: "instruction_queued" }), "idle");
  assert.equal(panelPhaseForEvent("idle", { type: "instruction_queued" }), "idle");
  assert.equal(petAnimationForEvent("working", { type: "instruction_discarded" }), "working");
  assert.equal(panelPhaseForEvent("cancelled", { type: "instruction_discarded" }), "cancelled");
});

test("a failure after disconnect stays disconnected in the panel and on the pet", () => {
  assert.equal(panelPhaseForEvent("disconnected", { type: "run_failed" }), "disconnected");
  assert.equal(panelPhaseForEvent("disconnected", { type: "assistant_delta" }), "disconnected");
  assert.equal(petAnimationForEvent("error", { type: "run_failed" }), "error");
  assert.equal(petAnimationForEvent("disconnected", { type: "run_failed" }), "disconnected");
});

test("unknown events keep the current animation", () => {
  assert.equal(petAnimationForEvent("completed", { type: "session_update" }), "completed");
  assert.equal(petAnimationForEvent("completed", { type: "history_replay" }), "completed");
  assert.equal(panelPhaseForEvent("completed", {}), "completed");
  assert.equal(petAnimationForEvent(undefined, { type: "nope" }), "idle");
});

test("a conversation setting up its session shows him connecting until an event says otherwise", () => {
  assert.equal(conversationPet(PetAnimation.IDLE, true), PetAnimation.CONNECTING);
  assert.equal(conversationPet(PetAnimation.WORKING, true), PetAnimation.WORKING);
  assert.equal(conversationPet(PetAnimation.IDLE, false), PetAnimation.IDLE);
});

test("the desktop adds the folder search and the attentive pose without hiding work or problems", () => {
  const calm = { choosingFolder: false, attentive: false };
  assert.equal(desktopPet([PetAnimation.IDLE], calm), PetAnimation.IDLE);
  assert.equal(desktopPet([PetAnimation.IDLE], { ...calm, attentive: true }), PetAnimation.ATTENTIVE);
  assert.equal(desktopPet([PetAnimation.COMPLETED], { ...calm, attentive: true }), PetAnimation.COMPLETED);
  // Choosing a folder outranks starting and done, never work, a problem or a request.
  const choosing = { choosingFolder: true, attentive: true };
  assert.equal(desktopPet([PetAnimation.IDLE], choosing), PetAnimation.FOLDER);
  assert.equal(desktopPet([PetAnimation.CONNECTING, PetAnimation.COMPLETED], choosing), PetAnimation.FOLDER);
  for (const busy of [PetAnimation.WORKING, PetAnimation.STALLED, PetAnimation.ERROR, PetAnimation.DISCONNECTED, PetAnimation.WAITING]) {
    assert.equal(desktopPet([busy], choosing), busy);
  }
  // Across conversations: needs you, then a problem, then working, then starting, then done.
  assert.equal(desktopPet([PetAnimation.WORKING, PetAnimation.WAITING, PetAnimation.ERROR], calm), PetAnimation.WAITING);
  assert.equal(desktopPet([PetAnimation.WORKING, PetAnimation.DISCONNECTED], calm), PetAnimation.DISCONNECTED);
  assert.equal(desktopPet([PetAnimation.STALLED, PetAnimation.WORKING], calm), PetAnimation.STALLED);
  assert.equal(desktopPet([PetAnimation.COMPLETED, PetAnimation.CONNECTING], calm), PetAnimation.CONNECTING);
});

test("his walk shows only while he would otherwise be resting", () => {
  const walking = { choosingFolder: false, attentive: false, gait: PetAnimation.WALKING };
  const running = { ...walking, gait: PetAnimation.RUNNING };
  assert.equal(desktopPet([PetAnimation.IDLE], running), PetAnimation.RUNNING);
  assert.equal(desktopPet([PetAnimation.WORKING], running), PetAnimation.WORKING);
  assert.equal(desktopPet([PetAnimation.COMPLETED], { ...running, attentive: true }), PetAnimation.COMPLETED);
  assert.equal(desktopPet([PetAnimation.IDLE], walking), PetAnimation.WALKING);
  assert.equal(desktopPet([PetAnimation.COMPLETED], walking), PetAnimation.WALKING);
  assert.equal(desktopPet([PetAnimation.IDLE], { ...walking, attentive: true }), PetAnimation.ATTENTIVE);
  for (const busy of [PetAnimation.WORKING, PetAnimation.WAITING, PetAnimation.ERROR, PetAnimation.CONNECTING]) {
    assert.equal(desktopPet([busy], walking), busy);
  }
  assert.equal(desktopPet([PetAnimation.IDLE], { ...walking, choosingFolder: true }), PetAnimation.FOLDER);
});

test("reading a saved conversation only replaces the attentive pose", () => {
  const reading = { choosingFolder: false, attentive: true, viewing: true };
  assert.equal(desktopPet([PetAnimation.IDLE], reading), PetAnimation.HISTORY);
  assert.equal(desktopPet([PetAnimation.WORKING], reading), PetAnimation.WORKING);
  assert.equal(desktopPet([PetAnimation.WAITING], reading), PetAnimation.WAITING);
  assert.equal(desktopPet([PetAnimation.IDLE], { ...reading, choosingFolder: true }), PetAnimation.FOLDER);
});
