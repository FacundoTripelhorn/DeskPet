import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CursorAdapter } from "../providers/cursor/adapter.mjs";
import { DeskPetController } from "./controller.mjs";
import { ConversationRuntime } from "./conversation-runtime.mjs";
import { INIT_RESULT, createFakeAgent, waitFor } from "./fake-cursor-agent.mjs";
import { CAPACITY_REACHED, MAX_LIVE_SESSIONS, SessionManager } from "./session-manager.mjs";

/** Issue #30 PR 3: the SessionManager owns every Cursor adapter and the session lifecycle. */

function workdir() {
  return mkdtempSync(join(tmpdir(), "deskpet-manager-"));
}

function harness({ maxLiveSessions } = {}) {
  const agent = createFakeAgent();
  const constructed = [];
  const manager = new SessionManager({
    maxLiveSessions,
    createAdapter: (cwd) => {
      const adapter = new CursorAdapter({ cwd, spawnImpl: (dir) => agent.spawn(dir), timeoutMs: 1500 });
      constructed.push(adapter);
      return adapter;
    },
  });
  return { agent, manager, constructed };
}

async function nextChild(agent, before) {
  await waitFor(() => agent.spawnCount > before, "spawn");
  return agent.children[before];
}

async function handshakeChild(child, { login = true } = {}) {
  await waitFor(() => child.count("initialize") > 0, "initialize");
  child.reply(child.last("initialize").id, INIT_RESULT);
  await waitFor(() => child.count("authenticate") > 0, "authenticate");
  if (login) child.reply(child.last("authenticate").id, {});
  else child.fail(child.last("authenticate").id, { code: -32000, message: "not logged in" });
}

function controllerFor(agent, overrides = {}) {
  return new DeskPetController({
    timeoutMs: 1500,
    resolveLaunch: () => ({ command: "agent", args: ["acp"], note: "direct-binary" }),
    spawnImpl: (cwd) => agent.spawn(cwd),
    generalChatDirectory: workdir(),
    ...overrides,
  });
}

// ---- SessionManager ------------------------------------------------------------------------

test("the shipped limit is one live session, and the controller cannot be configured past it", async () => {
  assert.equal(MAX_LIVE_SESSIONS, 1);
  assert.equal(new SessionManager().maxLiveSessions, 1);
  assert.throws(() => new SessionManager({ maxLiveSessions: 0 }), /positive integer/);
  assert.throws(() => new SessionManager({ maxLiveSessions: 1.5 }), /positive integer/);
  const controller = controllerFor(createFakeAgent(), { maxLiveSessions: 2 });
  try {
    assert.equal(controller.manager.maxLiveSessions, 1);
  } finally {
    await controller.shutdown();
  }
});

test("attach registers the runtime by conversation id and records the manager as the adapter's creator", async () => {
  const { manager, constructed } = harness();
  const runtime = new ConversationRuntime();
  const adapter = manager.attach(runtime, workdir());
  try {
    assert.equal(constructed.length, 1);
    assert.equal(runtime.adapter, adapter);
    assert.equal(manager.runtimes.get(runtime.conversation.id), runtime);
    assert.equal(manager.used, 1);
    assert.ok(manager.processes.has(adapter));
    assert.equal(manager.ownerOf(adapter), runtime);
    assert.equal(runtime.lifecycle, "connecting");
    // One conversation id maps to at most one runtime.
    const twin = new ConversationRuntime({ conversation: { ...runtime.conversation } });
    assert.throws(() => manager.attach(twin, workdir()), /already has a Cursor session/);
  } finally {
    await manager.disposeAll();
  }
});

