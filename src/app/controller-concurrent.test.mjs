import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { APPROVAL_ARM_MS, DeskPetController, NOT_ON_SCREEN } from "./controller.mjs";
import { ConversationStore } from "./conversation-store.mjs";
import { INIT_RESULT, acceptLoad, createFakeAgent, waitFor } from "./fake-cursor-agent.mjs";
import { dispatchIpc } from "./ipc.mjs";

/**
 * Issue #30 Phase 4. Two real runtimes, fake ACP children, injected limit 2.
 * The shipped controller still defaults to one live session.
 */

const OPTIONS = [
  { optionId: "allow-once", kind: "allow_once" },
  { optionId: "reject-once", kind: "reject_once" },
];

function directory(name) {
  return mkdtempSync(join(tmpdir(), `deskpet-concurrent-${name}-`));
}

function controllerFor(agent, overrides = {}) {
  return new DeskPetController({
    timeoutMs: 1500,
    resolveLaunch: () => ({ command: "agent", args: ["acp"], note: "direct-binary" }),
    spawnImpl: (cwd) => agent.spawn(cwd),
    generalChatDirectory: join(directory("general"), "general-chat"),
    maxLiveSessions: 2,
    previewMs: 0,
    ...overrides,
  });
}

function withStore(agent, overrides = {}) {
  const root = directory("store");
  const store = new ConversationStore({ directory: join(root, "conversations"), delayMs: 0 });
  const controller = controllerFor(agent, { conversationStore: store, ...overrides });
  return { controller, store, root };
}

async function handshake(child) {
  await waitFor(() => child.count("initialize") > 0, "initialize");
  child.reply(child.last("initialize").id, INIT_RESULT);
  await waitFor(() => child.count("authenticate") > 0, "authenticate");
  child.reply(child.last("authenticate").id, {});
}

/** Start a project turn and leave `session/prompt` unanswered. */
async function beginTurn(controller, agent, folder, prompt, sessionId) {
  await controller.switchContext(folder);
  const before = agent.spawnCount;
  const pending = controller.sendPrompt(prompt);
  await waitFor(() => agent.spawnCount > before, "spawn");
  const child = agent.children[before];
  await handshake(child);
  await waitFor(() => child.count("session/new") > 0, "session/new");
  child.reply(child.last("session/new").id, { sessionId });
  await waitFor(() => child.count("session/prompt") > 0, "session/prompt");
  const id = controller.snapshot().conversation.id;
  // Shutdown may reject a turn that is still open. A handler here keeps that expected.
  pending.catch(() => {});
  return { pending, child, id, sessionId, folder };
}

function stream(child, sessionId, text) {
  child.notify("session/update", {
    sessionId,
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
  });
}

function tool(child, sessionId, toolCallId, title) {
  child.notify("session/update", {
    sessionId,
    update: { sessionUpdate: "tool_call", toolCallId, kind: "read", title, status: "pending" },
  });
}

function finish(child) {
  child.reply(child.last("session/prompt").id, { stopReason: "end_turn" });
}

function describeCommand(child, sessionId, toolCallId, command) {
  child.notify("session/update", {
    sessionId,
    update: {
      sessionUpdate: "tool_call",
      toolCallId,
      kind: "execute",
      title: `\`${command}\``,
      status: "pending",
      rawInput: { command },
    },
  });
}

const texts = (snapshot) => snapshot.messages.map((message) => message.content).join("\n");

test("production does not raise the live-session limit", () => {
  const main = readFileSync(fileURLToPath(new URL("../main/index.ts", import.meta.url)), "utf8");
  assert.equal(main.includes("maxLiveSessions"), false);
  const shipped = new DeskPetController({
    resolveLaunch: () => ({ command: "agent", args: ["acp"] }),
    spawnImpl: () => { throw new Error("no spawn"); },
    generalChatDirectory: directory("shipped"),
  });
  assert.equal(shipped.manager.maxLiveSessions, 1);
});

test("T1 two projects run at once and both records are kept", async () => {
  const agent = createFakeAgent();
  const { controller, store } = withStore(agent);
  try {
    const folderA = directory("proj-a");
    const folderB = directory("proj-b");
    const a = await beginTurn(controller, agent, folderA, "Task A", "sess-a");
    const b = await beginTurn(controller, agent, folderB, "Task B", "sess-b");
    assert.equal(agent.spawnCount, 2);
    assert.notEqual(a.child.cwd, b.child.cwd);
    assert.equal(a.child.count("session/prompt"), 1);
    assert.equal(b.child.count("session/prompt"), 1);
    assert.equal(controller.manager.used, 2);
    assert.equal(controller.snapshot().capacity.limit, 2);
    assert.equal(controller.snapshot().capacity.used, 2);
    finish(a.child);
    finish(b.child);
    await a.pending;
    await b.pending;
    await waitFor(() => store.list().length >= 2, "two records");
    const saved = store.list().map((item) => item.id).sort();
    assert.deepEqual(saved, [a.id, b.id].sort());
  } finally {
    await controller.shutdown();
  }
});

