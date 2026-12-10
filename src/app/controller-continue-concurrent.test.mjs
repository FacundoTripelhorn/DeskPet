import assert from "node:assert/strict";
import { basename } from "node:path";
import test from "node:test";
import { composerState } from "../renderer/composer.mjs";
import { continueClickAllowed } from "../renderer/continue-action.mjs";
import { beginTurn, directory, finish, handshake, liveRow, stream, texts, withStore } from "./concurrent-fixture.mjs";
import { RESUME_BUSY } from "./controller.mjs";
import { createFakeAgent, waitFor } from "./fake-cursor-agent.mjs";
import { dispatchIpc } from "./ipc.mjs";
import { LiveStatus } from "./live-status.mjs";
import {
  CAPACITY_REACHED, MAX_LIVE_SESSIONS, SHIPPED_MAX_LIVE_SESSIONS, allowsSeveral, capacityMessage, restoreCapacityMessage,
} from "./session-limits.mjs";
import { WorkspaceLocks, heldFolderMessage } from "./workspace-locks.mjs";

/*
 * Continue in Cursor while another conversation runs, against real runtimes and fake ACP
 * children. A restore takes its own slot and lock in its own runtime: it never ends, cancels or
 * replaces a live conversation, and a restore over the limit or into a held folder is refused
 * before any process starts. With one session allowed, today's refusal while a reply runs stays.
 */

/**
 * @typedef {import("./concurrent-fixture.mjs").FakeAgent} FakeAgent
 * @typedef {import("./controller.mjs").DeskPetController} DeskPetController
 */

/**
 * Run one finished turn in `folder`, then end its session from the panel: the conversation is
 * saved in History, on disk, with its provider session id, and holds no slot or lock.
 * @param {DeskPetController} controller
 * @param {FakeAgent} agent
 * @param {string} folder
 * @param {string} sessionId
 * @returns {Promise<string>} the saved conversation's id
 */
async function savedConversation(controller, agent, folder, sessionId) {
  const turn = await beginTurn(controller, agent, folder, `Task in ${sessionId}`, sessionId);
  stream(turn.child, sessionId, `Answer from ${sessionId}`);
  finish(turn.child);
  await turn.pending;
  const instance = controller.snapshot().sessions[0].deskpetSessionId;
  await dispatchIpc(controller, "end-session", { conversationId: turn.id, sessionId: instance, stopRunning: false });
  await waitFor(() => !controller.manager.runtimes.has(turn.id), "saved conversation released");
  await dispatchIpc(controller, "new-conversation");
  // The file is written asynchronously after the record leaves memory: wait for it, or the next
  // select or Continue can find neither.
  await controller.store.flush();
  return turn.id;
}

/**
 * Whether the panel's Continue button is actionable on this snapshot of a saved conversation,
 * reading the focused conversation's state the way the panel does.
 * @param {ReturnType<DeskPetController["snapshot"]>} shown
 */
function panelAllowsContinue(shown) {
  const { running, settingUp } = composerState(shown, "");
  return continueClickAllowed({
    available: Boolean(shown.viewing?.resume?.available),
    resumeState: shown.viewing?.resume?.state ?? null,
    continueBusyId: null,
    conversationId: shown.viewing?.id ?? null,
    running,
    settingUp,
    severalSessions: allowsSeveral(shown.capacity.limit),
  });
}