test("a second write-capable session is refused before any process is created", async () => {
  const { agent, manager, constructed } = harness();
  const first = new ConversationRuntime();
  manager.attach(first, workdir());
  const second = new ConversationRuntime();
  try {
    assert.throws(() => manager.attach(second, workdir()), (error) => {
      assert.equal(error.message, CAPACITY_REACHED);
      assert.equal(error.unsent, true, "the renderer may put the message back");
      assert.equal(error.capacity, true);
      return true;
    });
    assert.equal(constructed.length, 1, "no adapter was constructed for the refused start");
    assert.equal(agent.spawnCount, 0);
    assert.equal(second.adapter, null);
    assert.equal(manager.used, 1);
    assert.equal(manager.runtimes.has(second.conversation.id), false);
  } finally {
    await manager.disposeAll();
  }
});

test("the slot is freed only after the process is gone, and then the next start may proceed", async () => {
  const { agent, manager } = harness();
  const first = new ConversationRuntime();
  const adapter = manager.attach(first, workdir());
  const ready = adapter.getAuthStatus();
  const child = await nextChild(agent, 0);
  await handshakeChild(child);
  await ready;
  const releasing = manager.release(first);
  assert.equal(manager.used, 1, "still counted while dispose runs");
  await releasing;
  assert.equal(child.exited, true);
  assert.equal(manager.used, 0);
  const second = new ConversationRuntime();
  manager.attach(second, workdir());
  assert.equal(manager.used, 1);
  await manager.disposeAll();
});

test("every adapter is in the process registry until it is disposed, including the probe", async () => {
  const { agent, manager } = harness();
  const runtime = new ConversationRuntime();
  const adapter = manager.attach(runtime, workdir());
  const checking = manager.checkStatus(workdir());
  try {
    assert.equal(manager.processes.size, 2);
    const probe = manager.probe.adapter;
    assert.ok(manager.processes.has(adapter));
    assert.ok(manager.processes.has(probe));
    assert.equal(manager.ownerOf(probe), "probe");
    assert.equal(manager.used, 1, "the probe holds no session slot");
    const probeChild = await nextChild(agent, 0);
    await handshakeChild(probeChild);
    assert.equal((await checking).authenticated, true);
    assert.equal(manager.probe, null);
    assert.equal(manager.processes.has(probe), false);
    assert.equal(probe.disposed, true);
    assert.ok(manager.processes.has(adapter));
  } finally {
    await manager.disposeAll();
  }
});

test("a start that fails during setup leaves no process and no slot behind", async () => {
  const { agent, manager } = harness();
  const runtime = new ConversationRuntime();
  const adapter = manager.attach(runtime, workdir());
  const ready = adapter.getAuthStatus().catch((error) => error);
  const child = await nextChild(agent, 0);
  await waitFor(() => child.count("initialize") > 0, "initialize");
  child.exit(1);
  const failure = await ready;
  assert.ok(failure instanceof Error, "the handshake failed");
  await manager.release(runtime);
  assert.equal(manager.processes.size, 0);
  assert.equal(manager.used, 0);
  assert.equal(runtime.adapter, null);
  assert.equal(runtime.lifecycle, "draft", "a failed start goes back to a draft");
  await manager.disposeAll();
});

test("a failed restore releases its runtime and process", async () => {
  const { agent, manager } = harness();
  const runtime = new ConversationRuntime();
  const cwd = workdir();
  const adapter = manager.attach(runtime, cwd, { restoring: true });
  assert.equal(runtime.lifecycle, "restoring");
  const loading = adapter.resumeSession({ cwd, sessionId: "sess-gone" }).catch((error) => error);
  const child = await nextChild(agent, 0);
  await handshakeChild(child);
  await waitFor(() => child.count("session/load") > 0, "session/load");
  child.fail(child.last("session/load").id, { code: -32002, message: "Session not found" });
  assert.ok((await loading) instanceof Error);
  await manager.release(runtime);
  assert.equal(child.exited, true);
  assert.equal(manager.processes.size, 0);
  assert.equal(manager.used, 0);
  assert.equal(runtime.lifecycle, "released");
  await manager.disposeAll();
});