test("T2 background streaming never changes the focused conversation", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const published = [];
  controller.subscribe((snapshot) => published.push(texts(snapshot)));
  try {
    const a = await beginTurn(controller, agent, directory("iso-a"), "Task A", "sess-a");
    const b = await beginTurn(controller, agent, directory("iso-b"), "Task B", "sess-b");
    const before = controller.snapshot();
    const projection = {
      messages: before.messages.map((message) => message.content),
      phase: before.phase,
      activity: before.activity,
      tools: before.tools,
      error: before.error,
    };
    published.length = 0;
    stream(a.child, "sess-a", "secret from A");
    tool(a.child, "sess-a", "tool-a", "Read secret");
    await new Promise((resolveWait) => { setImmediate(resolveWait); });
    const after = controller.snapshot();
    assert.equal(after.focusedConversationId, b.id);
    assert.deepEqual({
      messages: after.messages.map((message) => message.content),
      phase: after.phase,
      activity: after.activity,
      tools: after.tools,
      error: after.error,
    }, projection);
    assert.equal(published.some((text) => text.includes("secret from A")), false);
    await controller.selectConversation(a.id);
    assert.match(texts(controller.snapshot()), /secret from A/);
    assert.equal(controller.snapshot().tools.some((item) => item.title === "Read secret"), true);
  } finally {
    await controller.shutdown();
  }
});

test("T3 cancel names one conversation and leaves the other running", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const a = await beginTurn(controller, agent, directory("cancel-a"), "Task A", "sess-a");
    const b = await beginTurn(controller, agent, directory("cancel-b"), "Task B", "sess-b");
    controller.setPanelOpen(true);
    await controller.selectConversation(a.id);
    await dispatchIpc(controller, "cancel", { conversationId: a.id });
    assert.equal(a.child.last("session/cancel").params.sessionId, "sess-a");
    assert.equal(b.child.count("session/cancel"), 0);
    a.child.reply(a.child.last("session/prompt").id, { stopReason: "cancelled" });
    finish(b.child);
    await a.pending;
    await b.pending;
    await controller.selectConversation(b.id);
    assert.equal(controller.snapshot().phase, "completed");
    await controller.selectConversation(a.id);
    assert.equal(controller.snapshot().conversation.live, true);
    assert.equal(controller.snapshot().sessions[0].active, true);
  } finally {
    await controller.shutdown();
  }
});

test("T4 queues stay inside their own runtime", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const a = await beginTurn(controller, agent, directory("queue-a"), "A main", "sess-a");
    const queuedA = await controller.sendPrompt("A queued");
    const b = await beginTurn(controller, agent, directory("queue-b"), "B main", "sess-b");
    const queuedB = await controller.sendPrompt("B queued");
    assert.equal(queuedB.queued, 1);
    await controller.selectConversation(a.id);
    controller.setPanelOpen(true);
    const queuedId = queuedA.messages.find((message) => message.content === "A queued").id;
    const removed = await dispatchIpc(controller, "remove-queued", { conversationId: a.id, id: queuedId });
    assert.equal(removed.messages.some((message) => message.content === "A queued"), false);
    await controller.selectConversation(b.id);
    assert.equal(controller.snapshot().messages.some((message) => message.content === "B queued"), true);
    finish(a.child);
    await a.pending;
    assert.equal(a.child.messages.filter((message) => message.method === "session/prompt").length, 1);
    finish(b.child);
    await waitFor(() => b.child.count("session/prompt") === 2, "B drains its own queue");
    assert.equal(b.child.last("session/prompt").params.prompt[0].text, "B queued");
    finish(b.child);
    await b.pending;
  } finally {
    await controller.shutdown();
  }
});

