import assert from "node:assert/strict";
import test from "node:test";
import { beginTurn, directory, finish, handshake, liveRow, shippedController } from "./concurrent-fixture.mjs";
import { NOT_ON_SCREEN } from "./controller.mjs";
import { createFakeAgent, waitFor } from "./fake-cursor-agent.mjs";
import { IpcAction, dispatchIpc } from "./ipc.mjs";
import { LiveStatus } from "./live-status.mjs";
import { PREVIOUS_STOPPING } from "./session-manager.mjs";

/*
 * What the panel's notes under the header rely on in main, with two live sessions: the
 * at-capacity flag on a refused draft, and dismissing a Couldn't start conversation. Neither may
 * end, cancel or touch a live session.
 */

/**
 * @typedef {ReturnType<typeof createFakeAgent>} FakeAgent
 * @typedef {ReturnType<typeof shippedController>} Controller
 */

/**
 * Start A in its own folder, move focus to a fresh draft in another folder while A connects, then
 * fail A's `session/new`: A is a Couldn't start row in the background, holding nothing.
 * @param {Controller} controller
 * @param {FakeAgent} agent
 * @param {string} name
 * @returns {Promise<{ idA: string, idDraft: string }>}
 */
async function failInBackground(controller, agent, name) {
  await controller.switchContext(directory(`${name}-a`));
  const idA = controller.snapshot().conversation.id;
  const before = agent.spawnCount;
  const sending = dispatchIpc(controller, "send-prompt", { conversationId: idA, text: "Start A" });
  await waitFor(() => agent.spawnCount > before, "spawn A");
  const idDraft = (await dispatchIpc(controller, "new-conversation")).conversation.id;
  await controller.switchContext(directory(`${name}-draft`));
  const child = agent.children[before];
  await handshake(child);
  await waitFor(() => child.count("session/new") > 0, "session/new");
  child.fail(child.last("session/new").id, { code: -32603, message: "session/new failed" });
  await assert.rejects(sending, (error) => error.unsent === true);
  await waitFor(() => child.exited && !controller.manager.runtimes.has(idA), "A released");
  assert.equal(liveRow(controller.snapshot(), idA)?.status, LiveStatus.START_FAILED);
  return { idA, idDraft };
}

test("a draft refused at 2 of 2 carries the at-capacity flag while it is shown and every slot stays taken", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    const a = await beginTurn(controller, agent, directory("note-a"), "Task A", "sess-a");
    const b = await beginTurn(controller, agent, directory("note-b"), "Task B", "sess-b");
    controller.setPanelOpen(true);
    await controller.switchContext(directory("note-c"));
    const draft = controller.snapshot().conversation.id;
    assert.equal(controller.snapshot().capacityRefused, false, "nothing was refused yet");

    await assert.rejects(dispatchIpc(controller, "send-prompt", { conversationId: draft, text: "Task C" }), (error) => error.unsent === true);
    assert.equal(controller.snapshot().capacityRefused, true);
    assert.equal(agent.spawnCount, 2, "no third process");
    assert.equal(a.child.count("session/cancel") + b.child.count("session/cancel"), 0, "nothing is cancelled to make room");

    // It describes the draft only: another conversation on screen has no note; coming back does.
    assert.equal((await dispatchIpc(controller, "select-conversation", { id: a.id })).capacityRefused, false);
    assert.equal((await dispatchIpc(controller, "new-conversation")).conversation.id, draft);
    assert.equal(controller.snapshot().capacityRefused, true);

    // A slot frees (End session on B, the shown conversation): the note goes, and the draft starts.
    let shown = await dispatchIpc(controller, "select-conversation", { id: b.id });
    const ending = dispatchIpc(controller, "end-session", { conversationId: b.id, sessionId: shown.activeSessionId, stopRunning: true });
    await waitFor(() => b.child.count("session/cancel") > 0, "B cancelled");
    b.child.reply(b.child.last("session/prompt").id, { stopReason: "cancelled" });
    await ending;
    await waitFor(() => controller.manager.used === 1, "B's slot freed");
    shown = await dispatchIpc(controller, "new-conversation");
    assert.equal(shown.conversation.id, draft);
    assert.equal(shown.capacityRefused, false);
    assert.equal(a.child.count("session/cancel"), 0, "A was never touched");
    finish(a.child);
    await a.pending;
  } finally {
    await controller.shutdown();
  }
});

test("a refusal that is not about the limit, such as a held folder, sets no at-capacity flag", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    // A folder another live conversation holds is refused before anything runs, but ending one
    // in History is not what it needs.
    const folder = directory("note-locked");
    await beginTurn(controller, agent, folder, "Task A", "sess-a");
    controller.setPanelOpen(true);
    await dispatchIpc(controller, "new-conversation");
    await controller.switchContext(folder);
    const draft = controller.snapshot().conversation.id;
    await assert.rejects(dispatchIpc(controller, "send-prompt", { conversationId: draft, text: "Same folder" }), (error) => error.unsent === true);
    assert.equal(controller.snapshot().capacityRefused, false);
  } finally {
    await controller.shutdown();
  }
});

