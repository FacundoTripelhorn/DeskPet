import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import test from "node:test";
import { beginTurn, controllerFor, directory, finish, handshake } from "./concurrent-fixture.mjs";
import { NOT_ON_SCREEN } from "./controller.mjs";
import { SHIPPED_MAX_LIVE_SESSIONS } from "./session-limits.mjs";
import { createFakeAgent, waitFor } from "./fake-cursor-agent.mjs";
import { dispatchIpc } from "./ipc.mjs";

/*
 * Capacity with two live sessions: a refused start at the limit, the focus-first End session that
 * frees a slot, and a failed start that must not keep one.
 */

/** A controller with the limit the app ships. */
function shippedController(agent) {
  return controllerFor(agent, { maxLiveSessions: SHIPPED_MAX_LIVE_SESSIONS });
}

/** The snapshot's Active now row for a conversation. */
const liveRow = (snapshot, id) => snapshot.live.find((row) => row.conversationId === id);

test("at 2 of 2 a draft is refused unsent; focus-first End session frees exactly that slot", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    const a = await beginTurn(controller, agent, directory("p5-cap-a"), "Task A", "sess-a");
    const b = await beginTurn(controller, agent, directory("p5-cap-b"), "Task B", "sess-b");
    controller.setPanelOpen(true);
    await controller.switchContext(directory("p5-cap-c"));
    const draftId = controller.snapshot().conversation.id;
    await assert.rejects(
      dispatchIpc(controller, "send-prompt", { conversationId: draftId, text: "Task C" }),
      (error) => {
        assert.equal(error.unsent, true, "the draft text goes back to its composer");
        assert.match(error.message, /2 of 2 Cursor sessions are running/);
        return true;
      },
    );
    assert.equal(agent.spawnCount, 2, "no third process");
    assert.equal(a.child.count("session/cancel") + b.child.count("session/cancel"), 0, "nothing is cancelled to make room");

    // End session is refused for a conversation that is not on screen, then accepted once shown.
    await assert.rejects(
      dispatchIpc(controller, "end-session", { conversationId: a.id, sessionId: randomUUID(), stopRunning: true }),
      (error) => error.message === NOT_ON_SCREEN,
    );
    let shown = await dispatchIpc(controller, "select-conversation", { id: a.id });
    const sessionId = shown.activeSessionId;
    assert.equal(sessionId, shown.sessions[0].deskpetSessionId);
    await assert.rejects(
      dispatchIpc(controller, "end-session", { conversationId: a.id, sessionId, stopRunning: false }),
      (error) => error.message === NOT_ON_SCREEN,
      "a confirmation that did not mention the running reply never stops it",
    );
    const ending = dispatchIpc(controller, "end-session", { conversationId: a.id, sessionId, stopRunning: true });
    await waitFor(() => a.child.count("session/cancel") > 0, "A cancelled");
    a.child.reply(a.child.last("session/prompt").id, { stopReason: "cancelled" });
    shown = await ending;
    await waitFor(() => !controller.manager.runtimes.has(a.id), "A released");
    assert.equal(b.child.count("session/cancel"), 0);
    assert.equal(b.child.exited, false);
    assert.deepEqual(controller.snapshot().capacity, { used: 1, limit: 2 });
    assert.equal(liveRow(controller.snapshot(), a.id), undefined, "an ended conversation leaves Active now");
    assert.equal(liveRow(controller.snapshot(), b.id).status, "working");

    // The slot is free: the draft can start now, as the third process.
    shown = await dispatchIpc(controller, "new-conversation");
    await controller.switchContext(directory("p5-cap-d"));
    const c = controller.snapshot().conversation.id;
    const started = dispatchIpc(controller, "send-prompt", { conversationId: c, text: "Task C" });
    started.catch(() => {});
    await waitFor(() => agent.spawnCount === 3, "third spawn after the slot freed");
    finish(b.child);
    await b.pending;
  } finally {
    await controller.shutdown();
  }
});

