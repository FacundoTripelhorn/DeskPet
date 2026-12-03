import assert from "node:assert/strict";
import test from "node:test";
import { beginTurn, controllerFor, directory, finish, handshake, stream, texts, tool } from "./concurrent-fixture.mjs";
import { basename } from "node:path";
import { NOT_ON_SCREEN } from "./controller.mjs";
import { SHIPPED_MAX_LIVE_SESSIONS } from "./session-limits.mjs";
import { createFakeAgent, waitFor } from "./fake-cursor-agent.mjs";
import { dispatchIpc } from "./ipc.mjs";

/*
 * The panel's own actions with two live sessions: switching what is shown, opening drafts and
 * the setup line. Everything goes through `dispatchIpc` with the payloads the panel sends.
 */

/** A controller with the limit the app ships. */
function shippedController(agent) {
  return controllerFor(agent, { maxLiveSessions: SHIPPED_MAX_LIVE_SESSIONS });
}

/** The snapshot's Active now row for a conversation. */
const liveRow = (snapshot, id) => snapshot.live.find((row) => row.conversationId === id);

test("Active now switching A → B → A shows each conversation's own state and never interrupts A", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    const a = await beginTurn(controller, agent, directory("p5-a"), "Task A", "sess-a");
    stream(a.child, "sess-a", "A is reading");
    tool(a.child, "sess-a", "tool-a", "Read a.ts");
    const b = await beginTurn(controller, agent, directory("p5-b"), "Task B", "sess-b");
    controller.setPanelOpen(true);
    stream(b.child, "sess-b", "B is planning");
    await new Promise((resolveWait) => { setImmediate(resolveWait); });

    // B on screen: its own messages, A only as a summary row.
    let shown = controller.snapshot();
    assert.equal(shown.conversation.id, b.id);
    assert.deepEqual(shown.capacity, { used: 2, limit: 2 });
    assert.match(texts(shown), /B is planning/);
    assert.doesNotMatch(texts(shown), /A is reading|Task A/);
    assert.equal(shown.tools.some((item) => item.title === "Read a.ts"), false);
    assert.deepEqual(shown.live.map((row) => [row.conversationId, row.status, row.focused]), [
      [a.id, "working", false],
      [b.id, "working", true],
    ]);
    assert.equal(liveRow(shown, a.id).context.kind, "project");
    assert.equal(liveRow(shown, a.id).context.label, basename(a.folder));

    // → A: its transcript, tool and status come with it; B keeps working in the background.
    shown = await dispatchIpc(controller, "select-conversation", { id: a.id });
    assert.equal(shown.conversation.id, a.id);
    assert.match(texts(shown), /A is reading/);
    assert.doesNotMatch(texts(shown), /B is planning|Task B/);
    assert.equal(shown.phase, "working");
    assert.equal(shown.tools.some((item) => item.title === "Read a.ts"), true);
    assert.equal(shown.context.label, basename(a.folder));
    assert.deepEqual(shown.live.map((row) => row.focused), [true, false]);

    // While A is shown, B streams. A's view is unchanged; B's row stays truthful.
    stream(b.child, "sess-b", " and more from B");
    await new Promise((resolveWait) => { setImmediate(resolveWait); });
    assert.doesNotMatch(texts(controller.snapshot()), /more from B/);

    // → B → A: still the same two turns, nothing cancelled or re-sent.
    shown = await dispatchIpc(controller, "select-conversation", { id: b.id });
    assert.match(texts(shown), /and more from B/);
    stream(a.child, "sess-a", " while B was shown");
    shown = await dispatchIpc(controller, "select-conversation", { id: a.id });
    assert.match(texts(shown), /A is reading while B was shown/);
    for (const child of [a.child, b.child]) {
      assert.equal(child.count("session/cancel"), 0);
      assert.equal(child.count("session/prompt"), 1);
      assert.equal(child.exited, false);
    }
    assert.equal(agent.spawnCount, 2);

    // Stop targets the shown conversation only.
    await dispatchIpc(controller, "cancel", { conversationId: a.id });
    assert.equal(a.child.count("session/cancel"), 1);
    assert.equal(b.child.count("session/cancel"), 0);
    await assert.rejects(dispatchIpc(controller, "cancel", { conversationId: b.id }), (error) => error.message === NOT_ON_SCREEN);
    a.child.reply(a.child.last("session/prompt").id, { stopReason: "cancelled" });
    await a.pending;
    shown = controller.snapshot();
    assert.equal(liveRow(shown, a.id).status, "ready");
    assert.equal(liveRow(shown, b.id).status, "working");

    finish(b.child);
    await b.pending;
    shown = controller.snapshot();
    assert.equal(liveRow(shown, b.id).status, "completed", "a background reply is Completed until it is read");
    assert.equal(shown.unread.conversations.some((row) => row.id === b.id && !row.current), true);
  } finally {
    await controller.shutdown();
  }
});

test("New conversation and context switches during a reply open a draft and keep the reply running", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    const a = await beginTurn(controller, agent, directory("p5-new-a"), "Task A", "sess-a");
    controller.setPanelOpen(true);
    let shown = await dispatchIpc(controller, "new-conversation");
    assert.notEqual(shown.conversation.id, a.id);
    assert.equal(shown.sessions.length, 0);
    assert.equal(shown.phase, "idle");
    assert.equal(shown.setup, null);
    assert.equal(liveRow(shown, a.id).status, "working");
    shown = await dispatchIpc(controller, "switch-general-context");
    assert.equal(shown.context.kind, "general");
    assert.equal(a.child.count("session/cancel"), 0);
    assert.equal(controller.manager.runtimes.has(a.id), true);
    shown = await dispatchIpc(controller, "select-conversation", { id: a.id });
    assert.equal(shown.phase, "working");
    assert.equal(shown.context.kind, "project", "A keeps its own folder");
  } finally {
    await controller.shutdown();
  }
});

test("the setup line belongs to the conversation that is starting, not the one on screen", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    await controller.switchContext(directory("p5-setup"));
    controller.setPanelOpen(true);
    const draftId = controller.snapshot().conversation.id;
    const pending = dispatchIpc(controller, "send-prompt", { conversationId: draftId, text: "Start A" });
    pending.catch(() => {});
    await waitFor(() => agent.spawnCount === 1, "spawn");
    assert.equal(controller.snapshot().setup, "connecting");

    // Focus moves to a new draft while A is still connecting.
    let shown = await dispatchIpc(controller, "new-conversation");
    assert.notEqual(shown.conversation.id, draftId);
    assert.equal(shown.setup, null, "the new draft is not starting");
    assert.equal(liveRow(shown, draftId).status, "starting");
    shown = await dispatchIpc(controller, "select-conversation", { id: draftId });
    assert.equal(shown.setup, "connecting");

    const child = agent.children[0];
    shown = await dispatchIpc(controller, "new-conversation");
    await handshake(child);
    await waitFor(() => child.count("session/new") > 0, "session/new");
    child.reply(child.last("session/new").id, { sessionId: "sess-a" });
    await waitFor(() => child.count("session/prompt") > 0, "session/prompt");
    assert.equal(controller.snapshot().setup, null, "the draft never inherits A's finished setup");
    shown = await dispatchIpc(controller, "select-conversation", { id: draftId });
    assert.equal(shown.setup, null);
    assert.equal(shown.phase, "working");
    finish(child);
    await pending;
  } finally {
    await controller.shutdown();
  }
});