test("Dismiss acts only on the Couldn't start conversation on screen and never touches a live session", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    controller.setPanelOpen(true);
    const b = await beginTurn(controller, agent, directory("dismiss-b"), "Task B", "sess-b");
    await dispatchIpc(controller, "new-conversation");
    const { idA, idDraft } = await failInBackground(controller, agent, "dismiss");
    const spawned = agent.spawnCount;

    // A background row cannot be dismissed: the panel shows the draft.
    await assert.rejects(dispatchIpc(controller, IpcAction.DISMISS_FAILED_START, { conversationId: idA }), (error) => error.message === NOT_ON_SCREEN);
    assert.equal(liveRow(controller.snapshot(), idA)?.status, LiveStatus.START_FAILED, "still listed, so its text stays reachable");

    // Nor a live conversation, shown or not, nor the draft.
    await assert.rejects(dispatchIpc(controller, IpcAction.DISMISS_FAILED_START, { conversationId: idDraft }), (error) => error.message === NOT_ON_SCREEN);
    await dispatchIpc(controller, "select-conversation", { id: b.id });
    await assert.rejects(dispatchIpc(controller, IpcAction.DISMISS_FAILED_START, { conversationId: b.id }), (error) => error.message === NOT_ON_SCREEN);

    // Shown, but with the panel closed: refused too.
    await dispatchIpc(controller, "select-conversation", { id: idA });
    controller.setPanelOpen(false);
    await assert.rejects(dispatchIpc(controller, IpcAction.DISMISS_FAILED_START, { conversationId: idA }), (error) => error.message === NOT_ON_SCREEN);
    controller.setPanelOpen(true);

    // On screen it is dismissed: it leaves Active now and focus goes to a draft. Nothing retried.
    const shown = await dispatchIpc(controller, IpcAction.DISMISS_FAILED_START, { conversationId: idA });
    assert.notEqual(shown.conversation.id, idA);
    assert.equal(liveRow(shown, idA), undefined);
    assert.equal(agent.spawnCount, spawned, "no retry, no process");
    await assert.rejects(dispatchIpc(controller, "select-conversation", { id: idA }), /no longer in History/);
    await assert.rejects(dispatchIpc(controller, IpcAction.DISMISS_FAILED_START, { conversationId: idA }), (error) => error.message === NOT_ON_SCREEN);

    // B kept working throughout: never cancelled, its process alive, its slot held.
    assert.equal(liveRow(controller.snapshot(), b.id)?.status, LiveStatus.WORKING);
    assert.equal(b.child.count("session/cancel"), 0);
    assert.equal(b.child.exited, false);
    assert.deepEqual(controller.snapshot().capacity, { used: 1, limit: 2 });
    finish(b.child);
    await b.pending;
  } finally {
    await controller.shutdown();
  }
});

test("Dismiss is refused while the Couldn't start conversation is being retried, and the retry goes on", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    controller.setPanelOpen(true);
    const { idA } = await failInBackground(controller, agent, "dismiss-retry");
    await dispatchIpc(controller, "select-conversation", { id: idA });
    const retry = dispatchIpc(controller, "send-prompt", { conversationId: idA, text: "Start A again" });
    await waitFor(() => agent.spawnCount === 2, "a fresh process for A");
    await assert.rejects(
      dispatchIpc(controller, IpcAction.DISMISS_FAILED_START, { conversationId: idA }),
      (error) => error.message === NOT_ON_SCREEN || error.message === PREVIOUS_STOPPING,
    );
    const next = agent.children[1];
    await handshake(next);
    await waitFor(() => next.count("session/new") > 0, "session/new again");
    next.reply(next.last("session/new").id, { sessionId: "sess-a" });
    await waitFor(() => next.count("session/prompt") > 0, "the message reaches Cursor");
    assert.equal(liveRow(controller.snapshot(), idA)?.status, LiveStatus.WORKING);
    // Once it has a session it is no longer a failed start, so there is nothing to dismiss.
    await assert.rejects(dispatchIpc(controller, IpcAction.DISMISS_FAILED_START, { conversationId: idA }), (error) => error.message === NOT_ON_SCREEN);
    assert.equal(next.count("session/cancel"), 0);
    finish(next);
    await retry;
  } finally {
    await controller.shutdown();
  }
});

test("dismiss-failed-start accepts exactly one conversation id", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    const id = controller.snapshot().conversation.id;
    for (const payload of [null, {}, { conversationId: "not-a-uuid" }, { conversationId: id, extra: true }, { id }]) {
      await assert.rejects(dispatchIpc(controller, IpcAction.DISMISS_FAILED_START, payload), Error, JSON.stringify(payload));
    }
    assert.equal(agent.spawnCount, 0);
  } finally {
    await controller.shutdown();
  }
});
