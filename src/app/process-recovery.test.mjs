import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CursorAdapter } from "../providers/cursor/adapter.mjs";
import { endShownSession } from "./concurrent-fixture.mjs";
import { DeskPetController } from "./controller.mjs";
import { ConversationRuntime } from "./conversation-runtime.mjs";
import { ConversationStore } from "./conversation-store.mjs";
import {
  acceptLoad,
  chunk,
  countMethod,
  createFakeAgent,
  handshakeNumber,
  lastMessage,
  prompts,
  waitFor,
} from "./fake-cursor-agent.mjs";
import { RECOVERY_PENDING, RECOVERY_UNCONFIRMED } from "./process-ownership.mjs";
import { SessionManager } from "./session-manager.mjs";

/**
 * Issue #52: nothing spawns, checks status or restores before the startup sweep of an earlier
 * run's processes has finished, and Continue stays refused while that sweep could not confirm
 * every recorded process gone. The ownership object is faked here; process-ownership.test.mjs
 * covers the real one.
 */

function workdir() {
  return mkdtempSync(join(tmpdir(), "deskpet-recovery-"));
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

/** A controllable stand-in for ProcessOwnership's recovery surface. */
function fakeRecovery({ blocked = false } = {}) {
  let release = () => {};
  const gate = new Promise((resolveGate) => {
    release = resolveGate;
  });
  const recovery = {
    recoverCalls: 0,
    retryCalls: 0,
    blocked,
    done: false,
    retryClears: false,
    recover() {
      recovery.recoverCalls += 1;
      return gate.then(() => {
        recovery.done = true;
        return { unresolved: recovery.blocked ? 1 : 0, unreadable: false };
      });
    },
    async retry() {
      recovery.retryCalls += 1;
      if (recovery.retryClears) recovery.blocked = false;
      return { unresolved: recovery.blocked ? 1 : 0, unreadable: false };
    },
    blockedReason() {
      if (!recovery.done) return RECOVERY_PENDING;
      return recovery.blocked ? RECOVERY_UNCONFIRMED : null;
    },
    release: () => release(),
  };
  return recovery;
}

function setup(root, { agent = createFakeAgent(), recovery = null, store = true } = {}) {
  const conversationStore = store ? new ConversationStore({ directory: join(root, "conversations"), delayMs: 20 }) : null;
  const controller = new DeskPetController({
    timeoutMs: 1500,
    resolveLaunch: () => ({ command: "agent", args: ["acp"], note: "direct-binary" }),
    spawnImpl: () => agent.spawn(),
    generalChatDirectory: join(root, "general-chat"),
    conversationStore,
    processOwnership: recovery,
  });
  return { agent, controller, store: conversationStore };
}

async function firstMessage(controller, agent, text, sessionId, handshakes = 1) {
  const running = controller.sendPrompt(text);
  await handshakeNumber(agent, handshakes);
  await waitFor(() => countMethod(agent, "session/new") >= handshakes, "session/new");
  agent.reply(lastMessage(agent, "session/new").id, { sessionId });
  await waitFor(() => prompts(agent).at(-1) === text, "prompt");
  // Boxed: an async function returning the turn's promise would make the caller wait for the turn.
  return { running };
}

async function savedConversation(root) {
  const recovery = fakeRecovery();
  recovery.release();
  const first = setup(root, { recovery });
  await first.controller.loadHistory();
  const { running } = await firstMessage(first.controller, first.agent, "remember this", "sess-earlier");
  chunk(first.agent, "sess-earlier", "OK");
  first.agent.reply(lastMessage(first.agent, "session/prompt").id, { stopReason: "end_turn" });
  await running;
  const id = first.controller.snapshot().conversation.id;
  await first.controller.shutdown();
  return { id, sessionId: "sess-earlier" };
}

// ---- SessionManager ------------------------------------------------------------------------

test("SessionManager: no adapter is constructed and no lifecycle step runs before the startup sweep finishes", async () => {
  const agent = createFakeAgent();
  const recovery = fakeRecovery();
  const manager = new SessionManager({
    recovery,
    createAdapter: (cwd) => new CursorAdapter({ cwd, spawnImpl: (dir) => agent.spawn(dir), timeoutMs: 1500 }),
  });
  const runtime = new ConversationRuntime();
  assert.throws(() => manager.attach(runtime, workdir()), (error) => error.message === RECOVERY_PENDING && error.unsent === true);
  let ran = false;
  const step = manager.serialize(async () => {
    ran = true;
  });
  const checking = manager.checkStatus(workdir()).catch((error) => error);
  await sleep(30);
  assert.equal(ran, false, "a serialized step waits for the sweep");
  assert.equal(manager.processes.size, 0, "the status probe waits for the sweep");
  assert.equal(agent.spawnCount, 0);
  assert.equal(recovery.recoverCalls, 1, "the sweep runs once, started by the first caller");
  recovery.release();
  await step;
  assert.equal(ran, true);
  await waitFor(() => agent.spawnCount === 1, "probe spawn after the sweep");
  await manager.disposeAll();
  await checking;
});

test("SessionManager: a restore is refused while earlier processes are unconfirmed; a new session is not", async () => {
  const agent = createFakeAgent();
  const recovery = fakeRecovery({ blocked: true });
  recovery.release();
  const manager = new SessionManager({
    recovery,
    createAdapter: (cwd) => new CursorAdapter({ cwd, spawnImpl: (dir) => agent.spawn(dir), timeoutMs: 1500 }),
  });
  await manager.ensureRecovery();
  assert.throws(() => manager.attach(new ConversationRuntime(), workdir(), { restoring: true }), (error) => error.message === RECOVERY_UNCONFIRMED);
  assert.equal(manager.processes.size, 0);
  const runtime = new ConversationRuntime();
  assert.ok(manager.attach(runtime, workdir()), "a new conversation cannot conflict with an old session id");
  await manager.retryRecovery();
  assert.equal(recovery.retryCalls, 1);
  await manager.disposeAll();
});

// ---- Controller ------------------------------------------------------------------------------

test("a first message sent during the startup sweep starts no process until the sweep is done", async () => {
  const root = workdir();
  const recovery = fakeRecovery();
  const { agent, controller } = setup(root, { recovery, store: false });
  try {
    const running = controller.sendPrompt("hello");
    await sleep(40);
    assert.equal(agent.spawnCount, 0, "no session/new, not even initialize, before the sweep");
    recovery.release();
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/new") === 1, "session/new");
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "s1" });
    await waitFor(() => prompts(agent).at(-1) === "hello", "prompt");
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await running;
  } finally {
    recovery.release();
    await controller.shutdown();
  }
});

