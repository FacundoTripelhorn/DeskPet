import assert from "node:assert/strict";
import { basename } from "node:path";
import test from "node:test";
import { beginTurn, directory, finish, handshake, liveRow, shippedController } from "./concurrent-fixture.mjs";
import { createFakeAgent, waitFor } from "./fake-cursor-agent.mjs";
import { dispatchIpc } from "./ipc.mjs";

/*
 * An unstarted conversation keeps the folder it tried to start in: while it connects, after its
 * start fails, and when it is retried, whatever the order of focus changes and failures.
 */

/**
 * @typedef {import("./concurrent-fixture.mjs").FakeAgent} FakeAgent
 * @typedef {import("./controller.mjs").DeskPetController} DeskPetController
 */

/**
 * Send the first message of the conversation on screen and wait for its process.
 * @param {DeskPetController} controller
 * @param {FakeAgent} agent
 * @param {string} text
 */
async function startShown(controller, agent, text) {
  const id = controller.snapshot().conversation.id;
  const before = agent.spawnCount;
  const sending = dispatchIpc(controller, "send-prompt", { conversationId: id, text });
  await waitFor(() => agent.spawnCount > before, "spawn");
  return { id, sending, child: agent.children[before] };
}

/**
 * Fail a start's `session/new` and wait until it holds nothing.
 * @param {DeskPetController} controller
 * @param {{ sending: Promise<unknown>, child: import("./concurrent-fixture.mjs").FakeChild }} start
 * @param {number} [used] slots still taken by other conversations
 */
async function failStart(controller, start, used = 0) {
  await handshake(start.child);
  await waitFor(() => start.child.count("session/new") > 0, "session/new");
  start.child.fail(start.child.last("session/new").id, { code: -32603, message: "session/new failed" });
  await assert.rejects(start.sending, (/** @type {{ unsent?: boolean }} */ error) => error.unsent === true);
  await waitFor(() => controller.manager.used === used, "slot freed");
}

/**
 * Retry the conversation on screen and check its fresh process runs in `cwd`.
 * @param {DeskPetController} controller
 * @param {FakeAgent} agent
 * @param {string | null} cwd
 */
async function retryIn(controller, agent, cwd) {
  const id = controller.snapshot().conversation.id;
  const before = agent.spawnCount;
  const retry = dispatchIpc(controller, "send-prompt", { conversationId: id, text: "Again" });
  await waitFor(() => agent.spawnCount > before, "a fresh process");
  const next = agent.children[before];
  assert.equal(next.cwd, cwd);
  await handshake(next);
  await waitFor(() => next.count("session/new") > 0, "session/new again");
  next.reply(next.last("session/new").id, { sessionId: "sess-retry" });
  await waitFor(() => next.count("session/prompt") > 0, "the message reaches Cursor");
  assert.equal(liveRow(controller.snapshot(), id)?.status, "working");
  finish(next);
  await retry;
}

test("back on a conversation while it connects shows its own folder, and a failure retries there", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    const folderA = directory("start-folder-a");
    await controller.switchContext(folderA);
    controller.setPanelOpen(true);
    const a = await startShown(controller, agent, "Start A");
    await dispatchIpc(controller, "new-conversation");
    await controller.switchContext(directory("start-folder-b"));

    // Back on A while it is still connecting: A's folder, not the draft's.
    const shown = await dispatchIpc(controller, "select-conversation", { id: a.id });
    assert.equal(shown.conversation.id, a.id);
    assert.equal(shown.context.label, basename(folderA));

    // It fails while on screen: still shown in A's folder, and an immediate retry runs there.
    await failStart(controller, a);
    assert.equal(controller.snapshot().context.label, basename(folderA));
    await retryIn(controller, agent, a.child.cwd);
    assert.equal(controller.snapshot().context.label, basename(folderA));
  } finally {
    await controller.shutdown();
  }
});

test("New conversation after visiting an unstarted conversation shows the draft's own folder", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    await controller.switchContext(directory("visit-a"));
    controller.setPanelOpen(true);
    const a = await startShown(controller, agent, "Start A");
    const folderB = directory("visit-b");
    const idB = (await dispatchIpc(controller, "new-conversation")).conversation.id;
    await controller.switchContext(folderB);
    await failStart(controller, a);

    await dispatchIpc(controller, "select-conversation", { id: a.id });
    const draft = await dispatchIpc(controller, "new-conversation");
    assert.equal(draft.conversation.id, idB);
    assert.equal(draft.context.label, basename(folderB));
  } finally {
    await controller.shutdown();
  }
});

test("a draft whose start fails in the background is not reused, and retries in its own folder", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    controller.setPanelOpen(true);
    const folderB = directory("bg-draft-b");
    const b = await beginTurn(controller, agent, folderB, "Task B", "sess-b");
    finish(b.child);
    await b.pending;

    // A starts as the reusable draft, then focus goes to B before A's start fails.
    await dispatchIpc(controller, "new-conversation");
    const folderA = directory("bg-draft-a");
    await controller.switchContext(folderA);
    const a = await startShown(controller, agent, "Start A");
    await dispatchIpc(controller, "select-conversation", { id: b.id });
    await failStart(controller, a, 1);

    // New conversation from B opens a fresh draft in B's folder; A stays a failed start.
    const fresh = await dispatchIpc(controller, "new-conversation");
    assert.notEqual(fresh.conversation.id, a.id);
    assert.equal(fresh.context.label, basename(folderB));
    assert.equal(liveRow(fresh, a.id)?.status, "start-failed");
    assert.deepEqual(liveRow(fresh, a.id)?.context, { kind: "project", label: basename(folderA) });

    const shown = await dispatchIpc(controller, "select-conversation", { id: a.id });
    assert.equal(shown.context.label, basename(folderA));
    await retryIn(controller, agent, a.child.cwd);
  } finally {
    await controller.shutdown();
  }
});

test("a draft refused before it takes a slot stays the draft New conversation leads to", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    const a = await beginTurn(controller, agent, directory("refused-a"), "Task A", "sess-a");
    await beginTurn(controller, agent, directory("refused-b"), "Task B", "sess-b");
    controller.setPanelOpen(true);
    await controller.switchContext(directory("refused-c"));
    const draftId = controller.snapshot().conversation.id;
    await assert.rejects(
      dispatchIpc(controller, "send-prompt", { conversationId: draftId, text: "Task C" }),
      (/** @type {{ unsent?: boolean }} */ error) => error.unsent === true,
    );
    assert.equal(agent.spawnCount, 2, "refused before any process");

    // Its unsent text stays reachable: New conversation returns to the same draft.
    await dispatchIpc(controller, "select-conversation", { id: a.id });
    assert.equal((await dispatchIpc(controller, "new-conversation")).conversation.id, draftId);
  } finally {
    await controller.shutdown();
  }
});
