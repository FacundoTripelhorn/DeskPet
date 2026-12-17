import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { CONVERSATION_ENDED, DIAGNOSTIC, DeskPetController } from "./controller.mjs";
import { dispatchIpc } from "./ipc.mjs";
import { speechPreviewText } from "./messages.mjs";
import { appendAssistantDelta, finishAssistant } from "./runtime-messages.mjs";
import { redactTranscript } from "./text.mjs";

const INIT_RESULT = {
  protocolVersion: 1,
  agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
  authMethods: [{ id: "cursor_login", name: "Cursor Login" }],
};

const PERMISSION_OPTIONS = [
  { optionId: "allow-once", kind: "allow_once" },
  { optionId: "allow-always", kind: "allow_always" },
  { optionId: "reject-once", kind: "reject_once" },
];

function createFakeAgent() {
  const messages = [];
  const children = [];
  let active = null;

  function finishChild(child, code, signal) {
    if (child.exited) return;
    child.exited = true;
    child.emit("exit", code, signal);
  }

  function createChild() {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.killed = false;
    child.exited = false;
    child.kill = (signal = "SIGTERM") => {
      child.killed = true;
      child.killSignal = signal;
      finishChild(child, null, signal);
    };
    child.stdin.on("finish", () => finishChild(child, 0, null));
    let buffer = "";
    child.stdin.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.trim()) messages.push(JSON.parse(line));
        newline = buffer.indexOf("\n");
      }
    });
    return child;
  }

  return {
    messages,
    get spawnCount() {
      return children.length;
    },
    get child() {
      return active;
    },
    spawn() {
      active = createChild();
      children.push(active);
      return active;
    },
    reply(id, result) {
      active.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
    },
    notify(method, params) {
      active.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    },
    request(id, method, params) {
      active.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    },
    exit(code = 1, signal = null) {
      finishChild(active, code, signal);
    },
    fail(id, error) {
      active.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error })}\n`);
    },
  };
}

function lastMessage(agent, method) {
  return agent.messages.filter((message) => message.method === method).at(-1);
}

function countMethod(agent, method) {
  return agent.messages.filter((message) => message.method === method).length;
}

function waitFor(predicate) {
  if (predicate()) return Promise.resolve();
  return new Promise((resolveWait, rejectWait) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolveWait();
      } else if (Date.now() - started > 2000) {
        clearInterval(timer);
        rejectWait(new Error("timed out waiting for controller fixture"));
      }
    }, 10);
  });
}

function assistantText(snapshot) {
  return snapshot.messages.filter((message) => message.role === "assistant").map((message) => message.content).join("");
}

function userDataGeneralChat() {
  return join(mkdtempSync(join(tmpdir(), "deskpet-userdata-")), "general-chat");
}

function controllerFor(agent, overrides = {}) {
  return new DeskPetController({
    timeoutMs: 1500,
    resolveLaunch: () => ({ command: "agent", args: ["acp"], note: "direct-binary" }),
    spawnImpl: () => agent.spawn(),
    generalChatDirectory: userDataGeneralChat(),
    ...overrides,
  });
}

async function handshake(agent, { terminal = false } = {}) {
  await waitFor(() => countMethod(agent, "initialize") > 0);
  const authMethods = terminal
    ? [{ id: "cursor_login", name: "Cursor Login", type: "terminal" }]
    : INIT_RESULT.authMethods;
  agent.reply(lastMessage(agent, "initialize").id, { ...INIT_RESULT, authMethods });
  if (terminal) return;
  await waitFor(() => countMethod(agent, "authenticate") > 0);
  agent.reply(lastMessage(agent, "authenticate").id, {});
}

async function openSession(controller, agent, directory) {
  controller.setProjectDirectory(directory);
  const pending = controller.createSession();
  await handshake(agent);
  await waitFor(() => countMethod(agent, "session/new") > 0);
  agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
  return pending;
}

test("create and cancel a Cursor turn through the app controller", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const directory = mkdtempSync(join(tmpdir(), "deskpet-session-"));
  const seen = [];
  controller.subscribe((snapshot) => seen.push(snapshot.pet));
  try {
    const created = await openSession(controller, agent, directory);
    assert.equal(created.phase, "idle");
    assert.equal(created.pet, "idle");
    assert.equal(created.sessions.length, 1);
    assert.equal(created.activeSessionId, created.sessions[0].deskpetSessionId);
    assert.equal(controller.runtime.adapter.sessionId, "sess-1");

    const running = controller.sendPrompt("Say hello");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello" } },
    });
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: " there" } },
    });
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "read-1",
        kind: "read",
        title: "Read README.md",
        status: "in_progress",
        rawInput: { path: "README.md" },
      },
    });
    await waitFor(() => assistantText(controller.snapshot()) === "Hello there");
    assert.equal(controller.snapshot().messages.filter((message) => message.role === "assistant").length, 1);
    assert.equal(controller.snapshot().activity, "Reading files");
    assert.equal(controller.snapshot().pet, "working");
    assert.equal(controller.snapshot().phase, "working");
    assert.equal(controller.snapshot().tools[0].title, "Read README.md");
    const reply = controller.snapshot().messages.find((item) => item.role === "assistant");
    assert.deepEqual(reply.steps, [{ id: "read-1", title: "Read README.md", kind: "read", status: "in_progress" }]);
    assert.equal(JSON.stringify(controller.snapshot()).includes("rawInput"), false);

    // Real Cursor ACP sends status-only updates without title or kind.
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "tool_call_update", toolCallId: "read-1", status: "completed" },
    });
    await waitFor(() => controller.snapshot().tools[0]?.status === "completed");
    assert.equal(controller.snapshot().tools[0].title, "Read README.md");
    assert.equal(controller.snapshot().tools[0].kind, "read");
    assert.deepEqual(controller.snapshot().messages.find((item) => item.role === "assistant").steps, [
      { id: "read-1", title: "Read README.md", kind: "read", status: "completed" },
    ]);

    const queued = await controller.sendPrompt("Second, later");
    assert.equal(queued.queued, 1);
    assert.match(queued.queueNote, /steering is not available/);
    assert.equal(countMethod(agent, "session/prompt"), 1);

    controller.cancel();
    assert.equal(lastMessage(agent, "session/cancel").params.sessionId, "sess-1");
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "cancelled" });
    const finished = await running;
    assert.equal(finished.phase, "cancelled");
    assert.equal(finished.pet, "idle");
    assert.match(finished.queueNote, /discarded/);
    assert.equal(countMethod(agent, "session/prompt"), 1);
    assert.equal(seen.includes("working"), true);
  } finally {
    await controller.shutdown();
  }
});

test("a rejected permission is shown and never approved", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const directory = mkdtempSync(join(tmpdir(), "deskpet-perm-"));
  const pets = [];
  controller.subscribe((snapshot) => pets.push(snapshot.pet));
  try {
    await openSession(controller, agent, directory);
    const running = controller.sendPrompt("Check status");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    agent.request(7, "session/request_permission", {
      sessionId: "sess-1",
      toolCall: { toolCallId: "shell-1", kind: "execute", title: "`git status --short`" },
      options: PERMISSION_OPTIONS,
    });
    await waitFor(() => controller.snapshot().permissions.length === 1);
    const notice = controller.snapshot().permissions[0];
    assert.equal(notice.decision, "reject");
    assert.equal(notice.title, "`git status --short`");
    // No tool call described this command exactly, so nobody is asked; the notice
    // says why. It still never approves, and still says the folder is no boundary.
    assert.match(notice.explanation, /^DeskPet rejected this without asking: DeskPet couldn't see exactly what it was\./);
    assert.match(notice.explanation, /not a confinement boundary/);
    assert.equal(pets.includes("waiting"), true);
    const denied = agent.messages.find((message) => message.id === 7 && message.result);
    assert.equal(denied.result.outcome.optionId, "reject-once");
    assert.equal(agent.messages.some((message) => message.result?.outcome?.optionId === "allow-always"), false);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const done = await running;
    assert.equal(done.phase, "completed");
    assert.equal(done.pet, "completed");
  } finally {
    await controller.shutdown();
  }
});

test("missing Cursor CLI blocks session creation and does not spawn", async () => {
  let spawned = false;
  const controller = new DeskPetController({
    resolveLaunch: () => {
      throw new Error("Cursor CLI `agent` was not found on PATH. Official install: https://cursor.com/docs/cli/installation");
    },
    spawnImpl: () => {
      spawned = true;
      throw new Error("should not spawn");
    },
  });
  const directory = mkdtempSync(join(tmpdir(), "deskpet-cli-"));
  await controller.setProjectDirectory(directory);
  await assert.rejects(controller.createSession(), /not found on PATH/);
  const snapshot = controller.snapshot();
  assert.equal(snapshot.cli.available, false);
  assert.equal(snapshot.auth.reasonCode, "cli-missing");
  assert.equal(snapshot.sessions.length, 0);
  assert.equal(spawned, false);
});

test("missing Cursor auth blocks session creation", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const directory = mkdtempSync(join(tmpdir(), "deskpet-auth-"));
  await controller.setProjectDirectory(directory);
  const pending = controller.createSession();
  await waitFor(() => countMethod(agent, "initialize") > 0);
  agent.reply(lastMessage(agent, "initialize").id, INIT_RESULT);
  await waitFor(() => countMethod(agent, "authenticate") > 0);
  agent.fail(lastMessage(agent, "authenticate").id, { message: "not logged in" });
  await assert.rejects(pending, /not logged in|agent login/);
  assert.equal(controller.snapshot().auth.authenticated, false);
  assert.equal(countMethod(agent, "session/new"), 0);
  await controller.shutdown();
});

test("terminal login is reported instead of calling authenticate", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const directory = mkdtempSync(join(tmpdir(), "deskpet-term-"));
  await controller.setProjectDirectory(directory);
  const pending = controller.createSession();
  await handshake(agent, { terminal: true });
  await assert.rejects(pending, /agent login/);
  assert.equal(countMethod(agent, "authenticate"), 0);
  assert.equal(countMethod(agent, "session/new"), 0);
  assert.equal(controller.snapshot().auth.reasonCode, "terminal-login-required");
  await controller.shutdown();
});

test("a Cursor process crash disconnects the UI and does not spawn a replacement", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const directory = mkdtempSync(join(tmpdir(), "deskpet-crash-"));
  try {
    await openSession(controller, agent, directory);
    const running = controller.sendPrompt("Keep going");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    agent.exit(1, null);
    // Cursor's own exit text stays out of the panel; DeskPet says what happened.
    await assert.rejects(running, (error) => error.message === DIAGNOSTIC.disconnected);
    await waitFor(() => controller.snapshot().phase === "disconnected");
    const snapshot = controller.snapshot();
    assert.equal(snapshot.pet, "disconnected");
    assert.equal(snapshot.phase, "disconnected");
    assert.equal(snapshot.sessions[0].active, false);
    assert.equal(agent.spawnCount, 1);
    assert.equal(controller.runtime.adapter.disposed, false);
    assert.equal(controller.runtime.adapter.disconnected, true);
  } finally {
    await controller.shutdown();
  }
});

test("closing the panel does not drop the in-memory session", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const directory = mkdtempSync(join(tmpdir(), "deskpet-panel-"));
  try {
    await openSession(controller, agent, directory);
    controller.setPanelOpen(true);
    const running = controller.sendPrompt("Still here");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Working" } },
    });
    await waitFor(() => assistantText(controller.snapshot()) === "Working");
    const beforeClose = controller.snapshot().messages.map((message) => message.id);
    controller.setPanelOpen(false);
    const snapshot = controller.snapshot();
    assert.equal(snapshot.panelOpen, false);
    assert.equal(assistantText(snapshot), "Working");
    assert.deepEqual(snapshot.messages.map((message) => message.id), beforeClose);
    assert.equal(snapshot.sessions[0].active, true);
    assert.equal(snapshot.phase, "working");
    assert.equal(controller.runtime.adapter.disposed, false);
    assert.equal(controller.runtime.adapter.sessionId, "sess-1");
    assert.equal(countMethod(agent, "session/cancel"), 0);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    assert.equal((await running).phase, "completed");
    assert.equal(controller.runtime.adapter.sessionId, "sess-1");
  } finally {
    await controller.shutdown();
  }
});

test("a disconnected renderer does not kill the Cursor session", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const directory = mkdtempSync(join(tmpdir(), "deskpet-ui-"));
  try {
    await openSession(controller, agent, directory);
    const unsubscribe = controller.subscribe(() => {
      throw new Error("renderer crashed");
    });
    const running = controller.sendPrompt("Continue");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    unsubscribe();
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Still live" } },
    });
    await waitFor(() => assistantText(controller.snapshot()) === "Still live");
    assert.equal(controller.runtime.adapter.disposed, false);
    assert.equal(controller.snapshot().sessions[0].active, true);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await running;
  } finally {
    await controller.shutdown();
  }
});

test("shutdown disposes the Cursor process and marks the session inactive", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const directory = mkdtempSync(join(tmpdir(), "deskpet-quit-"));
  await openSession(controller, agent, directory);
  const snapshot = await controller.shutdown();
  assert.equal(controller.runtime.adapter.disposed, true);
  assert.equal(snapshot.sessions[0].active, false);
  assert.equal(snapshot.phase, "disconnected");
  assert.equal(agent.child.exited, true);
  await assert.rejects(controller.createSession(), /shutting down/);
});

test("a second session is refused while one is active", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const directory = mkdtempSync(join(tmpdir(), "deskpet-one-"));
  try {
    await openSession(controller, agent, directory);
    await assert.rejects(controller.createSession(), /already open/);
    assert.equal(agent.spawnCount, 1);
    assert.equal(countMethod(agent, "session/new"), 1);
  } finally {
    await controller.shutdown();
  }
});

test("a successful status retry clears the previous status error", async () => {
  const agent = createFakeAgent();
  let failSpawn = true;
  const controller = new DeskPetController({
    timeoutMs: 1500,
    resolveLaunch: () => ({ command: "agent", args: ["acp"], note: "direct-binary" }),
    spawnImpl: () => {
      if (failSpawn) throw new Error("cursor status failed");
      return agent.spawn();
    },
    generalChatDirectory: userDataGeneralChat(),
  });
  try {
    const failed = await controller.refreshStatus();
    assert.equal(failed.auth.authenticated, false);
    // Cursor could not be reached, which is not the same as being signed out.
    assert.equal(failed.auth.reasonCode, "connection-failed");
    // The launcher's own error text is not shown; the reason is a fixed message.
    assert.equal(failed.error, DIAGNOSTIC.cliCheck);

    failSpawn = false;
    const pending = controller.refreshStatus();
    await handshake(agent);
    const recovered = await pending;
    assert.equal(recovered.auth.authenticated, true);
    assert.equal(recovered.auth.reason, null);
    assert.equal(recovered.error, null);
    assert.equal(recovered.phase, "idle");
  } finally {
    await controller.shutdown();
  }
});

test("Check Cursor sees an external login without an app restart or a folder change", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const directory = mkdtempSync(join(tmpdir(), "deskpet-relogin-"));
  try {
    await controller.setProjectDirectory(directory);
    const pending = controller.createSession();
    await waitFor(() => countMethod(agent, "initialize") > 0);
    agent.reply(lastMessage(agent, "initialize").id, INIT_RESULT);
    await waitFor(() => countMethod(agent, "authenticate") > 0);
    agent.fail(lastMessage(agent, "authenticate").id, { message: "not logged in" });
    await assert.rejects(pending, /not logged in|agent login/);
    const blocked = controller.snapshot();
    assert.equal(blocked.auth.authenticated, false);
    assert.equal(blocked.auth.reasonCode, "not-authenticated");
    assert.match(blocked.error, /not logged in|agent login/);
    assert.equal(blocked.projectDirectory, directory);
    assert.equal(blocked.sessions.length, 0);
    assert.equal(agent.spawnCount, 1);

    const recheck = controller.refreshStatus();
    await waitFor(() => countMethod(agent, "initialize") > 1);
    assert.equal(controller.projectDirectory, directory);
    agent.reply(lastMessage(agent, "initialize").id, INIT_RESULT);
    await waitFor(() => countMethod(agent, "authenticate") > 1);
    agent.reply(lastMessage(agent, "authenticate").id, {});
    const checked = await recheck;
    assert.equal(checked.auth.authenticated, true);
    assert.equal(checked.auth.reason, null);
    assert.equal(checked.error, null);
    assert.equal(checked.projectDirectory, directory);
    assert.equal(checked.phase, "idle");
    assert.equal(agent.spawnCount, 2);
    // The check ran in a transient probe that is disposed and never reused. The failed start
    // keeps no process either, so a retry starts a fresh one in the same folder.
    assert.equal(controller.manager.probe, null);
    assert.equal(controller.manager.processes.size, 0);
    assert.equal(controller.runtime.adapter ?? null, null);
    assert.equal(controller.runtime.sessions.length, 0);
  } finally {
    await controller.shutdown();
  }
});

test("a status check keeps an open session and its run error", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const directory = mkdtempSync(join(tmpdir(), "deskpet-run-error-"));
  try {
    await openSession(controller, agent, directory);
    const running = controller.sendPrompt("Work");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    const mid = await controller.refreshStatus();
    assert.equal(mid.phase, "working");
    assert.equal(mid.error, null);
    assert.equal(agent.spawnCount, 1);
    assert.equal(countMethod(agent, "initialize"), 1);
    assert.equal(countMethod(agent, "session/cancel"), 0);
    assert.equal(controller.runtime.adapter.busy, true);
    assert.equal(controller.runtime.adapter.sessionId, "sess-1");

    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "refusal" });
    const failed = await running;
    assert.equal(failed.phase, "error");
    assert.equal(failed.error, "Cursor declined to continue this request.");
    const refreshed = await controller.refreshStatus();
    assert.equal(refreshed.error, failed.error);
    assert.equal(refreshed.phase, "error");
    assert.equal(refreshed.auth.authenticated, true);
    assert.equal(agent.spawnCount, 1);
    assert.equal(countMethod(agent, "initialize"), 1);
    assert.equal(countMethod(agent, "session/cancel"), 0);
    assert.equal(controller.runtime.adapter.sessionId, "sess-1");
  } finally {
    await controller.shutdown();
  }
});

test("streaming past the idle window finishes the turn without a disconnect", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent, { timeoutMs: 100 });
  const directory = mkdtempSync(join(tmpdir(), "deskpet-live-"));
  try {
    await openSession(controller, agent, directory);
    const running = controller.sendPrompt("What do we have in this folder?");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    const started = Date.now();
    while (Date.now() - started < 280) {
      agent.notify("session/update", {
        sessionId: "sess-1",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "." } },
      });
      await new Promise((resolveWait) => setTimeout(resolveWait, 35));
    }
    const mid = controller.snapshot();
    assert.equal(mid.phase, "working");
    assert.equal(mid.sessions[0].active, true);
    assert.equal(mid.sessions[0].providerSessionId, "sess-1");
    assert.equal(controller.runtime.adapter.disconnected, false);
    assert.equal(agent.child.exited, false);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const done = await running;
    assert.equal(done.phase, "completed");
    assert.equal(done.error, null);
    assert.equal(done.sessions[0].active, true);
  } finally {
    await controller.shutdown();
  }
});

test("a quiet prompt says the turn stalled and keeps the session open", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent, { timeoutMs: 70 });
  const directory = mkdtempSync(join(tmpdir(), "deskpet-stall-"));
  try {
    await openSession(controller, agent, directory);
    const running = controller.sendPrompt("What do we have in this folder?");
    await waitFor(() => controller.snapshot().phase === "stalled");
    const stalled = controller.snapshot();
    assert.match(stalled.error, /stalled/i);
    assert.match(stalled.error, /still open/i);
    assert.equal(stalled.phase, "stalled");
    assert.equal(stalled.pet, "stalled");
    assert.equal(stalled.sessions[0].active, true);
    assert.equal(stalled.sessions[0].providerSessionId, "sess-1");
    assert.equal(controller.runtime.adapter.disconnected, false);
    assert.equal(controller.runtime.adapter.sessionId, "sess-1");
    assert.equal(agent.child.exited, false);
    assert.equal(agent.spawnCount, 1);

    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "A README" } },
    });
    await waitFor(() => controller.snapshot().phase === "working");
    assert.equal(controller.snapshot().error, null);
    assert.match(assistantText(controller.snapshot()), /A README/);

    controller.cancel();
    await waitFor(() => countMethod(agent, "session/cancel") === 1);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "cancelled" });
    const cancelled = await running;
    assert.equal(cancelled.phase, "cancelled");
    assert.equal(cancelled.error, null);
    assert.equal(cancelled.sessions[0].active, true);
    assert.equal(controller.runtime.adapter.disconnected, false);
    assert.equal(agent.child.exited, false);
  } finally {
    await controller.shutdown();
  }
});

test("a turn is stored as user and assistant messages without duplicate text", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const directory = mkdtempSync(join(tmpdir(), "deskpet-chat-"));
  try {
    await openSession(controller, agent, directory);
    const running = controller.sendPrompt("What do we have in this folder?");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    const started = controller.snapshot();
    const user = started.messages.filter((message) => message.role === "user");
    const assistants = started.messages.filter((message) => message.role === "assistant");
    assert.equal(user.length, 1);
    assert.equal(user[0].content, "What do we have in this folder?");
    assert.equal(user[0].status, "complete");
    assert.equal(typeof user[0].id, "string");
    assert.equal(user[0].id.length > 0, true);
    assert.equal(typeof user[0].createdAt, "number");
    assert.equal(assistants.length, 1);
    assert.equal(assistants[0].status, "streaming");
    assert.equal(assistants[0].content, "");
    const assistantId = assistants[0].id;

    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "The folder contains " } },
    });
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "notes." } },
    });
    await waitFor(() => assistantText(controller.snapshot()) === "The folder contains notes.");
    const streaming = controller.snapshot().messages.filter((message) => message.role === "assistant");
    assert.equal(streaming.length, 1);
    assert.equal(streaming[0].id, assistantId);
    assert.equal(streaming[0].status, "streaming");
    assert.equal(streaming[0].content, "The folder contains notes.");

    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const done = await running;
    const finished = done.messages.filter((message) => message.role === "assistant");
    assert.equal(finished.length, 1);
    assert.equal(finished[0].id, assistantId);
    assert.equal(finished[0].status, "complete");
    assert.equal(finished[0].content, "The folder contains notes.");
    assert.equal(done.messages.filter((message) => message.role === "user").length, 1);
  } finally {
    await controller.shutdown();
  }
});

test("closing and reopening the panel keeps the same conversation", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const directory = mkdtempSync(join(tmpdir(), "deskpet-history-"));
  try {
    await openSession(controller, agent, directory);
    controller.setPanelOpen(true);
    const running = controller.sendPrompt("Look around");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Two files." } },
    });
    await waitFor(() => assistantText(controller.snapshot()) === "Two files.");
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await running;
    const openIds = controller.snapshot().messages.map((message) => ({ ...message }));
    controller.setPanelOpen(false);
    const closed = controller.snapshot();
    assert.equal(closed.panelOpen, false);
    assert.equal(closed.sessions[0].active, true);
    assert.deepEqual(closed.messages, openIds);
    controller.setPanelOpen(true);
    const reopened = controller.snapshot();
    assert.equal(reopened.panelOpen, true);
    assert.deepEqual(reopened.messages, openIds);
    assert.equal(reopened.sessions[0].providerSessionId, "sess-1");
    assert.equal(controller.runtime.adapter.disposed, false);
  } finally {
    await controller.shutdown();
  }
});

test("a closed panel previews only the real completed response", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent, { previewMs: 250 });
  const directory = mkdtempSync(join(tmpdir(), "deskpet-preview-"));
  try {
    await openSession(controller, agent, directory);
    controller.setPanelOpen(false);
    const running = controller.sendPrompt("What do we have in this folder?");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    const response = "The folder contains notes and a README.";
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: response } },
    });
    await waitFor(() => assistantText(controller.snapshot()) === response);
    assert.equal(controller.snapshot().speechPreview, null);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const done = await running;
    assert.equal(done.phase, "completed");
    assert.equal(done.panelOpen, false);
    assert.equal(done.speechPreview.text, response);
    assert.equal(done.speechPreview.messageId, done.messages.find((message) => message.role === "assistant").id);
    assert.equal(done.speechPreview.text.includes("Dinosaurio"), false);
    await waitFor(() => controller.snapshot().speechPreview == null);

    await controller.updateSettings({ desktopPreviews: false });
    const again = controller.sendPrompt("And now?");
    await waitFor(() => countMethod(agent, "session/prompt") === 2);
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Still notes." } },
    });
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const quiet = await again;
    assert.equal(quiet.speechPreview, null);
    assert.equal(assistantText(quiet).includes("Still notes."), true);
    assert.equal(quiet.messages.filter((message) => message.role === "user").length, 2);
    assert.equal(quiet.messages.filter((message) => message.role === "assistant").length, 2);
  } finally {
    await controller.shutdown();
  }
});

test("a long assistant message stays complete and the desktop preview is only an excerpt", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent, { previewMs: 250 });
  const directory = mkdtempSync(join(tmpdir(), "deskpet-long-reply-"));
  const prompt = "What do we have in this folder?";
  const response = [
    "ui/components",
    `${"requirements.txt ".repeat(12)}pyproject.toml`,
    "Python 3.10+, petclassifier, FastAPI 2.8.4, and Torch 2.6.",
  ].join("\n");
  try {
    await openSession(controller, agent, directory);
    controller.setPanelOpen(false);
    const running = controller.sendPrompt(prompt);
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: response } },
    });
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const done = await running;
    const user = done.messages.find((message) => message.role === "user");
    const assistant = done.messages.find((message) => message.role === "assistant");
    assert.equal(user.content, prompt);
    assert.equal(assistant.content, response);
    assert.equal(assistant.status, "complete");
    assert.equal(assistant.content.includes("requirements.txt requirements.txt"), true);
    assert.equal(assistant.content.includes("\n"), true);

    const preview = done.speechPreview.text;
    const normalized = response.replace(/\s+/g, " ").trim();
    assert.equal(preview.length < assistant.content.length, true);
    assert.equal(preview.endsWith("…"), true);
    assert.equal(normalized.startsWith(preview.slice(0, -1).trimEnd()), true);
    assert.notEqual(assistant.content, preview);
    assert.equal(done.messages.some((message) => message.content === preview), false);
  } finally {
    await controller.shutdown();
  }
});

test("hiding Dinosaurio mid-turn keeps the session and conversation and drops the preview", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent, { previewMs: 250 });
  const directory = mkdtempSync(join(tmpdir(), "deskpet-hidden-"));
  try {
    await openSession(controller, agent, directory);
    controller.setPanelOpen(false);
    const spawned = agent.spawnCount;
    const running = controller.sendPrompt("What do we have in this folder?");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);

    const hidden = controller.setPetHidden(true);
    assert.equal(hidden.phase, "working");
    assert.equal(hidden.activeSessionId !== null, true);
    assert.equal(controller.setPetHidden(true).phase, "working");

    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Only notes." } },
    });
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const done = await running;
    assert.equal(done.phase, "completed");
    assert.equal(done.speechPreview, null);
    assert.equal(assistantText(done), "Only notes.");
    assert.equal(countMethod(agent, "session/cancel"), 0);
    assert.equal(agent.spawnCount, spawned);
    assert.equal(agent.child.killed, false);

    const shown = controller.setPetHidden(false);
    assert.equal(shown.speechPreview, null);
    assert.equal(assistantText(shown), "Only notes.");
    assert.equal(shown.sessions[0].providerSessionId, "sess-1");
    assert.equal(shown.messages.filter((message) => message.role === "user").length, 1);
  } finally {
    await controller.shutdown();
  }
});

test("hiding Dinosaurio clears a preview that is already showing", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent, { previewMs: 5_000 });
  const directory = mkdtempSync(join(tmpdir(), "deskpet-hide-preview-"));
  try {
    await openSession(controller, agent, directory);
    controller.setPanelOpen(false);
    const running = controller.sendPrompt("Say the folder contents");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Only notes." } },
    });
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const done = await running;
    assert.equal(done.speechPreview.text, "Only notes.");
    assert.equal(controller.setPetHidden(true).speechPreview, null);
    assert.equal(controller.setPetHidden(false).speechPreview, null);
    assert.equal(assistantText(controller.snapshot()), "Only notes.");
  } finally {
    await controller.shutdown();
  }
});

test("an open panel does not raise a desktop preview", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const directory = mkdtempSync(join(tmpdir(), "deskpet-no-preview-"));
  try {
    await openSession(controller, agent, directory);
    controller.setPanelOpen(true);
    const running = controller.sendPrompt("Say the folder contents");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Only notes." } },
    });
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const done = await running;
    assert.equal(done.panelOpen, true);
    assert.equal(done.speechPreview, null);
    assert.equal(assistantText(done), "Only notes.");
  } finally {
    await controller.shutdown();
  }
});

test("a multiline user prompt longer than 500 characters is stored as sent", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const directory = mkdtempSync(join(tmpdir(), "deskpet-user-text-"));
  const prompt = `Line one stays.\n\n${"Keep this sentence intact. ".repeat(30)}\nLast line stays.`;
  assert.ok(prompt.length > 500);
  try {
    await openSession(controller, agent, directory);
    const running = controller.sendPrompt(prompt);
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    const sent = lastMessage(agent, "session/prompt").params.prompt[0].text;
    const user = controller.snapshot().messages.find((message) => message.role === "user");
    assert.equal(sent, prompt);
    assert.equal(user.content, prompt);
    assert.equal(user.content, sent);
    assert.equal(user.content.includes("\n\n"), true);
    assert.equal(user.content.length, prompt.length);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await running;
  } finally {
    await controller.shutdown();
  }
});

test("a secret split across assistant deltas stays out of the conversation and the preview", () => {
  const samples = [
    {
      text: "Notes live here.\nBearer abcdef123456\nREADME stays.",
      secret: "abcdef123456",
      kept: ["Notes live here.", "README stays."],
    },
    {
      text: "Use password: hunter2 today.",
      secret: "hunter2",
      kept: ["Use ", " today."],
    },
    {
      text: "Ping person@example.com tomorrow.",
      secret: "person@example.com",
      kept: ["Ping ", " tomorrow."],
    },
    {
      text: "Bearer abc\u0000def123456",
      secret: "abcdef123456",
      kept: ["Bearer [REDACTED]"],
    },
  ];

  for (const sample of samples) {
    const ways = [];
    for (let index = 0; index <= sample.text.length; index += 1) {
      ways.push([sample.text.slice(0, index), sample.text.slice(index)]);
    }
    ways.push([...sample.text]);
    for (const chunks of ways) {
      const controller = new DeskPetController({ previewMs: 60_000 });
      controller.setPanelOpen(false);
      try {
        for (const chunk of chunks) {
          appendAssistantDelta(controller.runtime, chunk);
          const shown = assistantText(controller.snapshot());
          assert.equal(shown.includes(sample.secret), false);
        }
        const finished = finishAssistant(controller.runtime, "complete");
        const expected = redactTranscript(sample.text);
        assert.equal(finished.content, expected);
        assert.equal(finished.content.includes(sample.secret), false);
        for (const part of sample.kept) assert.equal(finished.content.includes(part), true);
        controller.armSpeechPreview(finished);
        const preview = controller.snapshot().speechPreview;
        assert.equal(preview.text, speechPreviewText(finished.content));
        assert.equal(preview.text.includes(sample.secret), false);
        assert.notEqual(finished.content, sample.text);
      } finally {
        controller.clearSpeechPreview();
      }
    }
  }
});

test("a bearer token split inside the secret is redacted before the desktop preview", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent, { previewMs: 60_000 });
  const directory = mkdtempSync(join(tmpdir(), "deskpet-split-bearer-"));
  const secret = "abcdef123456";
  try {
    await openSession(controller, agent, directory);
    controller.setPanelOpen(false);
    const running = controller.sendPrompt("Look around");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Notes.\nBearer abc" } },
    });
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "def123456\nREADME stays." } },
    });
    await waitFor(() => assistantText(controller.snapshot()).includes("README stays."));
    assert.equal(assistantText(controller.snapshot()).includes(secret), false);
    assert.match(assistantText(controller.snapshot()), /Bearer \[REDACTED\]/);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const done = await running;
    const assistant = done.messages.find((message) => message.role === "assistant");
    assert.equal(assistant.content.includes(secret), false);
    assert.equal(assistant.content.includes("Notes."), true);
    assert.equal(assistant.content.includes("README stays."), true);
    assert.equal(done.speechPreview.text.includes(secret), false);
    assert.equal(done.speechPreview.text, speechPreviewText(assistant.content));
  } finally {
    await controller.shutdown();
  }
});

test("transcript deltas redact bearer tokens", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const directory = mkdtempSync(join(tmpdir(), "deskpet-redact-"));
  try {
    await openSession(controller, agent, directory);
    const running = controller.sendPrompt("Echo");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "token Bearer abcdef123456" },
      },
    });
    await waitFor(() => assistantText(controller.snapshot()).includes("token"));
    assert.match(assistantText(controller.snapshot()), /Bearer \[REDACTED\]/);
    assert.equal(assistantText(controller.snapshot()).includes("abcdef123456"), false);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await running;
  } finally {
    await controller.shutdown();
  }
});

async function handshakeNumber(agent, count, { authFails = false } = {}) {
  await waitFor(() => countMethod(agent, "initialize") >= count);
  agent.reply(lastMessage(agent, "initialize").id, INIT_RESULT);
  await waitFor(() => countMethod(agent, "authenticate") >= count);
  if (authFails) agent.fail(lastMessage(agent, "authenticate").id, { message: "not logged in" });
  else agent.reply(lastMessage(agent, "authenticate").id, {});
}

function prompts(agent) {
  return agent.messages.filter((message) => message.method === "session/prompt").map((message) => message.params.prompt[0].text);
}

function userTexts(snapshot) {
  return snapshot.messages.filter((message) => message.role === "user").map((message) => message.content);
}

async function startGeneralSession(controller, agent, text = "Hello Dinosaurio") {
  const running = controller.sendPrompt(text);
  await handshakeNumber(agent, countMethod(agent, "initialize") + 1);
  await waitFor(() => countMethod(agent, "session/new") > 0);
  agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
  await waitFor(() => countMethod(agent, "session/prompt") > 0);
  return { running };
}

test("the first message with no folder starts one general-chat session and is sent once", async () => {
  const agent = createFakeAgent();
  const general = userDataGeneralChat();
  const spawnCwds = [];
  const controller = controllerFor(agent, {
    generalChatDirectory: () => general,
    spawnImpl: (cwd) => {
      spawnCwds.push(cwd);
      return agent.spawn();
    },
  });
  try {
    controller.setPanelOpen(true);
    const opened = controller.snapshot();
    assert.equal(agent.spawnCount, 0);
    assert.equal(opened.sessions.length, 0);
    assert.equal(opened.setup, null);
    assert.equal(opened.projectDirectory, null);
    assert.deepEqual(opened.context, { kind: "general", label: "General chat" });
    assert.equal(existsSync(general), false);

    const running = controller.sendPrompt("Hello Dinosaurio");
    const connecting = controller.snapshot();
    assert.equal(connecting.setup, "connecting");
    assert.equal(connecting.phase, "idle");
    assert.equal(connecting.pet, "connecting", "a session setting up shows him connecting");
    assert.deepEqual(userTexts(connecting), ["Hello Dinosaurio"]);
    assert.equal(connecting.messages[0].status, "pending");

    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/new") === 1);
    const starting = controller.snapshot();
    assert.equal(starting.setup, "starting");
    assert.equal(starting.phase, "idle");
    assert.equal(countMethod(agent, "session/prompt"), 0);
    const canonical = realpathSync(general);
    assert.equal(lastMessage(agent, "session/new").params.cwd, canonical);
    assert.deepEqual(spawnCwds, [canonical]);
    assert.notEqual(canonical, realpathSync(process.cwd()));
    assert.notEqual(canonical, realpathSync(tmpdir()));

    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    assert.deepEqual(prompts(agent), ["Hello Dinosaurio"]);
    const live = controller.snapshot();
    assert.equal(live.setup, null);
    assert.equal(live.phase, "working");
    assert.equal(live.sessions.length, 1);
    assert.equal(live.sessions[0].cwd, canonical);
    assert.equal(live.sessions[0].active, true);
    assert.deepEqual(userTexts(live), ["Hello Dinosaurio"]);
    assert.equal(live.messages[0].status, "complete");

    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hi there." } },
    });
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const done = await running;
    assert.equal(done.phase, "completed");
    assert.equal(assistantText(done), "Hi there.");

    const followUp = controller.sendPrompt("And a follow-up");
    await waitFor(() => countMethod(agent, "session/prompt") === 2);
    assert.equal(lastMessage(agent, "session/prompt").params.sessionId, "sess-1");
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const after = await followUp;
    assert.equal(countMethod(agent, "session/new"), 1);
    assert.equal(countMethod(agent, "initialize"), 1);
    assert.equal(agent.spawnCount, 1);
    assert.deepEqual(prompts(agent), ["Hello Dinosaurio", "And a follow-up"]);
    assert.deepEqual(userTexts(after), ["Hello Dinosaurio", "And a follow-up"]);
    assert.equal(after.sessions.length, 1);
    assert.equal(after.sessions[0].providerSessionId, "sess-1");
  } finally {
    await controller.shutdown();
  }
});

test("concurrent first messages and a retry share one session and each message is sent once in order", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const first = controller.sendPrompt("first");
    const second = controller.sendPrompt("second");
    const retry = controller.createSession();
    const status = controller.refreshStatus();
    await handshakeNumber(agent, 1);
    await status;
    await waitFor(() => countMethod(agent, "session/new") === 1);
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
    await retry;
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    assert.deepEqual(prompts(agent), ["first"]);
    await waitFor(() => controller.snapshot().queued === 1);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await waitFor(() => countMethod(agent, "session/prompt") === 2);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await Promise.all([first, second]);
    const done = controller.snapshot();
    assert.deepEqual(prompts(agent), ["first", "second"]);
    assert.deepEqual(userTexts(done), ["first", "second"]);
    assert.equal(done.messages.every((message) => message.status !== "pending"), true);
    assert.equal(countMethod(agent, "session/new"), 1);
    assert.equal(countMethod(agent, "initialize"), 1);
    assert.equal(agent.spawnCount, 1);
    assert.equal(done.sessions.length, 1);
  } finally {
    await controller.shutdown();
  }
});

test("a failed login keeps the message unsent and a retry after login starts one session", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const failed = controller.sendPrompt("Hello Dinosaurio");
    await handshakeNumber(agent, 1, { authFails: true });
    await assert.rejects(failed, (error) => error.unsent === true && /not logged in|agent login/.test(error.message));
    const blocked = controller.snapshot();
    assert.equal(blocked.messages.length, 0);
    assert.equal(blocked.sessions.length, 0);
    assert.equal(blocked.activeSessionId, null);
    assert.equal(blocked.setup, null);
    assert.equal(blocked.phase, "idle");
    assert.equal(blocked.pet, "idle");
    assert.equal(blocked.errorKind, "status");
    assert.equal(blocked.auth.authenticated, false);
    assert.deepEqual(blocked.context, { kind: "general", label: "General chat" });
    assert.equal(countMethod(agent, "session/new"), 0);
    assert.equal(countMethod(agent, "session/prompt"), 0);

    const retried = controller.sendPrompt("Hello Dinosaurio");
    await handshakeNumber(agent, 2);
    await waitFor(() => countMethod(agent, "session/new") === 1);
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const done = await retried;
    assert.deepEqual(prompts(agent), ["Hello Dinosaurio"]);
    assert.deepEqual(userTexts(done), ["Hello Dinosaurio"]);
    assert.equal(done.auth.authenticated, true);
    assert.equal(done.error, null);
    assert.equal(done.sessions.length, 1);
    assert.equal(countMethod(agent, "session/new"), 1);
  } finally {
    await controller.shutdown();
  }
});

test("a missing Cursor CLI on the first message does not spawn and allows a retry", async () => {
  const agent = createFakeAgent();
  let installed = false;
  const controller = controllerFor(agent, {
    resolveLaunch: () => {
      if (!installed) throw new Error("Cursor CLI `agent` was not found on PATH.");
      return { command: "agent", args: ["acp"], note: "direct-binary" };
    },
  });
  const directory = mkdtempSync(join(tmpdir(), "deskpet-cli-retry-"));
  try {
    await controller.setProjectDirectory(directory);
    await assert.rejects(controller.sendPrompt("Hi"), (error) => error.unsent === true && /not found on PATH/.test(error.message));
    const blocked = controller.snapshot();
    assert.equal(agent.spawnCount, 0);
    assert.equal(blocked.auth.reasonCode, "cli-missing");
    assert.equal(blocked.errorKind, "status");
    assert.equal(blocked.messages.length, 0);
    assert.equal(blocked.projectDirectory, directory);

    installed = true;
    const running = controller.sendPrompt("Hi");
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/new") === 1);
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await running;
    assert.deepEqual(prompts(agent), ["Hi"]);
  } finally {
    await controller.shutdown();
  }
});

test("a failed session/new leaves no active session and the retry sends once", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const failed = controller.sendPrompt("Hello");
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/new") === 1);
    agent.fail(lastMessage(agent, "session/new").id, { message: "session/new exploded" });
    // Cursor's own error text is not forwarded to the panel.
    await assert.rejects(failed, (error) => error.unsent === true && error.message === DIAGNOSTIC.sessionStart);
    const broken = controller.snapshot();
    assert.equal(broken.sessions.length, 0);
    assert.equal(broken.activeSessionId, null);
    assert.equal(broken.messages.length, 0);
    assert.equal(broken.setup, null);
    assert.equal(broken.phase, "idle");
    assert.equal(broken.errorKind, "run");
    await waitFor(() => controller.manager.processes.size === 0, "a failed start keeps no process");
    assert.equal(controller.runtime.adapter ?? null, null);
    assert.equal(countMethod(agent, "session/prompt"), 0);

    const retried = controller.sendPrompt("Hello");
    await handshakeNumber(agent, 2);
    await waitFor(() => countMethod(agent, "session/new") === 2);
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-2" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const done = await retried;
    assert.deepEqual(prompts(agent), ["Hello"]);
    assert.equal(done.sessions.length, 1);
    assert.equal(done.sessions[0].providerSessionId, "sess-2");
    assert.equal(done.error, null);
    assert.equal(agent.spawnCount, 2, "the retry starts a fresh process");
  } finally {
    await controller.shutdown();
  }
});

test("a project conversation uses the selected folder and never creates the general-chat folder", async () => {
  const agent = createFakeAgent();
  const general = userDataGeneralChat();
  const controller = controllerFor(agent, { generalChatDirectory: general });
  const directory = mkdtempSync(join(tmpdir(), "deskpet-project-"));
  try {
    const selected = await controller.setProjectDirectory(directory);
    assert.deepEqual(selected.context, { kind: "project", label: basename(directory) });
    const running = controller.sendPrompt("Summarize this project");
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/new") === 1);
    assert.equal(lastMessage(agent, "session/new").params.cwd, directory);
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const done = await running;
    assert.equal(done.sessions[0].cwd, directory);
    assert.equal(existsSync(general), false);
  } finally {
    await controller.shutdown();
  }
});

test("changing context cannot silently replace a starting or active session", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const project = mkdtempSync(join(tmpdir(), "deskpet-switch-"));
  let dialogs = 0;
  const chooseDirectory = async () => {
    dialogs += 1;
    return project;
  };
  try {
    const running = controller.sendPrompt("Hello");
    await assert.rejects(controller.setProjectDirectory(project), /new conversation/i);
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/new") === 1);
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    const adapter = controller.runtime.adapter;
    const generalCwd = adapter.cwd;

    await assert.rejects(controller.setProjectDirectory(project), /new conversation/i);
    assert.throws(() => controller.useGeneralChat(), /new conversation/i);
    await assert.rejects(dispatchIpc(controller, "pick-directory", undefined, { chooseDirectory }), /new conversation/i);
    assert.equal(dialogs, 0);
    const mid = controller.snapshot();
    assert.equal(mid.phase, "working");
    assert.equal(mid.projectDirectory, null);
    assert.equal(controller.runtime.adapter, adapter);
    assert.equal(adapter.cwd, generalCwd);
    assert.equal(adapter.sessionId, "sess-1");
    assert.equal(countMethod(agent, "session/cancel"), 0);
    assert.equal(agent.child.exited, false);

    // New conversation opens a draft beside the reply: the running session is not replaced.
    const firstChild = agent.child;
    const fresh = await controller.newConversation();
    assert.equal(fresh.sessions.length, 0);
    assert.equal(fresh.messages.length, 0);
    assert.equal(fresh.phase, "idle");
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await running;
    assert.equal(countMethod(agent, "session/cancel"), 0);
    assert.equal(adapter.disposed, false, "the finished conversation keeps its session");
    assert.equal(firstChild.exited, false);

    const picked = await dispatchIpc(controller, "pick-directory", undefined, { chooseDirectory });
    assert.equal(dialogs, 1);
    assert.equal(picked.context.kind, "project");
    const projectRun = controller.sendPrompt("Now the project");
    await handshakeNumber(agent, 2);
    await waitFor(() => countMethod(agent, "session/new") === 2);
    assert.equal(lastMessage(agent, "session/new").params.cwd, project);
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-2" });
    await waitFor(() => countMethod(agent, "session/prompt") === 2);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const done = await projectRun;
    assert.equal(done.sessions.length, 1);
    assert.equal(done.sessions[0].cwd, project);
    assert.deepEqual(userTexts(done), ["Now the project"]);
    assert.equal(agent.spawnCount, 2);
  } finally {
    await controller.shutdown();
  }
});

test("an ended conversation does not start a hidden replacement session", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const { running } = await startGeneralSession(controller, agent);
    agent.exit(1, null);
    // Cursor's own exit text stays out of the panel; DeskPet says what happened.
    await assert.rejects(running, (error) => error.message === DIAGNOSTIC.disconnected);
    await waitFor(() => controller.snapshot().phase === "disconnected");
    await assert.rejects(controller.sendPrompt("Still there?"), (error) => error.unsent === true && error.message === CONVERSATION_ENDED);
    const ended = controller.snapshot();
    assert.deepEqual(userTexts(ended), ["Hello Dinosaurio"]);
    assert.equal(ended.sessions[0].active, false);
    assert.equal(agent.spawnCount, 1);
    assert.equal(countMethod(agent, "session/new"), 1);

    await controller.newConversation();
    const next = controller.sendPrompt("Still there?");
    await handshakeNumber(agent, 2);
    await waitFor(() => countMethod(agent, "session/new") === 2);
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-2" });
    await waitFor(() => countMethod(agent, "session/prompt") === 2);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const done = await next;
    assert.equal(done.phase, "completed");
    assert.deepEqual(userTexts(done), ["Still there?"]);
    assert.equal(done.sessions[0].providerSessionId, "sess-2");
  } finally {
    await controller.shutdown();
  }
});

test("cancel and the turn queue behave the same in a lazily started conversation", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const { running } = await startGeneralSession(controller, agent, "Long task");
    const queued = await controller.sendPrompt("Then this");
    assert.equal(queued.queued, 1);
    assert.match(queued.queueNote, /steering is not available/);
    assert.equal(countMethod(agent, "session/prompt"), 1);
    controller.cancel();
    assert.equal(lastMessage(agent, "session/cancel").params.sessionId, "sess-1");
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "cancelled" });
    const finished = await running;
    assert.equal(finished.phase, "cancelled");
    assert.match(finished.queueNote, /discarded/);
    assert.deepEqual(prompts(agent), ["Long task"]);
    assert.equal(finished.sessions[0].active, true);
  } finally {
    await controller.shutdown();
  }
});

test("closing the panel or hiding Dinosaurio during setup and the first turn does not interrupt them", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    controller.setPanelOpen(true);
    const running = controller.sendPrompt("Hello Dinosaurio");
    controller.setPanelOpen(false);
    controller.setPetHidden(true);
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/new") === 1);
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    controller.setPetHidden(false);
    controller.setPanelOpen(true);
    controller.setPanelOpen(false);
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello back." } },
    });
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    const done = await running;
    assert.equal(done.phase, "completed");
    assert.equal(assistantText(done), "Hello back.");
    assert.equal(countMethod(agent, "session/cancel"), 0);
    assert.equal(agent.child.killed, false);
    assert.equal(done.sessions[0].active, true);
  } finally {
    await controller.shutdown();
  }
});

test("a follow-up sent during the first lazily started turn is queued and delivered once after it", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const first = controller.sendPrompt("Hello Dinosaurio");
    const duringSetup = controller.snapshot();
    assert.equal(duringSetup.setup, "connecting");
    const joined = controller.sendPrompt("Joined during setup");
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/new") === 1);
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    agent.notify("session/update", {
      sessionId: "sess-1",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hi" } },
    });
    await waitFor(() => assistantText(controller.snapshot()) === "Hi");
    const replying = controller.snapshot();
    assert.equal(replying.setup, null);
    assert.equal(replying.phase, "working");
    assert.equal(replying.sessions[0].active, true);

    const queued = await controller.sendPrompt("Follow-up");
    assert.equal(queued.queued, 2);
    assert.deepEqual(userTexts(queued), ["Hello Dinosaurio", "Joined during setup", "Follow-up"]);
    assert.deepEqual(prompts(agent), ["Hello Dinosaurio"]);

    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await waitFor(() => countMethod(agent, "session/prompt") === 2);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await waitFor(() => countMethod(agent, "session/prompt") === 3);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await Promise.all([first, joined]);
    await waitFor(() => controller.snapshot().phase === "completed" && controller.snapshot().queued === 0);
    assert.deepEqual(prompts(agent), ["Hello Dinosaurio", "Joined during setup", "Follow-up"]);
    assert.equal(countMethod(agent, "session/new"), 1);
    assert.equal(agent.spawnCount, 1);
    assert.equal(controller.snapshot().sessions.length, 1);
  } finally {
    await controller.shutdown();
  }
});


test("Remove queued drops exactly one waiting prompt without cancelling the active turn", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const { running } = await startGeneralSession(controller, agent, "Main task");
    const first = await controller.sendPrompt("Remove this");
    const second = await controller.sendPrompt("Keep this");
    assert.equal(second.queued, 2);
    const firstId = first.messages.find((m) => m.role === "user" && m.content === "Remove this").id;
    controller.setPanelOpen(true);
    const conversationId = controller.snapshot().conversation.id;
    const removed = await dispatchIpc(controller, "remove-queued", { conversationId, id: firstId });
    assert.equal(removed.queued, 1);
    assert.deepEqual(userTexts(removed), ["Main task", "Keep this"]);
    assert.equal(countMethod(agent, "session/cancel"), 0, "removing an instruction must not cancel Cursor");
    await assert.rejects(dispatchIpc(controller, "remove-queued", { conversationId, id: firstId }), /no longer waiting/);
    const activeId = removed.messages.find((m) => m.role === "user" && m.content === "Main task").id;
    await assert.rejects(dispatchIpc(controller, "remove-queued", { conversationId, id: activeId }), /no longer waiting/);

    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await waitFor(() => countMethod(agent, "session/prompt") === 2);
    assert.deepEqual(prompts(agent), ["Main task", "Keep this"]);
    await assert.rejects(dispatchIpc(controller, "remove-queued", {
      conversationId,
      id: second.messages.find((m) => m.role === "user" && m.content === "Keep this").id,
    }), /no longer waiting/, "once drained, a queued prompt cannot be unsent");
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await running;
    await waitFor(() => controller.snapshot().queued === 0);
    assert.equal(controller.snapshot().queueNote, null);
  } finally {
    await controller.shutdown();
  }
});

test("a context switch focuses a draft in the other context and never ends or interrupts the one it leaves", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  const project = mkdtempSync(join(tmpdir(), "deskpet-context-switch-"));
  let dialogs = 0;
  try {
    const { running } = await startGeneralSession(controller, agent, "Saved question");
    const previous = controller.snapshot().conversation.id;
    const cancelled = await dispatchIpc(controller, "switch-project-context", undefined, { chooseDirectory: async () => null });
    assert.equal(cancelled.conversation.id, previous, "folder picker cancellation must not end session");
    assert.equal(cancelled.context.kind, "general");
    const selected = await dispatchIpc(controller, "switch-project-context", undefined, {
      chooseDirectory: async () => { dialogs++; return project; },
    });
    assert.equal(dialogs, 1, "the picker opens during a running reply");
    assert.equal(countMethod(agent, "session/cancel"), 0, "the reply it leaves keeps running");
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await running;
    assert.equal(selected.context.kind, "project");
    assert.equal(selected.sessions.length, 0);
    assert.notEqual(selected.conversation.id, previous);
    // This fake-controller fixture has no history store; persistence is tested separately.
    assert.equal(selected.history.items.some((item) => item.id === previous), false);
    assert.equal(countMethod(agent, "session/load"), 0);
    const back = await dispatchIpc(controller, "switch-general-context", undefined);
    assert.equal(back.context.kind, "general");
    assert.equal(back.sessions.length, 0);
    assert.equal(back.conversation.id, selected.conversation.id, "empty draft reused");
  } finally {
    await controller.shutdown();
  }
});