test("a failed start keeps no process, slot or writer lock, and a retry starts a fresh process", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    await controller.switchContext(directory("failed-start"));
    controller.setPanelOpen(true);
    const draftId = controller.snapshot().conversation.id;
    const sending = dispatchIpc(controller, "send-prompt", { conversationId: draftId, text: "Start" });
    await waitFor(() => agent.spawnCount === 1, "spawn");
    const child = agent.children[0];
    await handshake(child);
    await waitFor(() => child.count("session/new") > 0, "session/new");
    child.fail(child.last("session/new").id, { code: -32603, message: "session/new failed" });
    await assert.rejects(sending, (error) => error.unsent === true);

    // Nothing of the failed start is left: no slot, no lock, no stuck "Starting" row, no process.
    await waitFor(() => controller.manager.used === 0, "slot freed");
    await waitFor(() => child.exited, "its process stopped");
    const shown = controller.snapshot();
    assert.deepEqual(shown.capacity, { used: 0, limit: 2 });
    assert.equal(liveRow(shown, draftId), undefined);
    assert.equal(controller.manager.processes.size, 0);

    // Retrying the same draft starts a fresh process in the same folder, and it works.
    const retry = dispatchIpc(controller, "send-prompt", { conversationId: draftId, text: "Start again" });
    await waitFor(() => agent.spawnCount === 2, "a fresh process");
    const next = agent.children[1];
    assert.equal(next.cwd, child.cwd);
    await handshake(next);
    await waitFor(() => next.count("session/new") > 0, "session/new again");
    next.reply(next.last("session/new").id, { sessionId: "sess-retry" });
    await waitFor(() => next.count("session/prompt") > 0, "the message reaches Cursor");
    assert.deepEqual(controller.snapshot().capacity, { used: 1, limit: 2 });
    finish(next);
    await retry;
  } finally {
    await controller.shutdown();
  }
});

test("a start that fails after focus moved on stays reachable in its own folder, holding nothing", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    const folderA = directory("failed-bg-a");
    await controller.switchContext(folderA);
    controller.setPanelOpen(true);
    const idA = controller.snapshot().conversation.id;
    const sending = dispatchIpc(controller, "send-prompt", { conversationId: idA, text: "Start A" });
    await waitFor(() => agent.spawnCount === 1, "spawn A");
    // Focus moves to a new conversation in another folder while A is still connecting.
    const idB = (await dispatchIpc(controller, "new-conversation")).conversation.id;
    await controller.switchContext(directory("failed-bg-b"));
    const child = agent.children[0];
    await handshake(child);
    await waitFor(() => child.count("session/new") > 0, "session/new");
    child.fail(child.last("session/new").id, { code: -32603, message: "session/new failed" });
    await assert.rejects(sending, (error) => error.unsent === true);
    await waitFor(() => controller.manager.used === 0, "slot freed");
    await waitFor(() => child.exited, "its process stopped");

    // A is still listed, as a failed start that holds no slot, and B is still on screen.
    let shown = controller.snapshot();
    assert.equal(shown.conversation.id, idB);
    assert.deepEqual(liveRow(shown, idA), {
      conversationId: idA,
      title: "New conversation",
      context: { kind: "project", label: basename(folderA) },
      status: "start-failed",
      focused: false,
      unread: 0,
      queued: 0,
      since: 0,
    });
    assert.deepEqual(shown.capacity, { used: 0, limit: 2 });

    // Opening it shows A in its own folder; sending again starts a fresh process there.
    shown = await dispatchIpc(controller, "select-conversation", { id: idA });
    assert.equal(shown.conversation.id, idA);
    assert.equal(shown.context.label, basename(folderA));
    const retry = dispatchIpc(controller, "send-prompt", { conversationId: idA, text: "Start A again" });
    await waitFor(() => agent.spawnCount === 2, "a fresh process for A");
    const next = agent.children[1];
    assert.equal(next.cwd, child.cwd);
    await handshake(next);
    await waitFor(() => next.count("session/new") > 0, "session/new again");
    next.reply(next.last("session/new").id, { sessionId: "sess-a" });
    await waitFor(() => next.count("session/prompt") > 0, "A's message reaches Cursor");
    shown = controller.snapshot();
    assert.equal(liveRow(shown, idA).status, "working", "once started it is an ordinary live row");
    assert.equal(shown.live.filter((row) => row.conversationId === idA).length, 1);

    // B, the draft it left, is still where New conversation leads.
    assert.equal((await dispatchIpc(controller, "new-conversation")).conversation.id, idB);
    finish(next);
    await retry;
  } finally {
    await controller.shutdown();
  }
});

