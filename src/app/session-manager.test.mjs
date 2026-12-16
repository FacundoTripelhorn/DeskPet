import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CursorAdapter } from "../providers/cursor/adapter.mjs";
import { ConversationStore } from "./conversation-store.mjs";
import { DeskPetController } from "./controller.mjs";
import { ConversationRuntime } from "./conversation-runtime.mjs";
import { endThenNew } from "./concurrent-fixture.mjs";
import { INIT_RESULT, createFakeAgent, waitFor } from "./fake-cursor-agent.mjs";
import { MAX_LIVE_SESSIONS, PREVIOUS_STOPPING, SessionManager, capacityMessage } from "./session-manager.mjs";

/** The SessionManager owns every Cursor adapter and the session lifecycle. */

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

test("the limit is two live sessions; only a unit test of the manager may pass another", async () => {
  assert.equal(MAX_LIVE_SESSIONS, 2);
  assert.deepEqual([new SessionManager().maxLiveSessions, new SessionManager({ maxLiveSessions: 3 }).maxLiveSessions], [MAX_LIVE_SESSIONS, 3]);
  assert.throws(() => new SessionManager({ maxLiveSessions: 0 }), /positive integer/);
  assert.throws(() => new SessionManager({ maxLiveSessions: 1.5 }), /positive integer/);
  const app = controllerFor(createFakeAgent());
  const passed = controllerFor(createFakeAgent(), { maxLiveSessions: 1 });
  try {
    assert.equal(app.manager.maxLiveSessions, MAX_LIVE_SESSIONS);
    assert.equal(passed.manager.maxLiveSessions, MAX_LIVE_SESSIONS, "the controller takes no limit option");
  } finally {
    await app.shutdown();
    await passed.shutdown();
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

test("a write-capable session beyond the limit is refused before any process is created", async () => {
  const { agent, manager, constructed } = harness();
  for (let slot = 0; slot < MAX_LIVE_SESSIONS; slot += 1) manager.attach(new ConversationRuntime(), workdir());
  const extra = new ConversationRuntime();
  try {
    assert.throws(() => manager.attach(extra, workdir()), (error) => {
      assert.equal(error.message, capacityMessage(MAX_LIVE_SESSIONS));
      assert.equal(error.unsent, true, "the renderer may put the message back");
      assert.equal(error.capacity, true);
      return true;
    });
    assert.equal(constructed.length, MAX_LIVE_SESSIONS, "no adapter was constructed for the refused start");
    assert.equal(agent.spawnCount, 0);
    assert.equal(extra.adapter, null);
    assert.equal(manager.used, MAX_LIVE_SESSIONS);
    assert.equal(manager.runtimes.has(extra.conversation.id), false);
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
    const [probe] = manager.ownedBy("probe");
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

// ---- Transient status probe (`docs/design.md`, "Sessions"; T15) -------------------------------

test("T15: Check again with nothing live runs a probe that only handshakes and is never reused", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const checking = controller.refreshStatus();
    const probeChild = await nextChild(agent, 0);
    const [probe] = controller.manager.ownedBy("probe");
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
    assert.notEqual(controller.runtime.adapter, controller.manager.ownedBy("probe")[0]);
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

// ---- Release and disposal safety --------------------------------------------------------

const unhandled = [];
process.on("unhandledRejection", (reason) => unhandled.push(reason));

/** A runtime whose adapter finished its handshake, ready to be released. */
async function liveRuntime(manager, agent, cwd = workdir()) {
  const runtime = new ConversationRuntime();
  const before = agent.spawnCount;
  const adapter = manager.attach(runtime, cwd);
  const ready = adapter.getAuthStatus();
  const child = await nextChild(agent, before);
  await handshakeChild(child);
  await ready;
  return { runtime, adapter, child };
}

/** The child ignores stdin EOF, like the real `agent acp` (Q5), until the test lets it exit. */
function holdExit(child) {
  child.stdin.removeAllListeners("finish");
}

function countCalls(target, method) {
  const original = target[method].bind(target);
  let calls = 0;
  target[method] = (...args) => {
    calls += 1;
    return original(...args);
  };
  return () => calls;
}

/** The connection's stop sequence fails `times` times, leaving the process running, then works. */
function failConnectionDispose(adapter, times = 1) {
  const connection = adapter.connection;
  const original = connection.dispose.bind(connection);
  let left = times;
  connection.dispose = () => {
    if (left > 0) {
      left -= 1;
      return Promise.reject(new Error("stop failed"));
    }
    return original();
  };
}

const tick = () => new Promise((resolveTick) => setTimeout(resolveTick, 10));

test("A1: concurrent releases share one operation; the slot stays held until the process exits", async () => {
  const { agent, manager } = harness();
  const { runtime, adapter, child } = await liveRuntime(manager, agent);
  holdExit(child);
  const disposals = countCalls(adapter, "dispose");
  const id = runtime.conversation.id;
  let slotFrees = 0;
  const removeSlot = manager.runtimes.delete.bind(manager.runtimes);
  manager.runtimes.delete = (key) => {
    if (key === id) slotFrees += 1;
    return removeSlot(key);
  };
  const first = manager.release(runtime);
  const second = manager.release(runtime);
  assert.equal(second, first, "the second caller joins the first release");
  await tick();
  assert.equal(disposals(), 1);
  assert.equal(manager.used, 1, "still counted while the process may run");
  assert.ok(manager.processes.has(adapter));
  assert.equal(manager.ownerOf(adapter), runtime);
  assert.equal(child.exited, false);

  child.exit(0);
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(disposals(), 1);
  assert.equal(slotFrees, 1, "the slot is freed exactly once");
  assert.equal(manager.used, 0);
  assert.equal(manager.processes.size, 0);
  await manager.disposeAll();
});

test("A2: while a session of a full set is being released, another session is refused before any spawn", async () => {
  const { agent, manager, constructed } = harness();
  const { runtime, child } = await liveRuntime(manager, agent);
  manager.attach(new ConversationRuntime(), workdir());
  holdExit(child);
  const releasing = manager.release(runtime);
  const other = new ConversationRuntime();
  assert.throws(() => manager.attach(other, workdir()), (error) => {
    assert.equal(error.message, PREVIOUS_STOPPING);
    assert.equal(error.unsent, true);
    assert.equal(error.capacity, true);
    return true;
  });
  assert.equal(constructed.length, MAX_LIVE_SESSIONS, "no adapter was constructed for the refused start");
  assert.equal(other.adapter, null);

  child.exit(0);
  assert.equal(await releasing, true);
  manager.attach(other, workdir());
  assert.equal(constructed.length, MAX_LIVE_SESSIONS + 1);
  assert.equal(manager.runtimes.get(other.conversation.id), other);
  await manager.disposeAll();
});

test("A3: a runtime being released cannot get a new adapter until its old process is gone", async () => {
  const { agent, manager, constructed } = harness();
  const { runtime, adapter, child } = await liveRuntime(manager, agent);
  holdExit(child);
  const releasing = manager.release(runtime);
  assert.throws(() => manager.attach(runtime, workdir()), (error) => error.message === PREVIOUS_STOPPING);
  assert.equal(runtime.adapter, null);
  assert.deepEqual(manager.ownedBy(runtime), [adapter], "only the old, stopping adapter is owned");
  assert.equal(constructed.length, 1);

  child.exit(0);
  await releasing;
  const fresh = manager.attach(runtime, workdir());
  assert.notEqual(fresh, adapter);
  assert.deepEqual(manager.ownedBy(runtime), [fresh], "never two adapters for one runtime");
  assert.equal(manager.used, 1);
  await manager.disposeAll();
});

test("A4: releasing an already released runtime changes nothing", async () => {
  const { agent, manager } = harness();
  const { runtime, adapter } = await liveRuntime(manager, agent);
  assert.equal(await manager.release(runtime), true);
  const disposals = countCalls(adapter, "dispose");
  const connectionStops = countCalls(adapter.connection, "dispose");
  assert.equal(await manager.release(runtime), true);
  assert.equal(await manager.release(runtime), true);
  assert.equal(disposals(), 0);
  assert.equal(connectionStops(), 0);
  assert.equal(manager.used, 0);
  assert.equal(manager.processes.size, 0);
  assert.equal(manager.releasing.size, 0);
  const other = new ConversationRuntime();
  manager.attach(other, workdir());
  assert.equal(manager.used, 1);
  await manager.disposeAll();
});

test("B1: a failed stop keeps the process tracked, owned and holding its slot", async () => {
  const { agent, manager, constructed } = harness();
  const { runtime, adapter, child } = await liveRuntime(manager, agent);
  failConnectionDispose(adapter, 2);
  assert.equal(await manager.release(runtime), false, "not reported as stopped");
  assert.equal(adapter.disposed, true, "CursorAdapter marked itself disposed before the stop failed");
  assert.equal(child.exited, false, "the process is still running");
  assert.ok(manager.processes.has(adapter));
  assert.equal(manager.ownerOf(adapter), runtime);
  assert.match(String(manager.unresolved.get(adapter)?.error?.message), /stop failed/);
  assert.equal(manager.used, 1, "the slot is not freed");
  manager.attach(new ConversationRuntime(), workdir());
  assert.throws(() => manager.attach(new ConversationRuntime(), workdir()), (error) => error.message === PREVIOUS_STOPPING);
  assert.equal(constructed.length, MAX_LIVE_SESSIONS, "the held slot still counts toward the limit");
  // Calling disposeAdapter directly retries through the connection and still does not lie.
  assert.equal(await manager.disposeAdapter(adapter), false);
  assert.ok(manager.processes.has(adapter));
  child.exit(0);
  await tick();
  await manager.disposeAll();
});

test("B2: shutdown after a failed stop retries, stays bounded, and reports the process unresolved", async () => {
  const { agent, manager } = harness();
  const { runtime, adapter, child } = await liveRuntime(manager, agent);
  failConnectionDispose(adapter, 2);
  await manager.release(runtime);
  const connectionStops = countCalls(adapter.connection, "dispose");
  const started = Date.now();
  const result = await manager.disposeAll();
  assert.ok(Date.now() - started < 2_000, "bounded");
  assert.equal(connectionStops(), 1, "one more bounded attempt");
  assert.deepEqual(result, { unresolved: 1 });
  assert.ok(manager.processes.has(adapter), "still accounted for");
  assert.equal(manager.ownerOf(adapter), runtime);
  assert.equal(manager.used, 1);
  child.exit(0);
  await tick();
  assert.equal(manager.processes.size, 0, "its exit, once seen, is recorded");
  assert.equal(manager.used, 0);
});

test("B3: shutdown during a stop joins it instead of starting another, and keeps ownership until exit", async () => {
  const { agent, manager } = harness();
  const { runtime, adapter, child } = await liveRuntime(manager, agent);
  holdExit(child);
  const disposals = countCalls(adapter, "dispose");
  const connectionStops = countCalls(adapter.connection, "dispose");
  const stopping = manager.release(runtime);
  const quitting = manager.disposeAll();
  await tick();
  assert.equal(disposals(), 1);
  assert.equal(connectionStops(), 1);
  assert.ok(manager.processes.has(adapter));
  assert.equal(manager.ownerOf(adapter), runtime);
  assert.equal(manager.used, 1);
  child.exit(0);
  assert.equal(await stopping, true);
  assert.deepEqual(await quitting, { unresolved: 0 });
  assert.equal(disposals(), 1);
  assert.equal(connectionStops(), 1);
  assert.equal(manager.processes.size, 0);
  assert.equal(manager.used, 0);
});

test("B4a: a process whose stop failed is forgotten only once its exit is observed", async () => {
  const { agent, manager } = harness();
  const { runtime, adapter, child } = await liveRuntime(manager, agent);
  failConnectionDispose(adapter, 1);
  assert.equal(await manager.release(runtime), false);
  await tick();
  assert.ok(manager.processes.has(adapter), "no exit yet, so still tracked");
  assert.equal(manager.used, 1);
  child.exit(0);
  await tick();
  assert.equal(manager.processes.has(adapter), false);
  assert.equal(manager.ownerOf(adapter), null);
  assert.equal(manager.unresolved.size, 0);
  assert.equal(manager.used, 0);
  manager.attach(new ConversationRuntime(), workdir());
  await manager.disposeAll();
});

test("B4b: a retry after a failed stop runs the connection's stop sequence and confirms the exit", async () => {
  const { agent, manager } = harness();
  const { runtime, adapter, child } = await liveRuntime(manager, agent);
  failConnectionDispose(adapter, 1);
  assert.equal(await manager.release(runtime), false);
  assert.equal(adapter.disposed, true);
  // adapter.dispose() returns early now; the retry must reach the connection anyway.
  assert.equal(await manager.retryUnresolved(), 0);
  assert.equal(child.exited, true, "the retry really stopped the process");
  assert.equal(manager.processes.size, 0);
  assert.equal(manager.used, 0);
  await manager.disposeAll();
});

test("a process that could not be confirmed stopped blocks the next conversation in its folder until a retry stops it", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const opening = controller.createSession();
    const first = await nextChild(agent, 0);
    await handshakeChild(first);
    await waitFor(() => first.count("session/new") > 0, "session/new");
    first.reply(first.last("session/new").id, { sessionId: "sess-1" });
    await opening;

    // End session stops the process; its stop fails twice (then works).
    failConnectionDispose(controller.runtime.adapter, 2);
    await endThenNew(controller);
    assert.equal(first.exited, false);
    assert.equal(controller.manager.used, 1);

    // The next message in its folder retries the stop, which fails again; that process keeps the lock.
    const refused = await controller.sendPrompt("Too soon").then(() => null, (error) => error);
    assert.deepEqual([refused?.workspace, refused?.unsent], [true, true]);
    assert.equal(agent.spawnCount, 1, "no second process while the first may be alive");
    assert.equal(controller.snapshot().error, refused.message);
    assert.equal(controller.snapshot().messages.length, 0, "the message was put back");

    // The next attempt's retry works: the old process exits, then the new session starts.
    const sending = controller.sendPrompt("Now");
    const second = await nextChild(agent, 1);
    assert.equal(first.exited, true);
    await handshakeChild(second);
    await waitFor(() => second.count("session/new") > 0, "session/new 2");
    second.reply(second.last("session/new").id, { sessionId: "sess-2" });
    await waitFor(() => second.count("session/prompt") > 0, "prompt");
    second.reply(second.last("session/prompt").id, { stopReason: "end_turn" });
    const sent = await sending;
    assert.equal(sent.sessions[0].providerSessionId, "sess-2");
    assert.deepEqual([...controller.manager.processes], [controller.runtime.adapter]);
  } finally {
    await controller.shutdown();
  }
});

test("History can remove a conversation after its process exited and a new one started", async () => {
  const root = workdir();
  const store = new ConversationStore({ directory: join(root, "conversations"), delayMs: 0 });
  const agent = createFakeAgent();
  const controller = controllerFor(agent, {
    conversationStore: store,
    generalChatDirectory: join(root, "general-chat"),
  });
  try {
    const opening = controller.createSession();
    const child = await nextChild(agent, 0);
    await handshakeChild(child);
    await waitFor(() => child.count("session/new") > 0, "session/new");
    child.reply(child.last("session/new").id, { sessionId: "sess-old" });
    await opening;
    const oldId = controller.snapshot().conversation.id;
    const sending = controller.sendPrompt("Remember this");
    await waitFor(() => child.count("session/prompt") > 0, "prompt");
    child.notify("session/update", {
      sessionId: "sess-old",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Unread reply" } },
    });
    child.reply(child.last("session/prompt").id, { stopReason: "end_turn" });
    await sending;
    assert.equal(store.has(oldId), true);
    child.exit(0);
    await waitFor(() => controller.disconnectedRuntimes.some((runtime) => runtime.conversation.id === oldId), "disconnected");
    await controller.newConversation();
    assert.notEqual(controller.snapshot().conversation.id, oldId);
    assert.equal(controller.unreadSummary().conversations.some((row) => row.id === oldId), true);
    await controller.deleteConversation(oldId);
    assert.equal(store.has(oldId), false);
    assert.equal(controller.disconnectedRuntimes.some((runtime) => runtime.conversation.id === oldId), false);
  } finally {
    await controller.shutdown();
  }
});

test("no lifecycle path left an unhandled rejection", async () => {
  await tick();
  assert.deepEqual(unhandled.map((reason) => String(reason?.message ?? reason)), []);
});