test("T5 a permission belongs to the runtime that asked", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const a = await beginTurn(controller, agent, directory("perm-a"), "Task A", "sess-a");
    const b = await beginTurn(controller, agent, directory("perm-b"), "Task B", "sess-b");
    describeCommand(a.child, "sess-a", "call-a", "npm test");
    a.child.request(50, "session/request_permission", {
      sessionId: "sess-a",
      toolCall: { toolCallId: "call-a", kind: "execute", title: "`npm test`", status: "pending" },
      options: OPTIONS,
    });
    await waitFor(() => controller.trackedRuntimes().some((runtime) => runtime.conversation.id === a.id && runtime.waitingApprovals() > 0), "approval");
    controller.setPanelOpen(true);
    await controller.selectConversation(b.id);
    const shown = controller.snapshot();
    assert.equal(shown.approvals.length, 0);
    assert.equal(shown.needsYou.count, 1);
    const holder = controller.trackedRuntimes().find((runtime) => runtime.conversation.id === a.id);
    const approval = holder.approvalsSnapshot()[0];
    const refused = await dispatchIpc(controller, "answer-permission", {
      conversationId: a.id, requestId: approval.requestId, decision: "deny", fingerprint: approval.fingerprint,
    }, { isFocused: () => true, focusedSince: () => 0 });
    assert.equal(refused.ok, false);
    const swapped = await dispatchIpc(controller, "answer-permission", {
      conversationId: b.id, requestId: approval.requestId, decision: "deny", fingerprint: approval.fingerprint,
    }, { isFocused: () => true, focusedSince: () => 0 });
    assert.equal(swapped.ok, false);
    controller.reportApprovalsPresented({ conversationId: a.id, requestIds: [approval.requestId] });
    assert.equal(controller.presentedAt.has(approval.requestId), false);
    assert.equal(b.child.messages.some((message) => message.id === 50), false);
    assert.equal(a.child.messages.some((message) => message.id === 50 && message.result), false);
  } finally {
    await controller.shutdown();
  }
});

test("T6 one process exiting leaves the other turn running", async () => {
  const agent = createFakeAgent();
  const { controller, store } = withStore(agent);
  try {
    const a = await beginTurn(controller, agent, directory("fail-a"), "Task A", "sess-a");
    const later = controller.sendPrompt("A later");
    later.catch(() => {});
    const b = await beginTurn(controller, agent, directory("fail-b"), "Task B", "sess-b");
    stream(b.child, "sess-b", "still going");
    a.child.exit(1);
    await waitFor(() => controller.manager.used === 1, "A's slot freed");
    const row = controller.snapshot().live.find((item) => item.conversationId === a.id);
    assert.equal(row.status, "disconnected");
    await controller.selectConversation(a.id);
    const failed = controller.snapshot();
    assert.equal(failed.phase, "disconnected");
    assert.equal(failed.messages.some((message) => message.content === "A later" && message.status === "unsent"), true);
    await waitFor(() => store.list().some((item) => item.id === a.id && item.status === "interrupted"), "A interrupted");
    finish(b.child);
    await b.pending;
    await controller.selectConversation(b.id);
    assert.match(texts(controller.snapshot()), /still going/);
    assert.equal(controller.snapshot().phase, "completed");
  } finally {
    await controller.shutdown();
  }
});

test("T8 a full limit refuses another start, and one free slot is taken once", async () => {
  const agent = createFakeAgent();
  const { controller, store } = withStore(agent);
  try {
    const a = await beginTurn(controller, agent, directory("cap-a"), "Task A", "sess-a");
    finish(a.child);
    await a.pending;
    const idA = a.id;
    controller.setPanelOpen(true);
    const sessionId = controller.snapshot().sessions[0].deskpetSessionId;
    await dispatchIpc(controller, "end-session", { conversationId: idA, sessionId, stopRunning: false });
    await waitFor(() => controller.manager.used === 0, "slot freed");

    const b = await beginTurn(controller, agent, directory("cap-b"), "Task B", "sess-b");
    const before = agent.spawnCount;
    const runtimeC = controller.createRuntime();
    const runtimeD = controller.createRuntime();
    controller.projectDirectory = directory("cap-c");
    const first = controller.startSession(runtimeC);
    first.catch(() => {});
    controller.projectDirectory = directory("cap-d");
    const second = controller.startSession(runtimeD);
    second.catch(() => {});
    await assert.rejects(second, (error) => {
      assert.equal(error.unsent, true);
      assert.match(error.message, /2 of 2/);
      return true;
    });
    await waitFor(() => agent.spawnCount === before + 1, "one spawn for the last slot");
    const child = agent.children[before];
    await handshake(child);
    await waitFor(() => child.count("session/new") > 0, "session/new");
    child.reply(child.last("session/new").id, { sessionId: "sess-c" });
    await first;

    await assert.rejects(controller.continueConversation(idA), /2 of 2/);
    assert.equal(agent.children.filter((child) => child.count("session/load") > 0).length, 0);
    assert.ok(controller.manager.processes.size <= controller.manager.maxLiveSessions + 1);
    const probe = [...controller.manager.processes].filter((adapter) => controller.manager.ownerOf(adapter) === "probe");
    assert.ok(controller.manager.processes.size - probe.length <= controller.manager.maxLiveSessions);
    finish(b.child);
    await b.pending;
    assert.equal(store.list().some((item) => item.id === idA), true);
  } finally {
    await controller.shutdown();
  }
});