test("a failed background start stays reachable when its retry fails too", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    const folderA = directory("failed-twice-a");
    await controller.switchContext(folderA);
    controller.setPanelOpen(true);
    const idA = controller.snapshot().conversation.id;
    const sending = dispatchIpc(controller, "send-prompt", { conversationId: idA, text: "Start A" });
    await waitFor(() => agent.spawnCount === 1, "spawn A");
    const idB = (await dispatchIpc(controller, "new-conversation")).conversation.id;
    await controller.switchContext(directory("failed-twice-b"));
    const child = agent.children[0];
    await handshake(child);
    await waitFor(() => child.count("session/new") > 0, "session/new");
    child.fail(child.last("session/new").id, { code: -32603, message: "session/new failed" });
    await assert.rejects(sending, (error) => error.unsent === true);
    await waitFor(() => controller.manager.used === 0, "slot freed");

    // Opened again, A's retry fails as well, this time while A is on screen.
    await dispatchIpc(controller, "select-conversation", { id: idA });
    const retry = dispatchIpc(controller, "send-prompt", { conversationId: idA, text: "Start A again" });
    await waitFor(() => agent.spawnCount === 2, "a fresh process for A");
    const next = agent.children[1];
    await handshake(next);
    await waitFor(() => next.count("session/new") > 0, "session/new again");
    assert.equal(controller.snapshot().live.filter((row) => row.conversationId === idA).length, 1, "listed once while retrying");
    next.fail(next.last("session/new").id, { code: -32603, message: "session/new failed again" });
    await assert.rejects(retry, (error) => error.unsent === true);
    await waitFor(() => controller.manager.used === 0, "slot freed again");
    await waitFor(() => next.exited, "its second process stopped");

    // Leaving A for the draft must not lose it: it is still listed and opens in its own folder.
    assert.equal((await dispatchIpc(controller, "new-conversation")).conversation.id, idB);
    assert.equal(liveRow(controller.snapshot(), idA)?.status, "start-failed");
    const shown = await dispatchIpc(controller, "select-conversation", { id: idA });
    assert.equal(shown.conversation.id, idA);
    assert.equal(shown.context.label, basename(folderA));
  } finally {
    await controller.shutdown();
  }
});

test("a failed start opened while its process is still stopping shows and retries in its own folder", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    const folderA = directory("failed-stopping-a");
    await controller.switchContext(folderA);
    controller.setPanelOpen(true);
    const idA = controller.snapshot().conversation.id;
    const sending = dispatchIpc(controller, "send-prompt", { conversationId: idA, text: "Start A" });
    await waitFor(() => agent.spawnCount === 1, "spawn A");
    await dispatchIpc(controller, "new-conversation");
    await controller.switchContext(directory("failed-stopping-b"));
    const child = agent.children[0];
    // A's process does not exit until the test lets it, so its cleanup is still running.
    child.stdin.removeAllListeners("finish");
    child.kill = () => { child.killed = true; };
    await handshake(child);
    await waitFor(() => child.count("session/new") > 0, "session/new");
    child.fail(child.last("session/new").id, { code: -32603, message: "session/new failed" });
    await assert.rejects(sending, (error) => error.unsent === true);
    assert.equal(controller.manager.runtimes.has(idA), true, "A's process is still being stopped");

    const shown = await dispatchIpc(controller, "select-conversation", { id: idA });
    assert.equal(shown.conversation.id, idA);
    assert.equal(shown.context.label, basename(folderA));
    child.exit(0, null);
    await waitFor(() => controller.manager.used === 0, "cleanup finished");
    assert.equal(controller.snapshot().context.label, basename(folderA));

    const retry = dispatchIpc(controller, "send-prompt", { conversationId: idA, text: "Start A again" });
    await waitFor(() => agent.spawnCount === 2, "a fresh process for A");
    const next = agent.children[1];
    assert.equal(next.cwd, child.cwd, "the retry runs in A's folder");
    await handshake(next);
    await waitFor(() => next.count("session/new") > 0, "session/new again");
    next.reply(next.last("session/new").id, { sessionId: "sess-a" });
    await waitFor(() => next.count("session/prompt") > 0, "A's message reaches Cursor");
    finish(next);
    await retry;
  } finally {
    await controller.shutdown();
  }
});

test("a start that fails after focus went back to it stays reachable once focus leaves again", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    const folderA = directory("failed-back-a");
    await controller.switchContext(folderA);
    controller.setPanelOpen(true);
    const idA = controller.snapshot().conversation.id;
    const sending = dispatchIpc(controller, "send-prompt", { conversationId: idA, text: "Start A" });
    await waitFor(() => agent.spawnCount === 1, "spawn A");
    const idB = (await dispatchIpc(controller, "new-conversation")).conversation.id;
    await controller.switchContext(directory("failed-back-b"));
    // Back on A before its start fails: A is on screen, but B is now the draft.
    assert.equal((await dispatchIpc(controller, "select-conversation", { id: idA })).conversation.id, idA);
    const child = agent.children[0];
    await handshake(child);
    await waitFor(() => child.count("session/new") > 0, "session/new");
    child.fail(child.last("session/new").id, { code: -32603, message: "session/new failed" });
    await assert.rejects(sending, (error) => error.unsent === true);
    await waitFor(() => controller.manager.used === 0, "slot freed");

    assert.equal((await dispatchIpc(controller, "new-conversation")).conversation.id, idB);
    assert.equal(liveRow(controller.snapshot(), idA)?.status, "start-failed");
    const shown = await dispatchIpc(controller, "select-conversation", { id: idA });
    assert.equal(shown.conversation.id, idA);
    assert.equal(shown.context.label, basename(folderA));
  } finally {
    await controller.shutdown();
  }
});
