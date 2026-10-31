import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CursorAdapter } from "../providers/cursor/adapter.mjs";
import { ConversationRuntime, DIAGNOSTIC } from "./conversation-runtime.mjs";
import { ConversationStore } from "./conversation-store.mjs";
import { INIT_RESULT, createFakeAgent, waitFor } from "./fake-cursor-agent.mjs";
import { SessionManager } from "./session-manager.mjs";

/** Issue #30 PR 3: a ConversationRuntime owns one conversation's state and its one adapter. */

function workdir() {
  return mkdtempSync(join(tmpdir(), "deskpet-runtime-"));
}

function harness({ maxLiveSessions } = {}) {
  const agent = createFakeAgent();
  const manager = new SessionManager({
    maxLiveSessions,
    createAdapter: (cwd) => new CursorAdapter({ cwd, spawnImpl: (dir) => agent.spawn(dir), timeoutMs: 1500, interactivePermissions: true }),
  });
  return { agent, manager };
}

function recordingHooks(extra = {}) {
  const calls = { publish: 0, previews: [], cleared: 0, newRecords: [] };
  return {
    calls,
    hooks: {
      publish: () => { calls.publish += 1; },
      armPreview: (message) => calls.previews.push(message.id),
      clearPreview: () => { calls.cleared += 1; },
      onNewRecord: (id) => calls.newRecords.push(id),
      ...extra,
    },
  };
}

async function handshakeChild(child, { login = true } = {}) {
  await waitFor(() => child.count("initialize") > 0, "initialize");
  child.reply(child.last("initialize").id, INIT_RESULT);
  await waitFor(() => child.count("authenticate") > 0, "authenticate");
  if (login) child.reply(child.last("authenticate").id, {});
  else child.fail(child.last("authenticate").id, { code: -32000, message: "not logged in" });
}

/** A runtime with a live Cursor session, set up the way the controller does it. */
async function liveRuntime(manager, agent, { cwd = workdir(), sessionId = "sess-1", store = null, hooks = {} } = {}) {
  const runtime = new ConversationRuntime({ store, hooks });
  const spawned = agent.spawnCount;
  const adapter = manager.attach(runtime, cwd);
  const ready = adapter.getAuthStatus();
  await waitFor(() => agent.spawnCount > spawned, "spawn");
  const child = agent.children.at(-1);
  await handshakeChild(child);
  await ready;
  const creating = adapter.createSession({ cwd });
  await waitFor(() => child.count("session/new") > 0, "session/new");
  child.reply(child.last("session/new").id, { sessionId });
  await creating;
  runtime.markSessionStarted({ providerSessionId: sessionId, cwd, context: { kind: "general", cwd, label: "General chat" } });
  return { runtime, adapter, child, cwd };
}

function chunk(child, sessionId, text) {
  child.notify("session/update", { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } });
}

function send(runtime, text) {
  return runtime.submitPrompt(runtime.activeSession(), text, null);
}

const PERMISSION = (sessionId, command) => ({
  sessionId,
  options: [
    { optionId: "allow-once", kind: "allow_once" },
    { optionId: "reject-once", kind: "reject_once" },
  ],
  toolCall: { toolCallId: `call-${command}`, title: `\`${command}\``, kind: "execute", rawInput: { command } },
});

test("a runtime owns exactly one adapter, hears only its events, and stops hearing them once released", async () => {
  const { agent, manager } = harness();
  const { runtime, adapter, child } = await liveRuntime(manager, agent);
  try {
    assert.equal(manager.ownerOf(adapter), runtime);
    assert.equal(runtime.lifecycle, "live");
    assert.throws(() => manager.attach(runtime, workdir()), /already has a Cursor process/);
    assert.throws(() => runtime.bindAdapter(adapter), /already has a Cursor process/);

    // Another adapter's events never reach this runtime, whatever they say.
    const stranger = new CursorAdapter({ cwd: workdir(), spawnImpl: () => agent.spawn() });
    runtime.onEvent({ type: "assistant_delta", sessionId: "sess-1", text: "ghost" }, stranger);
    runtime.onEvent({ type: "run_completed", sessionId: "sess-1" }, stranger);
    assert.equal(runtime.messages.length, 0);
    assert.equal(runtime.unread.size, 0);

    await manager.release(runtime);
    assert.equal(runtime.adapter, null);
    assert.equal(runtime.queue, null);
    assert.equal(adapter.disposed, true);
    assert.equal(child.exited, true);
    assert.equal(manager.processes.size, 0);
    assert.equal(manager.used, 0);
    // Its own disposal was not reported as a disconnect, and late events change nothing.
    assert.equal(runtime.error, null);
    adapter.emit({ type: "assistant_delta", sessionId: "sess-1", text: "late" });
    assert.equal(runtime.messages.length, 0);
  } finally {
    await manager.disposeAll();
  }
});