test("releasing during initialization ends the handshake and frees everything", async () => {
  const { agent, manager } = harness();
  const runtime = new ConversationRuntime();
  const adapter = manager.attach(runtime, workdir());
  const ready = adapter.getAuthStatus().then(() => "ready", (error) => error);
  const child = await nextChild(agent, 0);
  await waitFor(() => child.count("initialize") > 0, "initialize");
  await manager.release(runtime);
  assert.ok((await ready) instanceof Error, "the pending handshake does not hang");
  assert.equal(child.exited, true);
  assert.equal(adapter.disposed, true);
  assert.equal(manager.processes.size, 0);
  assert.equal(manager.used, 0);
  await manager.disposeAll();
});

test("shutdown with a running turn stops the process and the runtime sees the disconnect", async () => {
  const { agent, manager } = harness();
  const runtime = new ConversationRuntime();
  const cwd = workdir();
  const adapter = manager.attach(runtime, cwd);
  const ready = adapter.getAuthStatus();
  const child = await nextChild(agent, 0);
  await handshakeChild(child);
  await ready;
  const creating = adapter.createSession({ cwd });
  await waitFor(() => child.count("session/new") > 0, "session/new");
  child.reply(child.last("session/new").id, { sessionId: "sess-1" });
  await creating;
  runtime.markSessionStarted({ providerSessionId: "sess-1", cwd, context: { kind: "general", cwd, label: "General chat" } });
  const turn = runtime.submitPrompt(runtime.activeSession(), "Long task", null).catch((error) => error);
  await waitFor(() => child.count("session/prompt") === 1, "prompt");
  assert.equal(runtime.phase, "working");
  await manager.disposeAll();
  assert.ok((await turn) instanceof Error, "the turn settles instead of hanging");
  assert.equal(child.exited, true);
  assert.equal(manager.processes.size, 0);
  assert.equal(manager.used, 0);
  assert.equal(runtime.activeSession(), null);
  assert.equal(runtime.phase, "disconnected");
  assert.throws(() => manager.attach(new ConversationRuntime(), cwd), /shutting down/);
  await assert.rejects(manager.checkStatus(cwd), /shutting down/);
});

test("cleanup is idempotent and concurrent callers share one disposal", async () => {
  const { agent, manager } = harness();
  const runtime = new ConversationRuntime();
  const adapter = manager.attach(runtime, workdir());
  const ready = adapter.getAuthStatus();
  const child = await nextChild(agent, 0);
  await handshakeChild(child);
  await ready;
  let disposals = 0;
  const original = adapter.dispose.bind(adapter);
  adapter.dispose = () => {
    disposals += 1;
    return original();
  };
  await Promise.all([manager.disposeAdapter(adapter), manager.disposeAdapter(adapter), manager.disposeAll()]);
  assert.equal(disposals, 1);
  assert.equal(child.exited, true);
  await manager.release(runtime);
  await manager.disposeAll();
  assert.equal(manager.processes.size, 0);
  assert.equal(manager.used, 0);
});

test("an adapter missing from the runtime registry is still stopped at shutdown", async () => {
  const { agent, manager } = harness();
  const runtime = new ConversationRuntime();
  const adapter = manager.attach(runtime, workdir());
  const ready = adapter.getAuthStatus();
  const child = await nextChild(agent, 0);
  await handshakeChild(child);
  await ready;
  // A bookkeeping gap: the runtime entry is gone, but the process is not.
  manager.runtimes.clear();
  await manager.disposeAll();
  assert.equal(adapter.disposed, true);
  assert.equal(child.exited, true);
  assert.equal(manager.processes.size, 0);
});

test("lifecycle steps run one at a time, in the order they were requested", async () => {
  const manager = new SessionManager();
  const order = [];
  let release = () => {};
  const gate = new Promise((resolveGate) => {
    release = resolveGate;
  });
  const first = manager.serialize(async () => {
    order.push("first:start");
    await gate;
    order.push("first:end");
  });
  const second = manager.serialize(async () => {
    order.push("second");
  });
  await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  assert.deepEqual(order, ["first:start"]);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(order, ["first:start", "first:end", "second"]);
  // A failing step does not block the next one.
  await assert.rejects(manager.serialize(async () => {
    throw new Error("boom");
  }), /boom/);
  assert.equal(await manager.serialize(async () => "after"), "after");
});