test("T9 switching focus does not cancel, dispose or rewrite a running turn", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const a = await beginTurn(controller, agent, directory("switch-a"), "Task A", "sess-a");
    stream(a.child, "sess-a", "from A");
    const b = await beginTurn(controller, agent, directory("switch-b"), "Task B", "sess-b");
    stream(b.child, "sess-b", "from B");
    const cancels = [];
    for (const runtime of controller.manager.runtimes.values()) {
      const original = runtime.cancel.bind(runtime);
      runtime.cancel = (...args) => {
        cancels.push(runtime.conversation.id);
        return original(...args);
      };
    }
    const folders = [a.folder, b.folder, directory("switch-c")];
    for (let i = 0; i < 50; i += 1) {
      const roll = i % 4;
      if (roll === 0) await controller.selectConversation(a.id);
      else if (roll === 1) await controller.selectConversation(b.id);
      else if (roll === 2) await controller.newConversation();
      else await controller.switchContext(folders[i % folders.length]);
      const focused = controller.snapshot().focusedConversationId;
      assert.equal([a.id, b.id, controller.draft.conversation.id].includes(focused), true);
    }
    assert.deepEqual(cancels, []);
    assert.equal(a.child.count("session/cancel"), 0);
    assert.equal(b.child.count("session/cancel"), 0);
    await controller.selectConversation(a.id);
    assert.match(texts(controller.snapshot()), /from A/);
    await controller.selectConversation(b.id);
    assert.match(texts(controller.snapshot()), /from B/);
    assert.equal(texts(controller.snapshot()).includes("from A"), false);
  } finally {
    await controller.shutdown();
  }
});

test("T10 restart shows nothing live, then each Continue restores its own session", async () => {
  const agent = createFakeAgent();
  const root = directory("restore");
  const storeDir = join(root, "conversations");
  const first = new ConversationStore({ directory: storeDir, delayMs: 0 });
  const controller = controllerFor(agent, { conversationStore: first });
  let idA;
  let idB;
  let cwdA;
  try {
    const a = await beginTurn(controller, agent, directory("restore-a"), "Task A", "sess-a");
    const b = await beginTurn(controller, agent, directory("restore-b"), "Task B", "sess-b");
    idA = a.id;
    idB = b.id;
    cwdA = a.child.cwd;
  } finally {
    await controller.shutdown();
  }
  const saved = new ConversationStore({ directory: storeDir });
  await saved.load();
  const rows = saved.list();
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.status === "interrupted"));
  const nextAgent = createFakeAgent();
  const next = controllerFor(nextAgent, { conversationStore: saved });
  try {
    assert.deepEqual(next.snapshot().live, []);
    assert.equal(nextAgent.spawnCount, 0);
    const restoring = next.continueConversation(idA);
    await waitFor(() => nextAgent.spawnCount === 1, "restore spawn");
    const child = nextAgent.children[0];
    await handshake(child);
    await waitFor(() => child.count("session/load") === 1, "session/load");
    const load = child.last("session/load");
    assert.equal(load.params.sessionId, "sess-a");
    assert.equal(load.params.cwd, cwdA);
    assert.equal(child.count("session/new"), 0);
    child.reply(load.id, {});
    const restored = await restoring;
    assert.equal(restored.conversation.id, idA);
    assert.equal(restored.live.some((row) => row.conversationId === idB), false);
    const other = next.continueConversation(idB);
    await waitFor(() => nextAgent.spawnCount === 2, "second restore");
    const childB = nextAgent.children[1];
    await handshake(childB);
    await waitFor(() => childB.count("session/load") === 1, "load B");
    assert.equal(childB.last("session/load").params.sessionId, "sess-b");
    childB.reply(childB.last("session/load").id, {});
    const both = await other;
    assert.equal(both.live.length, 2);
    assert.equal(both.capacity.used, 2);
  } finally {
    await next.shutdown();
  }
});