test("streaming, tools and completion stay in the runtime; completion is unread and asks for a preview", async () => {
  const { agent, manager } = harness();
  const { calls, hooks } = recordingHooks();
  const { runtime, child } = await liveRuntime(manager, agent, { hooks });
  try {
    const turn = send(runtime, "Summarize the folder");
    await waitFor(() => child.count("session/prompt") === 1, "prompt");
    assert.equal(calls.cleared, 1, "sending clears a stale preview");
    child.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read README", kind: "read", status: "in_progress" },
    });
    chunk(child, "sess-1", "The folder has ");
    chunk(child, "sess-1", "a README.");
    await waitFor(() => runtime.streamingAssistant()?.content === "The folder has a README.", "stream");
    assert.equal(runtime.phase, "working");
    assert.deepEqual(runtime.tools.map((tool) => [tool.id, tool.title, tool.status]), [["t1", "Read README", "in_progress"]]);
    child.notify("session/update", { sessionId: "sess-1", update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" } });
    await waitFor(() => runtime.tools[0]?.status === "completed", "tool done");

    child.reply(child.last("session/prompt").id, { stopReason: "end_turn" });
    await turn;
    const reply = runtime.messages.at(-1);
    assert.equal(reply.role, "assistant");
    assert.equal(reply.status, "complete");
    assert.equal(reply.content, "The folder has a README.");
    assert.deepEqual(reply.steps.map((step) => [step.id, step.status]), [["t1", "completed"]]);
    assert.deepEqual([...runtime.unread], [reply.id]);
    assert.deepEqual(calls.previews, [reply.id]);
    assert.equal(runtime.phase, "completed");
    assert.ok(calls.publish > 0);
  } finally {
    await manager.disposeAll();
  }
});

test("queued prompts wait in order, and removing one removes only that message", async () => {
  const { agent, manager } = harness();
  const { runtime, child } = await liveRuntime(manager, agent);
  try {
    const first = send(runtime, "First");
    await waitFor(() => child.count("session/prompt") === 1, "first prompt");
    await send(runtime, "Second");
    await send(runtime, "Third");
    const waiting = runtime.messages.filter((message) => message.status === "queued");
    assert.deepEqual(waiting.map((message) => message.content), ["Second", "Third"]);
    assert.equal(runtime.queued, 2);

    runtime.removeQueuedMessage(waiting[0].id);
    assert.deepEqual(runtime.messages.filter((message) => message.status === "queued").map((message) => message.content), ["Third"]);
    assert.ok(runtime.removedMessageIds.has(waiting[0].id));
    assert.equal(runtime.queued, 1);
    assert.throws(() => runtime.removeQueuedMessage(waiting[0].id), /no longer waiting/);

    child.reply(child.last("session/prompt").id, { stopReason: "end_turn" });
    await first;
    await waitFor(() => child.count("session/prompt") === 2, "drained prompt");
    assert.equal(child.last("session/prompt").params.prompt[0].text, "Third");
    child.reply(child.last("session/prompt").id, { stopReason: "end_turn" });
    await waitFor(() => runtime.phase === "completed", "second turn done");
    assert.equal(child.count("session/prompt"), 2, "the removed prompt is never sent");
  } finally {
    await manager.disposeAll();
  }
});

