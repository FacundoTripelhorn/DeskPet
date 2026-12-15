import assert from "node:assert/strict";
import test from "node:test";
import { noteDecision, noteRequest, permissionExplanation } from "./runtime-approvals.mjs";
import { DIAGNOSTIC, fromProvider, stopReasonText, unsentError } from "./runtime-diagnostics.mjs";
import {
  MAX_TOOLS,
  beginAssistant,
  hasMessageInFlight,
  markInterrupted,
  pushUserMessage,
  upsertTool,
} from "./runtime-messages.mjs";

/** @returns {import("./runtime-messages.mjs").MessageWindow & { tools: import("./runtime-messages.mjs").LiveTool[] }} */
function emptyWindow() {
  return { messages: [], assistantRaw: "", tools: [] };
}

test("a failed turn explains known stop reasons and falls back to the generic failure", () => {
  assert.equal(stopReasonText("max_tokens"), "The reply reached Cursor's length limit.");
  assert.equal(stopReasonText("toString"), DIAGNOSTIC.turnFailed);
  assert.equal(stopReasonText(undefined), DIAGNOSTIC.turnFailed);
});

test("only errors marked as Cursor's or the transport's count as provider text", () => {
  assert.equal(fromProvider(Object.assign(new Error("x"), { rpcError: true })), true);
  assert.equal(fromProvider(Object.assign(new Error("x"), { transportError: true })), true);
  assert.equal(fromProvider(new Error("x")), false);
  assert.equal(fromProvider(null), false);
  assert.equal(unsentError("not sent").unsent, true);
});

test("a tool update with only a status keeps the earlier title and maps the status onto the step", () => {
  const window = emptyWindow();
  const reply = beginAssistant(window);
  upsertTool(window, { toolCallId: "t1", title: "Read notes", kind: "read", status: "pending" });
  upsertTool(window, { toolCallId: "t1", status: "success" });
  assert.deepEqual(window.tools, [{ id: "t1", title: "Read notes", kind: "read", status: "success" }]);
  assert.deepEqual(reply.steps, [{ id: "t1", title: "Read notes", kind: "read", status: "completed" }]);
  upsertTool(window, { toolCallId: "t1", status: "something new" });
  assert.equal(reply.steps?.[0].status, "updated");
});

test("a reply keeps only its newest steps", () => {
  const window = emptyWindow();
  const reply = beginAssistant(window);
  for (let index = 0; index <= MAX_TOOLS; index += 1) upsertTool(window, { toolCallId: `t${index}`, status: "running" });
  assert.equal(reply.steps?.length, MAX_TOOLS);
  assert.equal(reply.steps?.[0].id, "t1");
  assert.equal(window.tools.length, MAX_TOOLS);
});

test("an interrupted turn keeps its partial reply, settles running steps and leaves queued messages unsent", () => {
  const window = emptyWindow();
  pushUserMessage(window, "later", "queued");
  const reply = beginAssistant(window);
  upsertTool(window, { toolCallId: "t1", status: "running" });
  window.assistantRaw = "half a reply";
  assert.equal(hasMessageInFlight(window), true);
  markInterrupted(window);
  assert.equal(reply.status, "interrupted");
  assert.equal(reply.content, "half a reply");
  assert.equal(reply.steps?.[0].status, "updated");
  assert.equal(window.messages[0].status, "unsent");
  assert.equal(hasMessageInFlight(window), false);
});

test("a request rejected without asking leaves only its decision on the reply", () => {
  const saves = /** @type {boolean[]} */ ([]);
  const host = {
    ...emptyWindow(),
    conversation: { id: "c1" },
    approvals: [],
    permissions: [],
    pendingPermission: null,
    activity: null,
    now: () => 0,
    hooks: { shouldDenyApprovals: () => false },
    touch: () => {},
    /** @param {boolean} [immediate] */
    persist: (immediate) => { saves.push(Boolean(immediate)); },
  };
  const reply = beginAssistant(host);
  noteRequest(host, { type: "permission_requested", title: "rm -rf build", kind: "execute" }, null);
  assert.equal(host.activity, "Waiting for permission");
  noteDecision(host, { type: "permission_decided", decision: "reject", reason: "too-long" });
  assert.equal(host.pendingPermission, null);
  assert.deepEqual(reply.steps, [{
    id: "permission-0",
    title: "Didn't run rm -rf build · too long to show in full",
    kind: "execute",
    status: "denied",
  }]);
  assert.equal(host.permissions[0].explanation, permissionExplanation("reject", "too-long"));
  assert.deepEqual(saves, [false]);
  assert.equal(host.activity, null);
});
