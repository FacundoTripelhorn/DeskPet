import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DeskPetController } from "./controller.mjs";
import { chunk, countMethod, createFakeAgent, INIT_RESULT, lastMessage, prompts, waitFor } from "./fake-cursor-agent.mjs";
import { dispatchIpc, knownIpcActions } from "./ipc.mjs";
import { bubbleAlerts } from "../renderer/quick-bubble.mjs";
import { sendOutcome } from "../renderer/connection.mjs";

function controllerFor(agent, overrides = {}) {
  return new DeskPetController({
    timeoutMs: 1500,
    resolveLaunch: () => ({ command: "agent", args: ["acp"], note: "direct-binary" }),
    spawnImpl: () => agent.spawn(),
    generalChatDirectory: join(mkdtempSync(join(tmpdir(), "deskpet-quick-userdata-")), "general-chat"),
    ...overrides,
  });
}

async function handshake(agent) {
  await waitFor(() => countMethod(agent, "initialize") > 0);
  agent.reply(lastMessage(agent, "initialize").id, INIT_RESULT);
  await waitFor(() => countMethod(agent, "authenticate") > 0);
  agent.reply(lastMessage(agent, "authenticate").id, {});
}

async function openSession(controller, agent) {
  controller.setProjectDirectory(mkdtempSync(join(tmpdir(), "deskpet-quick-project-")));
  const pending = controller.createSession();
  await handshake(agent);
  await waitFor(() => countMethod(agent, "session/new") > 0);
  agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
  return pending;
}

const assistantText = (snapshot) => snapshot.messages.filter((m) => m.role === "assistant").map((m) => m.content).join("");
const endTurn = (agent) => agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
const quickSend = (controller, text) => dispatchIpc(controller, "quick-send-prompt", {
  conversationId: controller.snapshot().conversation.id,
  text,
});
const quickCancel = (controller) => dispatchIpc(controller, "quick-cancel", {
  conversationId: controller.snapshot().conversation.id,
});

test("the bubble has exactly its three IPC actions plus the unread report (Issue #26)", () => {
  const known = knownIpcActions();
  for (const action of ["set-quick-bubble", "quick-send-prompt", "quick-cancel", "quick-mark-seen"]) assert.equal(known.includes(action), true, action);
  // quick-mark-seen can only clear unread replies the open bubble shows on a focused pet window.
  assert.deepEqual(known.filter((action) => action.includes("quick")).sort(), ["quick-cancel", "quick-mark-seen", "quick-send-prompt", "set-quick-bubble"]);
});

test("opening the bubble starts nothing: no process, no session, no message", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const open = await dispatchIpc(controller, "set-quick-bubble", { open: true });
    assert.equal(open.quickBubbleOpen, true);
    assert.equal(open.sessions.length, 0);
    assert.equal(open.messages.length, 0);
    assert.equal(open.setup, null);
    assert.equal(agent.spawnCount, 0);
    const closed = await dispatchIpc(controller, "set-quick-bubble", { open: false });
    assert.equal(closed.quickBubbleOpen, false);
    assert.equal(agent.spawnCount, 0);
  } finally {
    await controller.shutdown();
  }
});

test("set-quick-bubble accepts only { open: boolean }", async () => {
  const controller = controllerFor(createFakeAgent());
  try {
    await assert.rejects(() => dispatchIpc(controller, "set-quick-bubble", undefined), /object/);
    await assert.rejects(() => dispatchIpc(controller, "set-quick-bubble", { open: "yes" }), /boolean/);
    await assert.rejects(() => dispatchIpc(controller, "set-quick-bubble", { open: true, cwd: "/" }), /only accepts open/);
    assert.equal(controller.snapshot().quickBubbleOpen, false);
  } finally {
    await controller.shutdown();
  }
});

test("the bubble and the panel are never open together", async () => {
  const controller = controllerFor(createFakeAgent());
  try {
    controller.setQuickBubbleOpen(true);
    assert.equal(controller.snapshot().quickBubbleOpen, true);
    controller.setPanelOpen(true);
    assert.equal(controller.snapshot().quickBubbleOpen, false);
    assert.equal(controller.snapshot().panelOpen, true);
    // It cannot open over the panel.
    assert.equal(controller.setQuickBubbleOpen(true).quickBubbleOpen, false);
    controller.setPanelOpen(false);
    assert.equal(controller.setQuickBubbleOpen(true).quickBubbleOpen, true);
    // Putting Dinosaurio away closes it and it cannot reopen.
    assert.equal(controller.setPetHidden(true).quickBubbleOpen, false);
    assert.equal(controller.setQuickBubbleOpen(true).quickBubbleOpen, false);
  } finally {
    await controller.shutdown();
  }
});