test("cancel stops only this runtime's turn (two runtimes in a manager unit test)", async () => {
  // Capacity 2 exists only in this manager-level test; the controller ships with a limit of 1.
  const { agent, manager } = harness({ maxLiveSessions: 2 });
  const a = await liveRuntime(manager, agent, { sessionId: "sess-a" });
  const b = await liveRuntime(manager, agent, { sessionId: "sess-b" });
  try {
    const turnA = send(a.runtime, "Long A");
    const turnB = send(b.runtime, "Long B");
    await waitFor(() => a.child.count("session/prompt") === 1 && b.child.count("session/prompt") === 1, "both prompts");
    a.runtime.cancel();
    await waitFor(() => a.child.count("session/cancel") === 1, "cancel A");
    assert.equal(b.child.count("session/cancel"), 0);
    assert.equal(a.child.last("session/cancel").params.sessionId, "sess-a");
    a.child.reply(a.child.last("session/prompt").id, { stopReason: "cancelled" });
    await turnA;
    assert.equal(a.runtime.phase, "cancelled");
    assert.equal(b.runtime.phase, "working");
    chunk(b.child, "sess-b", "still going");
    b.child.reply(b.child.last("session/prompt").id, { stopReason: "end_turn" });
    await turnB;
    assert.equal(b.runtime.phase, "completed");
    assert.equal(b.runtime.messages.at(-1).content, "still going");
    assert.equal(a.runtime.messages.some((message) => message.content === "still going"), false);
  } finally {
    await manager.disposeAll();
  }
});

test("an approval belongs to its runtime, is denied on request, and its reply records why", async () => {
  const { agent, manager } = harness();
  const { runtime, child } = await liveRuntime(manager, agent);
  try {
    const turn = send(runtime, "Run it");
    await waitFor(() => child.count("session/prompt") === 1, "prompt");
    // Cursor describes the exact command first; only such a command waits for the person.
    child.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "tool_call", toolCallId: "call-echo hi", kind: "execute", title: "`echo hi`", status: "pending", rawInput: { command: "echo hi" } },
    });
    child.request(41, "session/request_permission", PERMISSION("sess-1", "echo hi"));
    await waitFor(() => runtime.approvals.length === 1, "approval held");
    const [card] = runtime.approvalsSnapshot();
    assert.equal(card.conversationId, runtime.conversation.id);
    assert.equal(card.command, "echo hi");
    assert.equal(runtime.waitingApprovals(), 1);
    assert.equal(runtime.findApproval(card.requestId).adapter, runtime.adapter);

    runtime.denyApprovals("hidden");
    await waitFor(() => child.messages.some((message) => message.id === 41 && message.result), "answer");
    const answer = child.messages.find((message) => message.id === 41 && message.result);
    assert.notEqual(answer.result.outcome?.optionId, "allow-once");
    await waitFor(() => runtime.approvals.length === 0, "approval settled");
    const step = runtime.streamingAssistant().steps.find((entry) => entry.id === `permission-${card.requestId}`);
    assert.match(step.title, /Didn't run echo hi · Dinosaurio was put away/);
    assert.equal(step.status, "denied");
    child.reply(child.last("session/prompt").id, { stopReason: "end_turn" });
    await turn;
  } finally {
    await manager.disposeAll();
  }
});

test("a failed turn is a run error of this runtime, and the session stays open", async () => {
  const { agent, manager } = harness();
  const { runtime, child } = await liveRuntime(manager, agent);
  try {
    const turn = send(runtime, "Do something");
    await waitFor(() => child.count("session/prompt") === 1, "prompt");
    chunk(child, "sess-1", "partial");
    child.reply(child.last("session/prompt").id, { stopReason: "refusal" });
    await turn;
    assert.equal(runtime.phase, "error");
    assert.equal(runtime.error, "Cursor declined to continue this request.");
    assert.equal(runtime.statusError, false);
    assert.equal(runtime.messages.at(-1).status, "error");
    assert.equal(runtime.activeSession().active, true);
    assert.equal(runtime.lifecycle, "live");
  } finally {
    await manager.disposeAll();
  }
});

