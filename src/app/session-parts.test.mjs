import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RecoveryGate } from "./recovery-gate.mjs";
import { PREVIOUS_STOPPING, Refusal, refuse, startRefusal } from "./start-refusal.mjs";
import { Lifecycle } from "./runtime-records.mjs";
import { liveAuth, setupInProgress } from "./status-probe.mjs";
import { WorkspaceLocks, isWorkspaceError } from "./workspace-locks.mjs";

/** @param {string} id */
const runtime = (id, providerSessionId = null) => ({ adapter: null, conversation: { id, providerSessionId } });

/** @param {Partial<import("./start-refusal.mjs").SlotState<ReturnType<typeof runtime>>>} [fields] */
function state(fields = {}) {
  return { closed: false, recovered: true, blockedReason: () => null, runtimes: new Map(), maxLiveSessions: 2, stopping: () => false, ...fields };
}

const START = { restoring: false, providerSessionId: null };

test("refuse marks the error unsent and flags why", () => {
  const error = refuse("No room.");
  assert.equal(error.message, "No room.");
  assert.equal(error.unsent, true);
  assert.equal(error.capacity, true);
  assert.equal(refuse("Held.", Refusal.WORKSPACE).workspace, true);
});

test("a free slot is not refused", () => {
  assert.equal(startRefusal(state(), runtime("a"), START), null);
});

test("a full manager refuses, and says a slot is draining when one is", () => {
  const runtimes = new Map([["a", runtime("a")], ["b", runtime("b")]]);
  assert.equal(startRefusal(state({ runtimes }), runtime("c"), START)?.capacity, true);
  const draining = startRefusal(state({ runtimes, stopping: (held) => held.conversation.id === "b" }), runtime("c"), START);
  assert.equal(draining?.message, PREVIOUS_STOPPING);
});

test("a restore waits for the sweep's blocked reason; a plain start does not", () => {
  const blocked = state({ blockedReason: () => "Still checking." });
  assert.equal(startRefusal(blocked, runtime("a"), { restoring: true, providerSessionId: null })?.message, "Still checking.");
  assert.equal(startRefusal(blocked, runtime("a"), START), null);
});

test("a Cursor session open in another conversation is refused", () => {
  const runtimes = new Map([["a", runtime("a", "s-1")]]);
  const refused = startRefusal(state({ runtimes }), runtime("b"), { restoring: true, providerSessionId: "s-1" });
  assert.equal(refused?.message, "This Cursor session is already open.");
});

test("the gate runs steps one at a time, after the sweep", async () => {
  /** @type {string[]} */
  const order = [];
  const gate = new RecoveryGate({ recover: async () => order.push("sweep"), retry: async () => undefined });
  assert.equal(gate.recovered, false);
  const first = gate.serialize(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    order.push("first");
  });
  const second = gate.serialize(() => order.push("second"));
  await Promise.all([first, second]);
  assert.deepEqual(order, ["sweep", "first", "second"]);
  assert.equal(gate.recovered, true);
});

test("a failed sweep still opens the gate", async () => {
  const gate = new RecoveryGate({ recover: async () => { throw new Error("query timed out"); }, retry: async () => undefined });
  await gate.ensure();
  assert.equal(gate.recovered, true);
});

test("login is read from a live session, and setup blocks a status check", () => {
  const live = { adapter: { sessionId: "s", auth: { authenticated: true } } };
  const starting = { adapter: { sessionReservation: 1, sessionId: null } };
  const ended = { adapter: { disposed: true, sessionId: "old", auth: { authenticated: false } } };
  assert.deepEqual(liveAuth([ended, live]), { authenticated: true });
  assert.equal(liveAuth([ended, { adapter: null }]), null);
  assert.equal(setupInProgress([starting]), true);
  assert.equal(setupInProgress([{ adapter: null, lifecycle: Lifecycle.RESTORING }]), true);
  assert.equal(setupInProgress([live]), false);
});

test("isWorkspaceError tells a lock refusal from any other error", () => {
  const locks = new WorkspaceLocks();
  const folder = mkdtempSync(join(tmpdir(), "deskpet-lock-"));
  try {
    locks.acquire({}, folder);
    let refused;
    try {
      locks.acquire({}, folder);
    } catch (error) {
      refused = error;
    }
    assert.equal(isWorkspaceError(refused), true);
    assert.equal(isWorkspaceError(new Error("other")), false);
    assert.equal(isWorkspaceError({ workspace: true }), false);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