// ---- Transient status probe (architecture §6.3, T15) ------------------------------------------

test("T15: Check again with nothing live runs a probe that only handshakes and is never reused", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const checking = controller.refreshStatus();
    const probeChild = await nextChild(agent, 0);
    const probe = controller.manager.probe.adapter;
    assert.equal(controller.manager.ownerOf(probe), "probe");
    assert.equal(controller.runtime.adapter, null, "the probe is never the conversation's adapter");
    await handshakeChild(probeChild);
    const checked = await checking;
    assert.equal(checked.auth.authenticated, true);
    assert.equal(checked.error, null);
    assert.equal(probeChild.exited, true, "the probe is disposed after its handshake");
    assert.equal(controller.manager.probe, null);
    assert.equal(controller.manager.processes.size, 0);
    assert.deepEqual(probeChild.messages.filter((message) => message.method).map((message) => message.method), ["initialize", "authenticate"]);

    // The next message starts its own process; it does not adopt the probe.
    const sending = controller.sendPrompt("Hello");
    const sessionChild = await nextChild(agent, 1);
    await handshakeChild(sessionChild);
    await waitFor(() => sessionChild.count("session/new") > 0, "session/new");
    sessionChild.reply(sessionChild.last("session/new").id, { sessionId: "sess-1" });
    await waitFor(() => sessionChild.count("session/prompt") > 0, "prompt");
    sessionChild.reply(sessionChild.last("session/prompt").id, { stopReason: "end_turn" });
    const sent = await sending;
    assert.equal(sent.sessions[0].providerSessionId, "sess-1");
    assert.equal(agent.spawnCount, 2);
    assert.equal(probeChild.count("session/new"), 0);
    assert.equal(probeChild.count("session/prompt"), 0);
    assert.equal(controller.manager.ownerOf(controller.runtime.adapter), controller.runtime);
  } finally {
    await controller.shutdown();
  }
});

test("T15: overlapping checks share one probe process", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const first = controller.refreshStatus();
    const second = controller.refreshStatus();
    const probeChild = await nextChild(agent, 0);
    await handshakeChild(probeChild);
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.auth.authenticated, true);
    assert.equal(b.auth.authenticated, true);
    assert.equal(agent.spawnCount, 1);
    assert.equal(controller.manager.processes.size, 0);
  } finally {
    await controller.shutdown();
  }
});

test("T15: a message sent during a check starts its own process; the probe never gets a session", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const checking = controller.refreshStatus();
    const probeChild = await nextChild(agent, 0);
    await waitFor(() => probeChild.count("initialize") > 0, "probe initialize");

    const sending = controller.sendPrompt("While checking");
    const sessionChild = await nextChild(agent, 1);
    assert.ok(controller.manager.processes.size <= controller.manager.maxLiveSessions + 1, "process ceiling: limit + the probe");
    assert.notEqual(controller.runtime.adapter, controller.manager.probe?.adapter);
    await handshakeChild(sessionChild);
    await waitFor(() => sessionChild.count("session/new") > 0, "session/new");
    sessionChild.reply(sessionChild.last("session/new").id, { sessionId: "sess-1" });
    await waitFor(() => sessionChild.count("session/prompt") > 0, "prompt");
    sessionChild.reply(sessionChild.last("session/prompt").id, { stopReason: "end_turn" });
    await sending;

    // The probe finishes on its own and is disposed independently.
    await handshakeChild(probeChild);
    await checking;
    assert.equal(probeChild.exited, true);
    assert.equal(sessionChild.exited, false, "the conversation's process keeps running");
    assert.equal(probeChild.count("session/new"), 0);
    assert.equal(controller.snapshot().sessions[0].active, true);
    assert.deepEqual([...controller.manager.processes], [controller.runtime.adapter]);
  } finally {
    await controller.shutdown();
  }
});