test("T11 a child that ignores stdin EOF is killed, and shutdown leaves no process", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent, {
    spawnImpl: (cwd) => {
      const child = agent.spawn(cwd);
      child.stdin.removeAllListeners("finish");
      return child;
    },
  });
  try {
    const a = await beginTurn(controller, agent, directory("clean-a"), "Task A", "sess-a");
    a.child.exit(1);
    await waitFor(() => a.child.exited, "exit during turn");
    const folder = directory("clean-b");
    await controller.switchContext(folder);
    const pending = controller.sendPrompt("during setup");
    pending.catch(() => {});
    await waitFor(() => agent.spawnCount === 2, "setup spawn");
    await assert.rejects(pending);
  } finally {
    const pending = controller.shutdown();
    await waitFor(() => agent.children.every((child) => child.killed || child.exited), "forced stop");
    await pending;
  }
  assert.ok(agent.children.every((child) => child.exited));
});

test("T13 a background reply stays unread until its own conversation is seen", async () => {
  const agent = createFakeAgent();
  const { controller, store } = withStore(agent);
  try {
    const a = await beginTurn(controller, agent, directory("unread-a"), "Task A", "sess-a");
    const b = await beginTurn(controller, agent, directory("unread-b"), "Task B", "sess-b");
    controller.setPanelOpen(true);
    stream(a.child, "sess-a", "done in A");
    finish(a.child);
    await a.pending;
    await controller.selectConversation(b.id);
    const unread = controller.snapshot().unread;
    assert.ok(unread.total >= 1);
    assert.equal(unread.conversations.some((row) => row.id === a.id && row.current === false), true);
    await waitFor(() => store.list().some((row) => row.id === a.id && row.unreadCount > 0), "persisted unread");
    await controller.selectConversation(a.id);
    const reply = controller.snapshot().messages.find((message) => message.role === "assistant");
    await dispatchIpc(controller, "mark-seen", { conversationId: a.id, messageIds: [reply.id] }, { isFocused: () => true });
    await waitFor(() => !controller.snapshot().unread.conversations.some((row) => row.id === a.id), "seen");
    finish(b.child);
    await b.pending;
  } finally {
    await controller.shutdown();
  }
});

test("marking a background conversation read clears that runtime", async () => {
  const agent = createFakeAgent();
  const { controller } = withStore(agent);
  try {
    const a = await beginTurn(controller, agent, directory("read-a"), "Task A", "sess-a");
    stream(a.child, "sess-a", "done in A");
    finish(a.child);
    await a.pending;
    const b = await beginTurn(controller, agent, directory("read-b"), "Task B", "sess-b");
    await controller.markConversationRead(a.id);
    const runtime = controller.manager.runtimes.get(a.id);
    assert.equal(runtime.unread.size, 0);
    assert.equal(controller.snapshot().unread.conversations.some((row) => row.id === a.id), false);
    finish(b.child);
    await b.pending;
  } finally {
    await controller.shutdown();
  }
});