test("send and stop only work through an open bubble, and nothing reaches Cursor otherwise", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    await assert.rejects(
      () => quickSend(controller, "hello"),
      (error) => error.unsent === true && /Quick Bubble is closed/.test(error.message),
    );
    await assert.rejects(() => dispatchIpc(controller, "quick-cancel", undefined), /Quick Bubble is closed/);
    assert.equal(agent.spawnCount, 0);
    assert.equal(controller.snapshot().messages.length, 0);
    // Validation is the panel's: bad input is unsent, and extra fields are refused.
    controller.setQuickBubbleOpen(true);
    await assert.rejects(() => quickSend(controller, "  "), (error) => error.unsent === true && /empty/.test(error.message));
    await assert.rejects(() => quickSend(controller, 12), (error) => error.unsent === true);
    await assert.rejects(() => dispatchIpc(controller, "quick-send-prompt", { text: "hi", cwd: "/" }), /only accepts/);
    await assert.rejects(() => dispatchIpc(controller, "quick-cancel", { force: true }), /only accepts conversationId/);
    assert.equal(agent.spawnCount, 0);
  } finally {
    await controller.shutdown();
  }
});

test("a first message from the bubble starts the one session and streams into the shared conversation", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    controller.setQuickBubbleOpen(true);
    const running = quickSend(controller, "What is in this folder?");
    await handshake(agent);
    await waitFor(() => countMethod(agent, "session/new") > 0);
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    chunk(agent, "sess-1", "Notes and ");
    await waitFor(() => assistantText(controller.snapshot()) === "Notes and ");
    const streaming = controller.snapshot();
    assert.equal(streaming.phase, "working");
    assert.deepEqual(streaming.messages.map((m) => [m.role, m.status]), [["user", "complete"], ["assistant", "streaming"]]);
    chunk(agent, "sess-1", "a README.");
    await waitFor(() => assistantText(controller.snapshot()) === "Notes and a README.");
    endTurn(agent);
    const done = await running;
    assert.equal(done.phase, "completed");
    assert.equal(done.sessions.length, 1);
    assert.equal(agent.spawnCount, 1);
    assert.deepEqual(prompts(agent), ["What is in this folder?"]);
    assert.equal(done.messages.filter((m) => m.role === "user").length, 1);
    // The panel sends into the same conversation, same session, and sees the bubble's messages.
    const conversationId = done.conversation.id;
    const next = controller.sendPrompt("And the tests?");
    await waitFor(() => countMethod(agent, "session/prompt") === 2);
    endTurn(agent);
    const both = await next;
    assert.equal(both.conversation.id, conversationId);
    assert.equal(both.sessions.length, 1);
    assert.equal(agent.spawnCount, 1);
    assert.deepEqual(both.messages.filter((m) => m.role === "user").map((m) => m.content), ["What is in this folder?", "And the tests?"]);
  } finally {
    await controller.shutdown();
  }
});

test("dismissing the bubble never cancels running work", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    await openSession(controller, agent);
    controller.setQuickBubbleOpen(true);
    const running = quickSend(controller, "Long task");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    chunk(agent, "sess-1", "Working on ");
    await waitFor(() => assistantText(controller.snapshot()) === "Working on ");

    // Esc, an outside click and a window blur all end up here.
    const hidden = await dispatchIpc(controller, "set-quick-bubble", { open: false });
    assert.equal(hidden.quickBubbleOpen, false);
    assert.equal(hidden.phase, "working");
    assert.equal(countMethod(agent, "session/cancel"), 0);
    assert.equal(agent.child.killed, false);

    // The turn carries on and finishes normally with everything it streamed.
    chunk(agent, "sess-1", "it.");
    await waitFor(() => assistantText(controller.snapshot()) === "Working on it.");
    endTurn(agent);
    const done = await running;
    assert.equal(done.phase, "completed");
    assert.equal(countMethod(agent, "session/cancel"), 0);
    // Closed, so the finished reply now previews beside Dinosaurio as usual.
    assert.equal(done.speechPreview?.text, "Working on it.");
  } finally {
    await controller.shutdown();
  }
});

test("Stop is its own action and sends the real cancel", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    await openSession(controller, agent);
    controller.setQuickBubbleOpen(true);
    const running = quickSend(controller, "Long task");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    await quickCancel(controller);
    assert.equal(lastMessage(agent, "session/cancel").params.sessionId, "sess-1");
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "cancelled" });
    const stopped = await running;
    assert.equal(stopped.phase, "cancelled");
    assert.equal(stopped.sessions.length, 1);
  } finally {
    await controller.shutdown();
  }
});

test("follow-ups queue in order and are sent once each", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    await openSession(controller, agent);
    controller.setQuickBubbleOpen(true);
    const first = quickSend(controller, "one");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    const second = quickSend(controller, "two");
    const third = quickSend(controller, "three");
    await waitFor(() => controller.snapshot().queued === 2);
    assert.deepEqual(controller.snapshot().messages.filter((m) => m.role === "user").map((m) => [m.content, m.status]), [
      ["one", "complete"],
      ["two", "queued"],
      ["three", "queued"],
    ]);
    assert.equal(countMethod(agent, "session/prompt"), 1);
    endTurn(agent);
    await waitFor(() => countMethod(agent, "session/prompt") === 2);
    endTurn(agent);
    await waitFor(() => countMethod(agent, "session/prompt") === 3);
    endTurn(agent);
    await Promise.all([first, second, third]);
    assert.deepEqual(prompts(agent), ["one", "two", "three"]);
    const users = controller.snapshot().messages.filter((m) => m.role === "user");
    assert.equal(users.length, 3);
    assert.equal(new Set(users.map((m) => m.id)).size, 3);
    assert.equal(controller.snapshot().queued, 0);
    assert.equal(controller.snapshot().sessions.length, 1);
  } finally {
    await controller.shutdown();
  }
});