test("Continue restores a saved conversation while another replies, and the reply keeps streaming", async () => {
  const agent = createFakeAgent();
  const { controller } = withStore(agent, { maxLiveSessions: SHIPPED_MAX_LIVE_SESSIONS });
  try {
    controller.setPanelOpen(true);
    const idB = await savedConversation(controller, agent, directory("continue-b"), "sess-b");
    const a = await beginTurn(controller, agent, directory("continue-a"), "Task A", "sess-a");
    const runtimeA = controller.manager.runtimes.get(a.id);
    stream(a.child, "sess-a", "first part of A");

    // B is on screen over A's reply: Continue is offered and the panel lets it be clicked.
    let shown = await dispatchIpc(controller, "select-conversation", { id: idB });
    assert.equal(shown.viewing?.id, idB);
    assert.equal(composerState(shown, "").running, true, "A is still the focused, working conversation behind B");
    assert.deepEqual(shown.viewing?.resume, { available: true, state: "idle", reason: null, note: shown.viewing?.resume?.note });
    assert.notEqual(shown.viewing?.resume?.note, RESUME_BUSY);
    assert.equal(panelAllowsContinue(shown), true);

    const spawned = agent.spawnCount;
    const continuing = dispatchIpc(controller, "continue-conversation", { id: idB });
    await waitFor(() => agent.spawnCount === spawned + 1, "restore spawn");
    const childB = agent.children[spawned];
    await handshake(childB);
    await waitFor(() => childB.count("session/load") === 1, "session/load");
    assert.equal(childB.last("session/load").params?.sessionId, "sess-b");
    assert.equal(childB.count("session/new"), 0, "never a different session");
    // A streams while B loads.
    stream(a.child, "sess-a", "second part of A");
    childB.reply(childB.last("session/load").id, {});
    shown = await continuing;

    // B is live and on screen; A is untouched, still working in its own runtime and process.
    assert.equal(shown.conversation.id, idB);
    assert.equal(shown.viewing, null);
    assert.ok(liveRow(shown, idB), "B is in Active now");
    assert.equal(liveRow(shown, a.id)?.status, LiveStatus.WORKING);
    assert.equal(shown.capacity.used, 2);
    assert.equal(controller.manager.runtimes.get(a.id), runtimeA);
    assert.equal(a.child.count("session/cancel"), 0);
    assert.equal(a.child.exited, false);

    stream(a.child, "sess-a", "third part of A");
    finish(a.child);
    await a.pending;
    shown = await dispatchIpc(controller, "select-conversation", { id: a.id });
    assert.match(texts(shown), /first part of A[\s\S]*second part of A[\s\S]*third part of A/);
  } finally {
    await controller.shutdown();
  }
});

test("Continue at capacity is refused before any process starts, and the message stays", async () => {
  const agent = createFakeAgent();
  const { controller } = withStore(agent, { maxLiveSessions: SHIPPED_MAX_LIVE_SESSIONS });
  try {
    controller.setPanelOpen(true);
    const idC = await savedConversation(controller, agent, directory("full-c"), "sess-c");
    const a = await beginTurn(controller, agent, directory("full-a"), "Task A", "sess-a");
    const b = await beginTurn(controller, agent, directory("full-b"), "Task B", "sess-b");
    let shown = await dispatchIpc(controller, "select-conversation", { id: idC });
    assert.equal(panelAllowsContinue(shown), true, "the refusal comes from main, with its reason");

    const spawned = agent.spawnCount;
    const refusal = restoreCapacityMessage(SHIPPED_MAX_LIVE_SESSIONS);
    await assert.rejects(dispatchIpc(controller, "continue-conversation", { id: idC }), (error) => error.message === refusal);
    assert.equal(agent.spawnCount, spawned, "no process for the refused restore");
    shown = controller.snapshot();
    assert.equal(shown.viewing?.id, idC, "the saved conversation stays on screen, read-only");
    assert.equal(shown.viewing?.resume?.note, refusal);
    assert.equal(shown.capacity.used, 2);
    assert.equal(shown.error, null, "the refusal is the saved view's, not the working conversation's");
    for (const turn of [a, b]) {
      assert.equal(liveRow(shown, turn.id)?.status, LiveStatus.WORKING);
      assert.equal(turn.child.count("session/cancel"), 0);
      assert.equal(turn.child.exited, false);
    }
  } finally {
    await controller.shutdown();
  }
});