test("T14 Allow once follows the arming rule and Deny does not", async () => {
  const clock = { t: 1_000_000 };
  const agent = createFakeAgent();
  const controller = controllerFor(agent, { now: () => clock.t });
  const focus = { focused: true, since: clock.t - 60_000 };
  const deps = { isFocused: () => focus.focused, focusedSince: () => focus.since };
  try {
    const a = await beginTurn(controller, agent, directory("arm-a"), "Task A", "sess-a");
    const b = await beginTurn(controller, agent, directory("arm-b"), "Task B", "sess-b");
    controller.setPanelOpen(true);
    await controller.selectConversation(b.id);
    describeCommand(a.child, "sess-a", "call-a", "npm test");
    a.child.request(70, "session/request_permission", {
      sessionId: "sess-a",
      toolCall: { toolCallId: "call-a", kind: "execute", title: "`npm test`", status: "pending" },
      options: OPTIONS,
    });
    await waitFor(() => controller.trackedRuntimes().some((runtime) => runtime.waitingApprovals() > 0), "waiting");
    const approval = controller.trackedRuntimes().find((runtime) => runtime.conversation.id === a.id).approvalsSnapshot()[0];
    const allow = (overrides = {}) => dispatchIpc(controller, "answer-permission", {
      conversationId: a.id,
      requestId: approval.requestId,
      decision: "allow",
      fingerprint: approval.fingerprint,
      ...overrides,
    }, deps);

    // A1: the card is not on screen.
    assert.equal((await allow()).ok, false);
    // A8: a report for A while B is shown does not arm A.
    controller.reportApprovalsPresented({ conversationId: a.id, requestIds: [approval.requestId] });
    await controller.selectConversation(a.id);
    clock.t += 50;
    await controller.selectConversation(b.id);
    clock.t += 50;
    await controller.selectConversation(a.id);
    assert.equal((await allow()).ok, false);
    // A2: report after the switch, then wait out the later epoch.
    controller.reportApprovalsPresented({ conversationId: a.id, requestIds: [approval.requestId] });
    clock.t += APPROVAL_ARM_MS - 1;
    assert.equal((await allow()).ok, false);
    clock.t += 1;
    // A3 / A10: an empty report clears the card.
    controller.reportApprovalsPresented({ conversationId: a.id, requestIds: [] });
    assert.equal((await allow()).ok, false);
    // A4: showing it again starts the second over.
    controller.reportApprovalsPresented({ conversationId: a.id, requestIds: [approval.requestId] });
    clock.t += APPROVAL_ARM_MS - 1;
    assert.equal((await allow()).ok, false);
    // A5: hiding the panel clears the epoch.
    controller.setPanelOpen(false);
    controller.setPanelOpen(true);
    controller.reportApprovalsPresented({ conversationId: a.id, requestIds: [approval.requestId] });
    clock.t += APPROVAL_ARM_MS - 1;
    assert.equal((await allow()).ok, false);
    // A6: refocus restarts the second. The report is kept.
    focus.since = clock.t;
    assert.equal((await allow()).ok, false);
    clock.t += APPROVAL_ARM_MS;
    // A11: a saved view covers the card.
    controller.viewing = {
      id: randomUUID(),
      title: "Old",
      context: { kind: "general", label: "General chat" },
      createdAt: 1,
      updatedAt: 1,
      status: "ended",
      messages: [],
    };
    controller.notePanelShown();
    assert.equal((await allow()).ok, false);
    controller.viewing = null;
    controller.notePanelShown();
    controller.reportApprovalsPresented({ conversationId: a.id, requestIds: [approval.requestId] });
    clock.t += APPROVAL_ARM_MS;
    // A12: Deny does not wait, on a second request, before Allow consumes the first.
    describeCommand(a.child, "sess-a", "call-b", "npm lint");
    a.child.request(71, "session/request_permission", {
      sessionId: "sess-a",
      toolCall: { toolCallId: "call-b", kind: "execute", title: "`npm lint`", status: "pending" },
      options: OPTIONS,
    });
    await waitFor(() => controller.snapshot().approvals.length === 2, "second request");
    const second = controller.snapshot().approvals.find((item) => item.requestId !== approval.requestId);
    const denied = await dispatchIpc(controller, "answer-permission", {
      conversationId: a.id, requestId: second.requestId, decision: "deny", fingerprint: second.fingerprint,
    }, { isFocused: () => false, focusedSince: () => Number.NaN });
    assert.equal(denied.ok, true);
    // A7 / A9: the first request's epoch is unchanged by the other answer, and Allow now succeeds.
    const allowed = await allow();
    assert.equal(allowed.ok, true);
    assert.equal(b.child.messages.some((message) => message.result), false);
    finish(a.child);
    finish(b.child);
    await a.pending;
    await b.pending;
  } finally {
    await controller.shutdown();
  }
});

test("T16 End session is bound to the shown runtime instance", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const a = await beginTurn(controller, agent, directory("end-a"), "Task A", "sess-a");
    const b = await beginTurn(controller, agent, directory("end-b"), "Task B", "sess-b");
    controller.setPanelOpen(true);
    await controller.selectConversation(a.id);
    const instanceA = controller.snapshot().sessions[0].deskpetSessionId;
    await controller.selectConversation(b.id);
    await assert.rejects(
      dispatchIpc(controller, "end-session", { conversationId: a.id, sessionId: instanceA, stopRunning: true }),
      (error) => error.message === NOT_ON_SCREEN,
    );
    assert.equal(a.child.count("session/cancel"), 0);
    assert.equal(controller.manager.runtimes.has(a.id), true);
    await controller.selectConversation(a.id);
    await assert.rejects(
      dispatchIpc(controller, "end-session", { conversationId: a.id, sessionId: instanceA, stopRunning: false }),
      (error) => error.message === NOT_ON_SCREEN,
    );
    assert.equal(a.child.count("session/cancel"), 0);
    await dispatchIpc(controller, "cancel", { conversationId: a.id });
    a.child.reply(a.child.last("session/prompt").id, { stopReason: "cancelled" });
    await a.pending;
    assert.equal(controller.snapshot().conversation.live, true, "cancel leaves the session open");
    const stale = randomUUID();
    await assert.rejects(
      dispatchIpc(controller, "end-session", { conversationId: a.id, sessionId: stale, stopRunning: false }),
      (error) => error.message === NOT_ON_SCREEN,
    );
    await controller.selectConversation(b.id);
    await controller.selectConversation(a.id);
    await dispatchIpc(controller, "end-session", { conversationId: a.id, sessionId: instanceA, stopRunning: false });
    await waitFor(() => !controller.manager.runtimes.has(a.id), "A released");
    assert.equal(controller.manager.runtimes.has(b.id), true);
    assert.equal(b.child.count("session/cancel"), 0);
    finish(b.child);
    await b.pending;
    await controller.selectConversation(b.id);
    assert.equal(controller.snapshot().phase, "completed");
    assert.equal(b.child.exited, false);
  } finally {
    await controller.shutdown();
  }
});