test("a send that never reached Cursor is flagged unsent so the draft can come back", async () => {
  const controller = new DeskPetController({
    resolveLaunch: () => {
      throw new Error("Cursor CLI `agent` was not found on PATH.");
    },
    spawnImpl: () => {
      throw new Error("spawn must not run");
    },
    generalChatDirectory: join(mkdtempSync(join(tmpdir(), "deskpet-quick-unsent-")), "general-chat"),
  });
  try {
    controller.setQuickBubbleOpen(true);
    await assert.rejects(
      () => quickSend(controller, "hello"),
      (error) => error.unsent === true && /not found on PATH/.test(error.message),
    );
    const after = controller.snapshot();
    assert.equal(after.messages.length, 0);
    assert.equal(after.sessions.length, 0);
    assert.equal(after.quickBubbleOpen, true);
  } finally {
    await controller.shutdown();
  }
});

test("the reply preview waits while the bubble is open, because the bubble already shows the reply", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent, { previewMs: 250 });
  try {
    await openSession(controller, agent);
    controller.setQuickBubbleOpen(true);
    const running = quickSend(controller, "Hello?");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    chunk(agent, "sess-1", "Hi there.");
    endTurn(agent);
    const done = await running;
    assert.equal(done.speechPreview, null);
    assert.equal(done.quickBubbleOpen, true);
    assert.equal(assistantText(done), "Hi there.");
  } finally {
    await controller.shutdown();
  }
});

test("opening the bubble clears a preview that is already showing", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent, { previewMs: 5000 });
  try {
    await openSession(controller, agent);
    const running = controller.sendPrompt("Hello?");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    chunk(agent, "sess-1", "Hi there.");
    endTurn(agent);
    const done = await running;
    assert.equal(done.speechPreview?.text, "Hi there.");
    assert.equal(controller.setQuickBubbleOpen(true).speechPreview, null);
  } finally {
    await controller.shutdown();
  }
});

test("shutdown closes the bubble and ends the conversation as usual", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  controller.setQuickBubbleOpen(true);
  await controller.shutdown();
  assert.equal(controller.snapshot().quickBubbleOpen, false);
  assert.equal(controller.setQuickBubbleOpen(true).quickBubbleOpen, false);
});

test("a real first-send failure shows one actionable notice in the bubble, not a second alert", async () => {
  const controller = new DeskPetController({
    resolveLaunch: () => {
      throw new Error("Cursor CLI `agent` was not found on PATH.");
    },
    spawnImpl: () => {
      throw new Error("spawn must not run");
    },
    generalChatDirectory: join(mkdtempSync(join(tmpdir(), "deskpet-quick-notice-")), "general-chat"),
  });
  try {
    controller.setQuickBubbleOpen(true);
    let thrown;
    try {
      await quickSend(controller, "hello");
    } catch (error) {
      thrown = error;
    }
    // What the pet window's IPC handler hands the renderer.
    const result = { ok: false, error: thrown.message.replace(/\s+/g, " ").slice(0, 500), unsent: thrown.unsent === true };
    const outcome = sendOutcome(result);
    assert.equal(outcome.restore, true, "the draft still comes back");
    const snapshot = controller.snapshot();
    assert.equal(snapshot.errorKind, "status");
    const alerts = bubbleAlerts(snapshot, outcome.error);
    assert.equal(alerts.notice?.kind, "cli-missing");
    assert.equal(alerts.error, null);
    // A send error that is not about Cursor's status is still shown beside the notice.
    assert.equal(bubbleAlerts(snapshot, "Your message was not sent. It is back in the box.").error, "Your message was not sent. It is back in the box.");
  } finally {
    await controller.shutdown();
  }
});

test("the click sequence bubble, panel, closed never cancels running work", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    await openSession(controller, agent);
    controller.setQuickBubbleOpen(true);
    const running = quickSend(controller, "Long task");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    // Second click: the bubble hands over to the panel. Third click: the pet's fixed close.
    const withPanel = await dispatchIpc(controller, "set-panel-open", { open: true });
    assert.equal(withPanel.panelOpen, true);
    assert.equal(withPanel.quickBubbleOpen, false);
    const closed = await dispatchIpc(controller, "set-panel-open", { open: false });
    assert.equal(closed.panelOpen, false);
    assert.equal(closed.quickBubbleOpen, false);
    assert.equal(closed.phase, "working");
    assert.equal(countMethod(agent, "session/cancel"), 0);
    chunk(agent, "sess-1", "Done.");
    endTurn(agent);
    const done = await running;
    assert.equal(done.phase, "completed");
    assert.equal(done.speechPreview?.text, "Done.", "closed again, so the reply previews beside Dinosaurio");
  } finally {
    await controller.shutdown();
  }
});