test("Continue into a folder another live conversation holds is refused before any process starts", async () => {
  const agent = createFakeAgent();
  const { controller } = withStore(agent, { maxLiveSessions: SHIPPED_MAX_LIVE_SESSIONS });
  try {
    controller.setPanelOpen(true);
    const folder = directory("held");
    const idB = await savedConversation(controller, agent, folder, "sess-b");
    const a = await beginTurn(controller, agent, folder, "Task A", "sess-a");
    let shown = await dispatchIpc(controller, "select-conversation", { id: idB });
    assert.equal(shown.capacity.used, 1, "a slot is free; only the folder is held");

    const spawned = agent.spawnCount;
    const refused = await dispatchIpc(controller, "continue-conversation", { id: idB }).then(
      () => assert.fail("a restore into a held folder must be refused"),
      (/** @type {Error} */ error) => error.message,
    );
    assert.match(refused, new RegExp(`^“.+” already has a Cursor session in ${basename(folder)}\\. End it in History \\(Active now\\) to continue this conversation\\.$`));
    assert.equal(agent.spawnCount, spawned, "no process for the refused restore");
    shown = controller.snapshot();
    assert.equal(shown.viewing?.id, idB);
    assert.equal(shown.viewing?.resume?.note, refused);
    assert.equal(liveRow(shown, a.id)?.status, LiveStatus.WORKING);
    assert.equal(a.child.count("session/cancel"), 0);
    assert.equal(a.child.exited, false);
  } finally {
    await controller.shutdown();
  }
});

test("with one session allowed, Continue is still refused while the current reply runs", async () => {
  const agent = createFakeAgent();
  const { controller } = withStore(agent, { maxLiveSessions: MAX_LIVE_SESSIONS });
  try {
    controller.setPanelOpen(true);
    const idB = await savedConversation(controller, agent, directory("single-b"), "sess-b");
    const a = await beginTurn(controller, agent, directory("single-a"), "Task A", "sess-a");
    const shown = await dispatchIpc(controller, "select-conversation", { id: idB });
    assert.deepEqual(shown.viewing?.resume, { available: false, state: "unavailable", reason: RESUME_BUSY, note: RESUME_BUSY });
    assert.equal(panelAllowsContinue({ ...shown, viewing: shown.viewing && { ...shown.viewing, resume: { ...shown.viewing.resume, available: true, state: "idle" } } }), false,
      "the panel keeps its own gate too");

    const spawned = agent.spawnCount;
    await assert.rejects(dispatchIpc(controller, "continue-conversation", { id: idB }));
    assert.equal(agent.spawnCount, spawned);
    assert.equal(a.child.count("session/cancel"), 0);
    assert.equal(a.child.exited, false);
    finish(a.child);
    await a.pending;
  } finally {
    await controller.shutdown();
  }
});

test("a restore's refusals say what lets it continue; a start's stay as they were", () => {
  assert.equal(capacityMessage(SHIPPED_MAX_LIVE_SESSIONS), "2 of 2 Cursor sessions are running. End one in History (Active now) to start another.");
  assert.equal(restoreCapacityMessage(SHIPPED_MAX_LIVE_SESSIONS), "2 of 2 Cursor sessions are running. End one in History (Active now) to continue this conversation.");
  // With one slot a restore frees it first, so the limit sentence is the single-session one.
  assert.equal(restoreCapacityMessage(MAX_LIVE_SESSIONS), CAPACITY_REACHED);

  const folder = directory("lock-copy");
  const locks = new WorkspaceLocks();
  locks.acquire({}, folder, { title: "Tide table cache" });
  const name = basename(folder);
  /** @param {boolean} restoring */
  const refusal = (restoring) => {
    try {
      locks.acquire({}, folder, { title: "Other", restoring });
    } catch (error) {
      return /** @type {Error & { workspace?: boolean }} */ (error);
    }
    return assert.fail("a held folder must be refused");
  };
  const start = refusal(false);
  assert.equal(start.workspace, true);
  assert.equal(start.message, `**Tide table cache** already has a Cursor session in **${name}**. End it, or ask in General.`);
  assert.equal(start.message, heldFolderMessage("Tide table cache", name, false));
  const restore = refusal(true);
  assert.equal(restore.workspace, true);
  assert.equal(restore.message, `“Tide table cache” already has a Cursor session in ${name}. End it in History (Active now) to continue this conversation.`);
});