test("switch-project-context can pick another project while one conversation is working", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const folderA = directory("ipc-a");
  const folderB = directory("ipc-b");
  try {
    const a = await beginTurn(controller, agent, folderA, "Task A", "sess-a");
    stream(a.child, "sess-a", "partial A");
    const cancelsBefore = a.child.count("session/cancel");
    let picks = 0;
    const cancelled = await dispatchIpc(controller, "switch-project-context", undefined, {
      chooseDirectory: async () => {
        picks += 1;
        return null;
      },
    });
    assert.equal(picks, 1, "the picker opens even though A is working");
    assert.equal(cancelled.conversation.id, a.id);
    assert.equal(cancelled.projectDirectory, resolve(folderA));
    assert.equal(a.child.count("session/cancel"), cancelsBefore);
    assert.equal(agent.spawnCount, 1, "cancelling the picker starts nothing");

    const switched = await dispatchIpc(controller, "switch-project-context", undefined, {
      chooseDirectory: async () => folderB,
    });
    assert.notEqual(switched.conversation.id, a.id);
    assert.equal(switched.sessions.length, 0);
    assert.equal(switched.context.kind, "project");
    assert.equal(switched.projectDirectory, resolve(folderB));
    assert.equal(a.child.count("session/cancel"), cancelsBefore);
    assert.equal(a.child.cwd, resolve(folderA));
    assert.equal(controller.manager.runtimes.has(a.id), true);
    assert.equal(controller.manager.runtimes.get(a.id).conversation.context.cwd, resolve(folderA));

    const before = agent.spawnCount;
    const pendingB = controller.sendPrompt("Task B");
    pendingB.catch(() => {});
    await waitFor(() => agent.spawnCount > before, "spawn B");
    const childB = agent.children[before];
    await handshake(childB);
    await waitFor(() => childB.count("session/new") > 0, "session/new B");
    assert.equal(childB.cwd, resolve(folderB));
    childB.reply(childB.last("session/new").id, { sessionId: "sess-b" });
    await waitFor(() => childB.count("session/prompt") > 0, "prompt B");
    const idB = controller.snapshot().conversation.id;

    await controller.selectConversation(a.id);
    const back = controller.snapshot();
    assert.equal(back.conversation.id, a.id);
    assert.equal(back.projectDirectory, resolve(folderA));
    assert.equal(back.context.label, basename(folderA));
    assert.match(texts(back), /partial A/);
    assert.equal(back.phase, "working");
    assert.equal(a.child.count("session/cancel"), cancelsBefore);
    assert.equal(a.child.count("session/prompt"), 1);
    finish(a.child);
    await a.pending;
    assert.match(texts(controller.snapshot()), /partial A/);
    assert.equal(controller.manager.runtimes.has(idB), true);
    assert.equal(childB.count("session/cancel"), 0);
    finish(childB);
    await pendingB;
  } finally {
    await controller.shutdown();
  }
});