test("a provider disconnect ends only this runtime and saves it as interrupted", async () => {
  const root = workdir();
  const store = new ConversationStore({ directory: join(root, "conversations"), delayMs: 5 });
  await store.load();
  const { agent, manager } = harness();
  const { runtime, child } = await liveRuntime(manager, agent, { store });
  try {
    const turn = send(runtime, "Keep going").catch((error) => error);
    await waitFor(() => child.count("session/prompt") === 1, "prompt");
    chunk(child, "sess-1", "half a reply");
    await waitFor(() => runtime.streamingAssistant()?.content === "half a reply", "stream");
    child.exit(1);
    const failure = await turn;
    // Same fixed messages the controller always showed for an exit after partial text.
    assert.equal(failure?.message, DIAGNOSTIC.disconnected);
    assert.equal(runtime.lifecycle, "disconnected");
    assert.equal(runtime.activeSession(), null);
    assert.equal(runtime.phase, "disconnected");
    assert.equal(runtime.error, DIAGNOSTIC.turnFailed);
    assert.equal(runtime.conversation.status, "interrupted");
    await store.flush();
    const saved = await store.read(runtime.conversation.id);
    assert.equal(saved.status, "interrupted");
    assert.deepEqual(saved.messages.map((message) => [message.role, message.status]), [["user", "complete"], ["assistant", "error"]]);
  } finally {
    await manager.disposeAll();
    await store.close();
  }
});

test("reads are confirmed through the store; a retired runtime settles a read on the saved file", async () => {
  const root = workdir();
  const store = new ConversationStore({ directory: join(root, "conversations"), delayMs: 5 });
  await store.load();
  const { agent, manager } = harness();
  const { calls, hooks } = recordingHooks();
  const { runtime, child } = await liveRuntime(manager, agent, { store, hooks });
  try {
    const one = send(runtime, "One");
    await waitFor(() => child.count("session/prompt") === 1, "prompt");
    chunk(child, "sess-1", "First reply");
    child.reply(child.last("session/prompt").id, { stopReason: "end_turn" });
    await one;
    const firstReply = runtime.messages.at(-1).id;
    assert.deepEqual(calls.newRecords, [runtime.conversation.id]);
    await runtime.commitActiveRead([firstReply]);
    assert.equal(runtime.unread.size, 0);
    await store.flush();
    assert.deepEqual((await store.read(runtime.conversation.id)).unreadMessageIds ?? [], []);

    const two = send(runtime, "Two");
    await waitFor(() => child.count("session/prompt") === 2, "prompt 2");
    chunk(child, "sess-1", "Second reply");
    child.reply(child.last("session/prompt").id, { stopReason: "end_turn" });
    await two;
    const secondReply = runtime.messages.at(-1).id;
    runtime.endConversation();
    await store.flush();
    assert.deepEqual((await store.read(runtime.conversation.id)).unreadMessageIds, [secondReply], "ended copy says unread");
    runtime.retired = true;
    runtime.unread.clear();
    await runtime.commitActiveRead([secondReply]);
    await store.flush();
    const saved = await store.read(runtime.conversation.id);
    assert.equal(saved.status, "ended");
    assert.deepEqual(saved.unreadMessageIds ?? [], [], "the read reached the ended conversation's file");
  } finally {
    await manager.disposeAll();
    await store.close();
  }
});

test("persisting stops once DeskPet is closing", async () => {
  const root = workdir();
  const store = new ConversationStore({ directory: join(root, "conversations"), delayMs: 5 });
  await store.load();
  let closed = false;
  const { agent, manager } = harness();
  const { runtime, child } = await liveRuntime(manager, agent, { store, hooks: { isClosed: () => closed } });
  try {
    const turn = send(runtime, "Hello");
    await waitFor(() => child.count("session/prompt") === 1, "prompt");
    child.reply(child.last("session/prompt").id, { stopReason: "end_turn" });
    await turn;
    await store.flush();
    const before = (await store.read(runtime.conversation.id)).updatedAt;
    closed = true;
    runtime.touch();
    runtime.persist(true);
    await store.flush();
    assert.equal((await store.read(runtime.conversation.id)).updatedAt, before);
  } finally {
    await manager.disposeAll();
    await store.close();
  }
});

test("releasing a runtime twice, and disposing everything twice, are safe", async () => {
  const { agent, manager } = harness();
  const { runtime, child } = await liveRuntime(manager, agent);
  await Promise.all([manager.release(runtime), manager.release(runtime)]);
  await manager.release(runtime);
  assert.equal(child.exited, true);
  assert.equal(manager.processes.size, 0);
  assert.equal(runtime.lifecycle, "released");
  await manager.disposeAll();
  await manager.disposeAll();
  assert.equal(manager.processes.size, 0);
});