test("T15: a slow probe cannot overwrite the login a newer handshake reported", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const checking = controller.refreshStatus();
    const probeChild = await nextChild(agent, 0);
    await waitFor(() => probeChild.count("initialize") > 0, "probe initialize");

    const sending = controller.sendPrompt("Signed in now");
    const sessionChild = await nextChild(agent, 1);
    await handshakeChild(sessionChild);
    await waitFor(() => sessionChild.count("session/new") > 0, "session/new");
    assert.equal(controller.snapshot().auth.authenticated, true);

    // The probe started first and answers last, saying "not logged in": it is stale.
    await handshakeChild(probeChild, { login: false });
    const checked = await checking;
    assert.equal(checked.auth.authenticated, true);
    assert.equal(checked.error, null);

    sessionChild.reply(sessionChild.last("session/new").id, { sessionId: "sess-1" });
    await waitFor(() => sessionChild.count("session/prompt") > 0, "prompt");
    sessionChild.reply(sessionChild.last("session/prompt").id, { stopReason: "end_turn" });
    const sent = await sending;
    assert.equal(sent.auth.authenticated, true);
    assert.equal(sent.sessions[0].active, true);
  } finally {
    await controller.shutdown();
  }
});

test("T15: a probe that fails changes only the status line, and the next check starts a fresh probe", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const checking = controller.refreshStatus();
    const probeChild = await nextChild(agent, 0);
    await waitFor(() => probeChild.count("initialize") > 0, "probe initialize");
    probeChild.exit(1);
    const failed = await checking;
    assert.equal(failed.auth.authenticated, false);
    assert.equal(failed.auth.reasonCode, "connection-failed");
    assert.equal(failed.errorKind, "status");
    assert.equal(failed.messages.length, 0);
    assert.equal(failed.sessions.length, 0);
    assert.equal(controller.runtime.adapter, null);
    assert.equal(controller.manager.processes.size, 0);

    const again = controller.refreshStatus();
    const secondProbe = await nextChild(agent, 1);
    await handshakeChild(secondProbe);
    const ok = await again;
    assert.equal(ok.auth.authenticated, true);
    assert.equal(ok.error, null);
    assert.equal(agent.spawnCount, 2);
  } finally {
    await controller.shutdown();
  }
});

test("T15: shutdown during a check disposes the probe and the check reports the shutdown", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const checking = controller.refreshStatus().then(() => null, (error) => error);
  const probeChild = await nextChild(agent, 0);
  await waitFor(() => probeChild.count("initialize") > 0, "probe initialize");
  await controller.shutdown();
  const result = await checking;
  assert.match(String(result?.message), /shutting down/);
  assert.equal(probeChild.exited, true);
  assert.equal(controller.manager.processes.size, 0);
  assert.equal(controller.manager.probe, null);
  await assert.rejects(controller.refreshStatus(), /shutting down/);
});

test("T15: with a live session or a session starting, Check again starts no process", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const starting = controller.createSession();
    const sessionChild = await nextChild(agent, 0);
    // A session that is still being set up reads login itself.
    await controller.refreshStatus();
    assert.equal(agent.spawnCount, 1);
    await handshakeChild(sessionChild);
    await waitFor(() => sessionChild.count("session/new") > 0, "session/new");
    sessionChild.reply(sessionChild.last("session/new").id, { sessionId: "sess-1" });
    await starting;
    // A live session reports its cached login.
    const checked = await controller.refreshStatus();
    assert.equal(checked.auth.authenticated, true);
    assert.equal(agent.spawnCount, 1);
    assert.equal(sessionChild.count("initialize"), 1);
    assert.equal(controller.manager.probe, null);
  } finally {
    await controller.shutdown();
  }
});