test("Check again during the startup sweep starts no probe until the sweep is done", async () => {
  const root = workdir();
  const recovery = fakeRecovery();
  const { agent, controller } = setup(root, { recovery, store: false });
  try {
    const checking = controller.refreshStatus();
    await sleep(40);
    assert.equal(agent.spawnCount, 0);
    recovery.release();
    await handshakeNumber(agent, 1);
    const snapshot = await checking;
    assert.equal(snapshot.auth.authenticated, true);
  } finally {
    recovery.release();
    await controller.shutdown();
  }
});

test("Continue during the startup sweep sends no session/load until the sweep is done", async () => {
  const root = workdir();
  const saved = await savedConversation(root);
  const recovery = fakeRecovery();
  const { agent, controller } = setup(root, { recovery });
  try {
    await controller.loadHistory();
    const continuing = controller.continueConversation(saved.id);
    await sleep(40);
    assert.equal(agent.spawnCount, 0);
    assert.equal(countMethod(agent, "session/load"), 0);
    recovery.release();
    await acceptLoad(agent, { sessionId: saved.sessionId });
    await continuing;
    assert.equal(controller.snapshot().conversation.id, saved.id);
  } finally {
    recovery.release();
    await controller.shutdown();
  }
});

test("Continue is refused, before anything starts or ends, while an earlier run's process is unconfirmed", async () => {
  const root = workdir();
  const saved = await savedConversation(root);
  const recovery = fakeRecovery({ blocked: true });
  recovery.release();
  const { agent, controller } = setup(root, { recovery });
  try {
    await controller.loadHistory();
    // A new conversation is still allowed (it cannot load the old session).
    await controller.newConversation();
    const { running } = await firstMessage(controller, agent, "new work", "sess-new");
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await running;
    const current = controller.snapshot().conversation.id;
    const spawned = agent.spawnCount;
    await assert.rejects(() => controller.continueConversation(saved.id), (error) => error.message === RECOVERY_UNCONFIRMED);
    assert.equal(recovery.retryCalls, 1, "the sweep was retried before refusing");
    assert.equal(agent.spawnCount, spawned, "no process started for the refused restore");
    assert.equal(countMethod(agent, "session/load"), 0);
    assert.equal(controller.snapshot().conversation.id, current, "the current conversation was not ended");
    // The saved conversation stays shown read-only, with the reason and Continue still offered.
    const resume = controller.snapshot().viewing?.resume;
    assert.equal(resume?.state, "failed");
    assert.equal(resume?.reason, RECOVERY_UNCONFIRMED);
    assert.equal(resume?.available, true, "Continue can be tried again");
    // Once a retry confirms the old process gone, Continue works. Both conversations use General
    // chat, and one folder has one writer, so the new one ends its session first.
    recovery.retryClears = true;
    await controller.selectConversation(current);
    await endShownSession(controller);
    const continuing = controller.continueConversation(saved.id);
    await acceptLoad(agent, { sessionId: saved.sessionId, handshakes: 2 });
    await continuing;
    assert.equal(controller.snapshot().conversation.id, saved.id);
  } finally {
    await controller.shutdown();
  }
});

test("shutdown during the startup sweep finishes, and nothing spawns afterwards", async () => {
  const root = workdir();
  const recovery = fakeRecovery();
  const { agent, controller } = setup(root, { recovery, store: false });
  const running = controller.sendPrompt("hello").catch((error) => error);
  await sleep(20);
  await controller.shutdown();
  recovery.release();
  const outcome = await running;
  assert.ok(outcome instanceof Error);
  await sleep(30);
  assert.equal(agent.spawnCount, 0);
});

test("the controller starts the sweep when asked and shares it with every later step", async () => {
  const recovery = fakeRecovery();
  const { controller } = setup(workdir(), { recovery, store: false });
  const first = controller.startProcessRecovery();
  const second = controller.startProcessRecovery();
  assert.equal(first, second);
  recovery.release();
  await first;
  assert.equal(recovery.recoverCalls, 1);
  await controller.shutdown();
});