test("the panel context follows the focused conversation, and New conversation inherits it", async () => {
  const agent = createFakeAgent();
  const { controller, store } = withStore(agent);
  const folderA = directory("ctx-a");
  const folderB = directory("ctx-b");
  try {
    const a = await beginTurn(controller, agent, folderA, "Task A", "sess-a");
    stream(a.child, "sess-a", "from A");
    const b = await beginTurn(controller, agent, folderB, "Task B", "sess-b");
    stream(b.child, "sess-b", "from B");
    const runtimeA = controller.manager.runtimes.get(a.id);
    const runtimeB = controller.manager.runtimes.get(b.id);
    const cwdA = runtimeA.conversation.context.cwd;
    const cwdB = runtimeB.conversation.context.cwd;

    await controller.selectConversation(a.id);
    let shown = controller.snapshot();
    assert.equal(shown.conversation.id, a.id);
    assert.equal(shown.projectDirectory, resolve(folderA));
    assert.equal(shown.context.kind, "project");
    assert.equal(shown.context.label, basename(folderA));
    assert.equal(controller.projectDirectory, resolve(folderB), "focus does not rewrite the draft folder");

    await controller.selectConversation(b.id);
    shown = controller.snapshot();
    assert.equal(shown.projectDirectory, resolve(folderB));
    assert.equal(shown.context.label, basename(folderB));
    assert.match(texts(shown), /from B/);
    assert.doesNotMatch(texts(shown), /from A/);

    await controller.selectConversation(a.id);
    shown = controller.snapshot();
    assert.equal(shown.projectDirectory, resolve(folderA));
    assert.equal(shown.context.label, basename(folderA));
    assert.match(texts(shown), /from A/);
    assert.doesNotMatch(texts(shown), /from B/);
    assert.equal(runtimeA.conversation.context.cwd, cwdA);
    assert.equal(runtimeB.conversation.context.cwd, cwdB);
    assert.equal(a.child.cwd, resolve(folderA));
    assert.equal(b.child.cwd, resolve(folderB));

    const drafted = await controller.newConversation();
    assert.equal(drafted.sessions.length, 0);
    assert.equal(drafted.projectDirectory, resolve(folderA));
    assert.equal(drafted.context.label, basename(folderA));
    assert.equal(controller.projectDirectory, resolve(folderA));
    assert.notEqual(drafted.conversation.id, a.id);
    assert.equal(runtimeA.conversation.context.cwd, cwdA);
    assert.equal(runtimeB.conversation.context.cwd, cwdB);
    assert.equal(a.child.count("session/cancel"), 0);
    assert.equal(b.child.count("session/cancel"), 0);

    finish(b.child);
    await b.pending;
    controller.setPanelOpen(true);
    await controller.selectConversation(b.id);
    const instanceB = controller.snapshot().sessions[0].deskpetSessionId;
    await dispatchIpc(controller, "end-session", { conversationId: b.id, sessionId: instanceB, stopRunning: false });
    await waitFor(() => !controller.manager.runtimes.has(b.id), "B released");
    assert.equal(runtimeB.conversation.context.cwd, cwdB);

    const general = await dispatchIpc(controller, "switch-general-context", undefined);
    assert.equal(general.context.kind, "general");
    assert.equal(general.projectDirectory, null);
    assert.equal(general.sessions.length, 0);
    const before = agent.spawnCount;
    const pendingG = controller.sendPrompt("Ask in general");
    pendingG.catch(() => {});
    await waitFor(() => agent.spawnCount > before, "spawn general");
    const childG = agent.children[before];
    await handshake(childG);
    await waitFor(() => childG.count("session/new") > 0, "session/new general");
    const generalCwd = realpathSync(controller.generalChatDirectory);
    assert.equal(childG.cwd, generalCwd);
    assert.notEqual(childG.cwd, resolve(folderA));
    childG.reply(childG.last("session/new").id, { sessionId: "sess-g" });
    await waitFor(() => childG.count("session/prompt") > 0, "prompt general");
    const idG = controller.snapshot().conversation.id;
    assert.equal(controller.snapshot().context.kind, "general");

    await controller.selectConversation(a.id);
    assert.equal(controller.snapshot().context.kind, "project");
    assert.equal(controller.snapshot().projectDirectory, resolve(folderA));
    await controller.selectConversation(idG);
    assert.equal(controller.snapshot().context.kind, "general");
    assert.equal(controller.snapshot().projectDirectory, null);
    assert.equal(controller.manager.runtimes.get(idG).conversation.context.cwd, generalCwd);
    assert.equal(runtimeA.conversation.context.cwd, cwdA);

    finish(a.child);
    finish(childG);
    await a.pending;
    await pendingG;

    await controller.selectConversation(a.id);
    const instanceA = controller.snapshot().sessions[0].deskpetSessionId;
    await dispatchIpc(controller, "end-session", { conversationId: a.id, sessionId: instanceA, stopRunning: false });
    await waitFor(() => !controller.manager.runtimes.has(a.id), "A released");
    await controller.switchContext(folderB);
    assert.equal(controller.projectDirectory, resolve(folderB));
    const continuing = controller.continueConversation(a.id);
    await acceptLoad(agent, { sessionId: "sess-a", handshakes: 4 });
    const restored = await continuing;
    const loadChild = agent.children.at(-1);
    const load = loadChild.last("session/load");
    assert.equal(load.params.cwd, cwdA);
    assert.equal(loadChild.cwd, cwdA);
    assert.notEqual(resolve(load.params.cwd), resolve(folderB));
    assert.equal(restored.conversation.id, a.id);
    assert.equal(restored.projectDirectory, resolve(cwdA));
    assert.equal(controller.projectDirectory, resolve(folderB), "Continue does not rewrite the draft folder");
    assert.equal(store.has(a.id), true);
  } finally {
    await controller.shutdown();
  }
});
