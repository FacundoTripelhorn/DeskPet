import assert from "node:assert/strict";
import test from "node:test";
import { ConversationRuntime } from "./conversation-runtime.mjs";
import { CONVERSATION_STATUSES, MAX_UNREAD } from "./conversation-record.mjs";
import { ConversationStatus } from "./conversation-status.mjs";
import { WAITING_FOR_PERMISSION as TOOL_ACTIVITY, activityLabel } from "./messages.mjs";
import { PET_ANIMATIONS, PetAnimation } from "./pet-state.mjs";
import { noteDecision, noteRequest, permissionExplanation } from "./runtime-approvals.mjs";
import { DIAGNOSTIC, fromProvider, stopReasonText, unsentError } from "./runtime-diagnostics.mjs";
import { applyEvent } from "./runtime-events.mjs";
import {
  MAX_TOOLS,
  beginAssistant,
  hasMessageInFlight,
  markInterrupted,
  pushUserMessage,
  upsertTool,
} from "./runtime-messages.mjs";
import { removeQueuedMessage } from "./runtime-prompts.mjs";
import { noteUnread } from "./runtime-reads.mjs";
import { activeRecord } from "./runtime-records.mjs";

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

test("a reply read again moves to the end, and only the newest unread replies are kept", () => {
  const runtime = new ConversationRuntime();
  for (let index = 0; index < MAX_UNREAD; index += 1) noteUnread(runtime, `r${index}`);
  noteUnread(runtime, "r0");
  noteUnread(runtime, "new");
  assert.equal(runtime.unread.size, MAX_UNREAD);
  assert.equal(runtime.unread.has("r1"), false);
  assert.deepEqual([...runtime.unread].slice(-2), ["r0", "new"]);
});

test("an event that names another provider session, or replays history, changes nothing", () => {
  /** @type {unknown[]} */
  const published = [];
  const runtime = new ConversationRuntime({ hooks: { publish: (update) => { published.push(update); } } });
  runtime.conversation.providerSessionId = "mine";
  applyEvent(runtime, { type: "assistant_delta", sessionId: "other", text: "not mine" }, null);
  assert.deepEqual(runtime.messages, []);
  assert.deepEqual(published, []);
  applyEvent(runtime, { type: "history_replay", sessionId: "mine", text: "old" }, null);
  assert.deepEqual(runtime.messages, []);
  assert.deepEqual(published, [undefined]);
  applyEvent(runtime, { type: "assistant_delta", sessionId: "mine", text: "hello" }, null);
  assert.equal(runtime.messages[0]?.content, "hello");
  assert.deepEqual(published.at(-1), { visible: false, runtime });
});

test("the last copy of a leaving conversation keeps a read that is still being confirmed unread", () => {
  const runtime = new ConversationRuntime();
  assert.equal(activeRecord(runtime), null, "nothing to save before the first message");
  runtime.conversation.createdAt = 1;
  runtime.conversation.status = "active";
  pushUserMessage(runtime, "hi");
  noteUnread(runtime, "a1");
  runtime.readPending.set("a1", null);
  assert.deepEqual(activeRecord(runtime)?.unreadMessageIds, []);
  assert.deepEqual(activeRecord(runtime, { settledOnly: true })?.unreadMessageIds, ["a1"]);
});

test("only a message still waiting in the queue can be taken back", () => {
  const runtime = new ConversationRuntime();
  const sent = pushUserMessage(runtime, "already sent");
  assert.throws(() => removeQueuedMessage(runtime, sent.id), /no longer waiting/);
  assert.equal(runtime.messages.length, 1);
});

test("saved statuses and the panel's names come from one definition", () => {
  assert.deepEqual([...CONVERSATION_STATUSES], Object.values(ConversationStatus));
  assert.deepEqual(PET_ANIMATIONS, Object.values(PetAnimation));
  assert.equal(TOOL_ACTIVITY, activityLabel({ type: "permission_requested" }));
});
