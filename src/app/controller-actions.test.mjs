import assert from "node:assert/strict";
import test from "node:test";
import { endSession, runtimeForAction, sendPromptTo } from "./controller-actions.mjs";
import {
  APPROVAL_ARM_MS, BRING_PANEL_FORWARD, NOT_ARMED, NO_LONGER_WAITING, OTHER_CONVERSATION, answerPermission, reportApprovalsPresented,
} from "./controller-approvals.mjs";
import { NOT_ON_SCREEN, SEND_IN_SAVED } from "./controller-messages.mjs";
import { PanelPhase } from "./pet-state.mjs";
import { Surface } from "./surface.mjs";
import { Answer } from "./validate.mjs";

const SHOWN_ID = "shown";
const OTHER_ID = "other";
const REQUEST_ID = "request";
const RUNTIME_ID = "runtime";
const FINGERPRINT = "f".repeat(64);
const START = 10_000;

/** A focused runtime with one waiting request, on an open panel. */
function stubController() {
  const clock = { now: START };
  const approval = { requestId: REQUEST_ID, conversationId: SHOWN_ID, createdAt: START, adapter: null };
  const runtime = {
    conversation: { id: SHOWN_ID },
    runtimeId: RUNTIME_ID,
    adapter: { busy: false },
    sessions: [{ active: true }],
    phase: PanelPhase.WORKING,
    approvals: [approval],
    findApproval: (/** @type {string} */ id) => (id === REQUEST_ID ? approval : null),
  };
  const controller = /** @type {import("./controller.mjs").DeskPetController} */ (/** @type {unknown} */ ({
    closed: false,
    viewing: null,
    runtime,
    panelShownAt: START,
    presentedAt: new Map(),
    now: () => clock.now,
    shownConversation: (/** @type {string} */ surface) => (surface === Surface.PANEL ? SHOWN_ID : null),
    publish() {},
    snapshot: () => ({}),
  }));
  return { controller, clock };
}

test("an action naming a conversation that is not on screen is refused before anything runs", () => {
  const { controller } = stubController();
  assert.throws(() => runtimeForAction(controller, Surface.PANEL, { conversationId: OTHER_ID }), new RegExp(NOT_ON_SCREEN));
  assert.throws(() => runtimeForAction(controller, Surface.QUICK, { conversationId: SHOWN_ID }), new RegExp(NOT_ON_SCREEN));
  assert.equal(runtimeForAction(controller, Surface.PANEL, { conversationId: SHOWN_ID }), controller.runtime);
  Object.assign(controller, { viewing: { id: SHOWN_ID } });
  assert.throws(() => sendPromptTo(controller, Surface.PANEL, { conversationId: SHOWN_ID, text: "hi" }), (error) => {
    assert.equal(error.message, SEND_IN_SAVED);
    return true;
  });
});

test("End session refuses a stale session id, and a running turn nobody confirmed stopping", async () => {
  const { controller } = stubController();
  await assert.rejects(endSession(controller, { conversationId: SHOWN_ID, sessionId: "stale" }), new RegExp(NOT_ON_SCREEN));
  await assert.rejects(endSession(controller, { conversationId: SHOWN_ID, sessionId: RUNTIME_ID }), new RegExp(NOT_ON_SCREEN));
});

test("Allow once counts only on a focused panel, for a card shown long enough", () => {
  const { controller, clock } = stubController();
  const reply = { conversationId: SHOWN_ID, requestId: REQUEST_ID, decision: Answer.ALLOW, fingerprint: FINGERPRINT };
  assert.equal(answerPermission(controller, { ...reply, requestId: "gone" }).error, NO_LONGER_WAITING);
  assert.equal(answerPermission(controller, { ...reply, conversationId: OTHER_ID }).error, OTHER_CONVERSATION);
  assert.equal(answerPermission(controller, reply, { focused: false }).error, BRING_PANEL_FORWARD);
  assert.equal(answerPermission(controller, reply, { focused: true, focusedSince: START }).error, NOT_ARMED);
  reportApprovalsPresented(controller, { conversationId: SHOWN_ID, requestIds: [REQUEST_ID, "unknown"] });
  assert.deepEqual([...controller.presentedAt.keys()], [REQUEST_ID]);
  clock.now = START + APPROVAL_ARM_MS - 1;
  assert.equal(answerPermission(controller, reply, { focused: true, focusedSince: START }).error, NOT_ARMED);
  // Armed, but the adapter is gone: nothing is allowed.
  clock.now = START + APPROVAL_ARM_MS;
  const forgotten = /** @type {string[]} */ ([]);
  Object.assign(controller.runtime, { forgetApproval: (/** @type {string} */ id) => forgotten.push(id) });
  assert.equal(answerPermission(controller, reply, { focused: true, focusedSince: START }).error, NO_LONGER_WAITING);
  assert.deepEqual(forgotten, [REQUEST_ID]);
});
