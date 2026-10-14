import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { CursorAdapter } from "./adapter.mjs";
import { applyEvent } from "./events.mjs";
import { decidePermission, rememberToolCall } from "./permissions.mjs";
import { TurnQueue } from "../../session/turn-queue.mjs";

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
  };
}

const PERMISSION_OPTIONS = [
  { optionId: "allow-once", kind: "allow_once" },
  { optionId: "allow-always", kind: "allow_always" },
  { optionId: "reject-once", kind: "reject_once" },
];

function lastMessage(agent, method) {
  return agent.messages.filter((message) => message.method === method).at(-1);
}

function countMethod(agent, method) {
  return agent.messages.filter((message) => message.method === method).length;
}

async function openSession(adapter, agent, sessionId = "sess-1") {
  const pending = adapter.createSession();
  await waitFor(() => countMethod(agent, "initialize") > 0);
  agent.reply(lastMessage(agent, "initialize").id, INIT_RESULT);
  await waitFor(() => countMethod(agent, "authenticate") > 0);
  agent.reply(lastMessage(agent, "authenticate").id, {});
  await waitFor(() => countMethod(agent, "session/new") > 0);
  agent.reply(lastMessage(agent, "session/new").id, { sessionId });
  assert.deepEqual(await pending, { sessionId });
}

async function acceptHandshake(agent, { load = false, sessionId = "sess-1", beforeInit = 0, beforeAuth = 0 } = {}) {
  await waitFor(() => countMethod(agent, "initialize") > beforeInit);
  agent.reply(lastMessage(agent, "initialize").id, INIT_RESULT);
  await waitFor(() => countMethod(agent, "authenticate") > beforeAuth);
  agent.reply(lastMessage(agent, "authenticate").id, {});
  const method = load ? "session/load" : "session/new";
  const before = countMethod(agent, method);
  await waitFor(() => countMethod(agent, method) > before);
  agent.reply(lastMessage(agent, method).id, load ? {} : { sessionId });
}

const INIT_RESULT = {
  protocolVersion: 1,
  agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
  authMethods: [{ id: "cursor_login", name: "Cursor Login" }],
};

test("permission policy allows git status once and never allow-always", () => {
  const params = {
    options: [
      { optionId: "allow-once", kind: "allow_once" },
      { optionId: "allow-always", kind: "allow_always" },
      { optionId: "reject-once", kind: "reject_once" },
    ],
    toolCall: { title: "`git status --short`", kind: "execute", rawInput: { command: "git status --short" } },
  };
  const allowed = decidePermission(params, { allowGitStatusOnce: true, gitStatusUsed: false, cancelRequested: false });
  assert.equal(allowed.decision, "allow-once");
  assert.equal(allowed.outcome.optionId, "allow-once");

  const second = decidePermission(params, { allowGitStatusOnce: true, gitStatusUsed: true, cancelRequested: false });
  assert.equal(second.decision, "reject");
  assert.equal(second.outcome.optionId, "reject-once");
});

test("a file read is not an approval", () => {
  const decision = decidePermission(
    { options: [{ optionId: "allow-once", kind: "allow_once" }, { optionId: "reject-once", kind: "reject_once" }], toolCall: { title: "Read README.md", kind: "read" } },
    { allowGitStatusOnce: true, gitStatusUsed: false, cancelRequested: false },
  );
  assert.equal(decision.decision, "reject");
});

test("session state stays working for a tool that did not ask permission", () => {
  let state = applyEvent("idle", { type: "run_started" });
  state = applyEvent(state, { type: "tool_started", kind: "read" });
  assert.equal(state, "working");
  state = applyEvent(state, { type: "permission_requested" });
  assert.equal(state, "waiting_for_permission");
  state = applyEvent(state, { type: "tool_updated" });
  assert.equal(state, "waiting_for_permission");
  state = applyEvent(state, { type: "permission_decided" });
  assert.equal(state, "working");
  state = applyEvent(state, { type: "instruction_queued" });
  assert.equal(state, "working");
});

test("adapter streams text, reports tools without permission, and approves git status once", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({
    cwd: process.cwd(),
    allowGitStatusOnce: true,
    spawnImpl: () => agent.spawn(),
  });
  const events = [];
  adapter.subscribe((event) => events.push(event.type));

  const discovered = adapter.discover();
  await waitFor(() => agent.messages.some((message) => message.method === "initialize"));
  agent.reply(agent.messages.find((message) => message.method === "initialize").id, INIT_RESULT);
  await waitFor(() => agent.messages.some((message) => message.method === "authenticate"));
  agent.reply(agent.messages.find((message) => message.method === "authenticate").id, {});
  const discovery = await discovered;
  assert.equal(discovery.auth.authenticated, true);
  assert.equal(discovery.capabilities.resume, true);
  assert.equal(discovery.capabilities.steering, false);
  assert.equal(discovery.capabilities.cancellation, true);

  const created = adapter.createSession();
  await waitFor(() => agent.messages.some((message) => message.method === "session/new"));
  const newRequest = agent.messages.find((message) => message.method === "session/new");
  assert.deepEqual(newRequest.params.mcpServers, []);
  agent.reply(newRequest.id, { sessionId: "sess-1" });
  assert.deepEqual(await created, { sessionId: "sess-1" });

  const sent = adapter.send({ sessionId: "sess-1", text: "status" });
  await waitFor(() => agent.messages.some((message) => message.method === "session/prompt"));
  agent.notify("session/update", {
    sessionId: "sess-1",
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hi" } },
  });
  agent.notify("session/update", {
    sessionId: "sess-1",
    update: { sessionUpdate: "tool_call", toolCallId: "read-1", kind: "read", title: "Read README.md", status: "pending" },
  });
  agent.request(9, "session/request_permission", {
    sessionId: "sess-1",
    toolCall: { toolCallId: "shell-1", kind: "execute", title: "`git status --short`", rawInput: { command: "git status --short" } },
    options: [
      { optionId: "allow-once", kind: "allow_once", name: "Allow once" },
      { optionId: "allow-always", kind: "allow_always", name: "Allow always" },
      { optionId: "reject-once", kind: "reject_once", name: "Reject" },
    ],
  });
  await waitFor(() => agent.messages.some((message) => message.id === 9 && message.result));
  const permission = agent.messages.find((message) => message.id === 9 && message.result);
  assert.equal(permission.result.outcome.optionId, "allow-once");
  assert.equal(events.includes("permission_requested"), true);
  assert.equal(events.filter((type) => type === "permission_requested").length, 1);
  const prompt = agent.messages.find((message) => message.method === "session/prompt");
  agent.reply(prompt.id, { stopReason: "end_turn" });
  assert.deepEqual(await sent, { stopReason: "end_turn" });
  assert.equal(events.includes("assistant_delta"), true);
  assert.equal(events.includes("tool_started"), true);
  assert.equal(events.includes("run_completed"), true);
  assert.equal(events.includes("run_cancelled"), false);

  await assert.rejects(() => adapter.createSession(), /already open/);
  await adapter.dispose();
});

test("resume is refused when loadSession is not advertised", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  const pending = adapter.resumeSession({ sessionId: "missing" });
  await waitFor(() => agent.messages.some((message) => message.method === "initialize"));
  agent.reply(agent.messages[0].id, { protocolVersion: 1, agentCapabilities: { loadSession: false }, authMethods: [] });
  await assert.rejects(pending, /not advertised/);
  assert.equal(agent.messages.some((message) => message.method === "session/load"), false);
  await adapter.dispose();
});

test("cancel notifies session/cancel and ends in run_cancelled", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  const created = adapter.createSession();
  await waitFor(() => agent.messages.some((message) => message.method === "initialize"));
  agent.reply(agent.messages.find((message) => message.method === "initialize").id, INIT_RESULT);
  await waitFor(() => agent.messages.some((message) => message.method === "authenticate"));
  agent.reply(agent.messages.find((message) => message.method === "authenticate").id, {});
  await waitFor(() => agent.messages.some((message) => message.method === "session/new"));
  agent.reply(agent.messages.find((message) => message.method === "session/new").id, { sessionId: "sess-2" });
  await created;

  const events = [];
  adapter.subscribe((event) => events.push(event));
  const sent = adapter.send({ sessionId: "sess-2", text: "look around" });
  await waitFor(() => agent.messages.some((message) => message.method === "session/prompt"));
  adapter.cancel("sess-2");
  const cancel = agent.messages.find((message) => message.method === "session/cancel");
  assert.equal(cancel.params.sessionId, "sess-2");
  assert.equal(cancel.id, undefined);
  agent.reply(agent.messages.find((message) => message.method === "session/prompt").id, { stopReason: "cancelled" });
  assert.deepEqual(await sent, { stopReason: "cancelled" });
  assert.equal(events.at(-1).type, "run_cancelled");
  await adapter.dispose();
});

test("turn queue holds a second instruction until the turn ends", async () => {
  const calls = [];
  let release = () => {};
  const adapter = {
    capabilities: { steering: false },
    busy: false,
    events: [],
    emit(event) {
      this.events.push(event);
    },
    send({ text }) {
      calls.push(text);
      this.busy = true;
      return new Promise((resolveSend) => {
        release = () => {
          this.busy = false;
          resolveSend({ stopReason: "end_turn", text });
        };
      });
    },
  };
  const queue = new TurnQueue(adapter);
  const first = queue.submit("sess", "one");
  const second = await queue.submit("sess", "two");
  assert.equal(second.queued, true);
  assert.equal(second.position, 1);
  assert.deepEqual(calls, ["one"]);
  release();
  assert.deepEqual(await first, { queued: false, result: { stopReason: "end_turn", text: "one" } });
  await waitFor(() => calls.length === 2);
  assert.deepEqual(calls, ["one", "two"]);
  release();
});

function fakeQueueAdapter() {
  const calls = [];
  let finishSend = () => {};
  let failSend = () => {};
  const adapter = {
    capabilities: { steering: false },
    busy: false,
    cancelRequested: false,
    events: [],
    emit(event) {
      this.events.push(event);
    },
    send({ text }) {
      calls.push(text);
      adapter.busy = true;
      return new Promise((resolveSend, rejectSend) => {
        finishSend = (stopReason) => {
          adapter.busy = false;
          resolveSend({ stopReason, text });
        };
        failSend = (error) => {
          adapter.busy = false;
          rejectSend(error);
        };
      });
    },
  };
  return {
    adapter,
    calls,
    finish: (stopReason) => finishSend(stopReason),
    fail: (error) => failSend(error),
  };
}

test("turn queue does not start pending instructions after cancellation", async () => {
  const { adapter, calls, finish } = fakeQueueAdapter();
  const queue = new TurnQueue(adapter);
  const first = queue.submit("sess", "one");
  const second = await queue.submit("sess", "two");
  assert.equal(second.queued, true);
  adapter.cancelRequested = true;
  finish("cancelled");
  assert.deepEqual(await first, { queued: false, result: { stopReason: "cancelled", text: "one" } });
  await new Promise((resolveWait) => setImmediate(resolveWait));
  assert.deepEqual(calls, ["one"]);
  assert.equal(adapter.events.some((event) => event.type === "instruction_discarded" && event.reason === "cancelled"), true);
});

test("turn queue does not start pending instructions after a failed turn", async () => {
  const { adapter, calls, fail } = fakeQueueAdapter();
  const queue = new TurnQueue(adapter);
  const first = queue.submit("sess", "one");
  await queue.submit("sess", "two");
  const error = Object.assign(new Error("agent acp exited"), { reported: true });
  fail(error);
  await assert.rejects(first, /exited/);
  await new Promise((resolveWait) => setImmediate(resolveWait));
  assert.deepEqual(calls, ["one"]);
  assert.equal(adapter.events.some((event) => event.type === "instruction_discarded" && event.reason === "failed"), true);
  assert.equal(calls.includes("two"), false);
});

test("turn queue does not start pending instructions after an unexpected stop", async () => {
  const { adapter, calls, finish } = fakeQueueAdapter();
  const queue = new TurnQueue(adapter);
  const first = queue.submit("sess", "one");
  await queue.submit("sess", "two");
  finish("max_tokens");
  assert.equal((await first).result.stopReason, "max_tokens");
  await new Promise((resolveWait) => setImmediate(resolveWait));
  assert.deepEqual(calls, ["one"]);
  assert.equal(adapter.events.some((event) => event.type === "instruction_discarded"), true);
});

test("permission decisions fail closed without a verified command", () => {
  const policy = { allowGitStatusOnce: true, gitStatusUsed: false, cancelRequested: false };
  const titleOnly = decidePermission({
    options: PERMISSION_OPTIONS,
    toolCall: { kind: "execute", title: "`git status --short`" },
  }, policy);
  assert.equal(titleOnly.decision, "reject");
  assert.equal(titleOnly.outcome.optionId, "reject-once");

  const smuggled = decidePermission({
    options: PERMISSION_OPTIONS,
    toolCall: {
      kind: "execute",
      title: "`git status --short`",
      content: [{ type: "text", text: "{\"command\":\"git status --short\"}" }],
    },
  }, policy);
  assert.equal(smuggled.decision, "reject");

  const newline = decidePermission({
    options: PERMISSION_OPTIONS,
    toolCall: { kind: "execute", title: "git status --short", rawInput: { command: "git status --short\nwhoami" } },
  }, policy);
  assert.equal(newline.decision, "reject");

  const chained = decidePermission({
    options: PERMISSION_OPTIONS,
    toolCall: { kind: "execute", rawInput: { command: "git status --short && git diff" } },
  }, policy);
  assert.equal(chained.decision, "reject");

  const relative = decidePermission({
    options: PERMISSION_OPTIONS,
    toolCall: { kind: "execute", rawInput: { command: "./git", args: ["status", "--short"] } },
  }, policy);
  assert.equal(relative.decision, "reject");

  const readWithCommand = decidePermission({
    options: PERMISSION_OPTIONS,
    toolCall: { kind: "read", rawInput: { command: "git status --short" }, title: "git status --short" },
  }, policy);
  assert.equal(readWithCommand.decision, "reject");

  const deniedByDefault = decidePermission({
    options: PERMISSION_OPTIONS,
    toolCall: { kind: "execute", title: "git status --short", rawInput: { command: "git status --short" } },
  }, { allowGitStatusOnce: false, gitStatusUsed: false, cancelRequested: false });
  assert.equal(deniedByDefault.decision, "reject");

  const cancelled = decidePermission({
    options: PERMISSION_OPTIONS,
    toolCall: { kind: "execute", title: "git status --short", rawInput: { command: "git status --short" } },
  }, { allowGitStatusOnce: true, gitStatusUsed: false, cancelRequested: true });
  assert.equal(cancelled.decision, "cancelled");
  assert.equal(cancelled.outcome.optionId, undefined);

  const alwaysOnly = decidePermission({
    options: [{ optionId: "allow-always", kind: "allow_always" }],
    toolCall: { kind: "execute", title: "git status --short", rawInput: { command: "git status --short" } },
  }, policy);
  assert.equal(alwaysOnly.decision, "cancelled-no-reject-option");
  assert.equal(alwaysOnly.alsoCancel, true);
  assert.equal(alwaysOnly.outcome.outcome, "cancelled");
  assert.equal(alwaysOnly.outcome.optionId, undefined);

  const fromEarlierTool = decidePermission({
    options: PERMISSION_OPTIONS,
    toolCall: { toolCallId: "shell-1", kind: "execute", title: "`git status --short`" },
  }, policy, { rawInput: { command: "git status --short" }, kind: "execute" });
  assert.equal(fromEarlierTool.decision, "allow-once");

  const conflictingEarlierTool = decidePermission({
    options: PERMISSION_OPTIONS,
    toolCall: { toolCallId: "shell-1", kind: "execute", title: "`git status --short`" },
  }, policy, { rawInput: { command: "git diff" }, kind: "execute" });
  assert.equal(conflictingEarlierTool.decision, "reject");

  const kindMismatch = decidePermission({
    options: PERMISSION_OPTIONS,
    toolCall: { toolCallId: "shell-1", kind: "execute", title: "`git status --short`" },
  }, policy, { rawInput: { command: "git status --short" }, kind: "read" });
  assert.equal(kindMismatch.decision, "reject");
});

test("conflicting tool updates cannot authorize a later permission", () => {
  const store = new Map();
  const id = "call-1\nfc-1";
  rememberToolCall(store, {
    sessionUpdate: "tool_call",
    toolCallId: id,
    kind: "execute",
    rawInput: { command: "git status --short" },
  });
  rememberToolCall(store, {
    sessionUpdate: "tool_call_update",
    toolCallId: id,
    rawInput: { command: "git diff --stat" },
  });
  assert.equal(store.get(id).conflict, true);
  const decision = decidePermission({
    options: PERMISSION_OPTIONS,
    toolCall: { toolCallId: id, kind: "execute", title: "`git status --short`" },
  }, { allowGitStatusOnce: true, gitStatusUsed: false, cancelRequested: false }, store.get(id));
  assert.equal(decision.decision, "reject");
});

test("discarded instructions do not replace a cancelled or failed session state", () => {
  assert.equal(applyEvent("cancelled", { type: "instruction_discarded", reason: "cancelled" }), "cancelled");
  assert.equal(applyEvent("error", { type: "instruction_discarded", reason: "failed" }), "error");
  assert.equal(applyEvent("disconnected", { type: "provider_disconnected" }), "disconnected");
});

test("event buffer stays bounded", () => {
  const adapter = new CursorAdapter({
    cwd: process.cwd(),
    spawnImpl() {
      throw new Error("buffer test must not spawn");
    },
  });
  for (let index = 0; index < 500; index += 1) adapter.emit({ type: "assistant_delta", text: String(index) });
  assert.equal(adapter.eventBuffer.length, 200);
  assert.equal(adapter.bufferStart, 300);
  assert.equal(adapter.eventBuffer.at(-1).text, "499");
});

test("adapter rejects a title-only shell and allows the same id only with a real command", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({
    cwd: process.cwd(),
    allowGitStatusOnce: true,
    spawnImpl: () => agent.spawn(),
  });
  try {
    await openSession(adapter, agent, "sess-perm");
    const sent = adapter.send({ sessionId: "sess-perm", text: "status" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1);

    agent.request(11, "session/request_permission", {
      sessionId: "sess-perm",
      toolCall: { toolCallId: "title-only", kind: "execute", title: "`git status --short`" },
      options: PERMISSION_OPTIONS,
    });
    await waitFor(() => agent.messages.some((message) => message.id === 11 && message.result));
    const denied = agent.messages.find((message) => message.id === 11 && message.result);
    assert.equal(denied.result.outcome.optionId, "reject-once");

    agent.notify("session/update", {
      sessionId: "sess-perm",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "shell-1",
        kind: "execute",
        title: "`git status --short`",
        status: "pending",
        rawInput: { command: "git status --short" },
      },
    });
    agent.request(12, "session/request_permission", {
      sessionId: "sess-perm",
      toolCall: { toolCallId: "other-shell", kind: "execute", title: "`git status --short`" },
      options: PERMISSION_OPTIONS,
    });
    await waitFor(() => agent.messages.some((message) => message.id === 12 && message.result));
    const mismatched = agent.messages.find((message) => message.id === 12 && message.result);
    assert.equal(mismatched.result.outcome.optionId, "reject-once");

    agent.request(13, "session/request_permission", {
      sessionId: "sess-perm",
      toolCall: { toolCallId: "shell-1", kind: "execute", title: "`git status --short`" },
      options: PERMISSION_OPTIONS,
    });
    await waitFor(() => agent.messages.some((message) => message.id === 13 && message.result));
    const allowed = agent.messages.find((message) => message.id === 13 && message.result);
    assert.equal(allowed.result.outcome.optionId, "allow-once");
    assert.equal(agent.messages.some((message) => message.result?.outcome?.optionId === "allow-always"), false);

    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    assert.deepEqual(await sent, { stopReason: "end_turn" });
  } finally {
    await adapter.dispose();
  }
});

test("a throwing listener cannot skip the permission response", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  adapter.subscribe(() => {
    throw new Error("listener failed");
  });
  try {
    await openSession(adapter, agent, "sess-listen");
    const sent = adapter.send({ sessionId: "sess-listen", text: "read" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    agent.request(21, "session/request_permission", {
      sessionId: "sess-listen",
      toolCall: { toolCallId: "read-1", kind: "read", title: "Read README.md" },
      options: PERMISSION_OPTIONS,
    });
    await waitFor(() => agent.messages.some((message) => message.id === 21 && message.result));
    const response = agent.messages.find((message) => message.id === 21 && message.result);
    assert.equal(response.result.outcome.optionId, "reject-once");
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await sent;
  } finally {
    await adapter.dispose();
  }
});

test("blocking cursor extension requests get an error response", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  try {
    await openSession(adapter, agent, "sess-ext");
    const sent = adapter.send({ sessionId: "sess-ext", text: "plan" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    agent.request(31, "cursor/task", {});
    await waitFor(() => agent.messages.some((message) => message.id === 31 && message.error));
    const response = agent.messages.find((message) => message.id === 31 && message.error);
    assert.equal(response.error.code, -32601);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await sent;
  } finally {
    await adapter.dispose();
  }
});

test("cancellation does not send a queued instruction", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  const events = [];
  adapter.subscribe((event) => events.push(event));
  try {
    await openSession(adapter, agent, "sess-cancel");
    const queue = new TurnQueue(adapter);
    const first = queue.submit("sess-cancel", "one");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    const second = await queue.submit("sess-cancel", "two");
    assert.equal(second.queued, true);
    adapter.cancel("sess-cancel");
    assert.equal(lastMessage(agent, "session/cancel").params.sessionId, "sess-cancel");
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "cancelled" });
    assert.equal((await first).result.stopReason, "cancelled");
    await new Promise((resolveWait) => setImmediate(resolveWait));
    assert.equal(countMethod(agent, "session/prompt"), 1);
    assert.equal(events.some((event) => event.type === "instruction_discarded" && event.reason === "cancelled"), true);
  } finally {
    await adapter.dispose();
  }
});

test("overlapping sends stay serialized and a second direct send is refused", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  try {
    await openSession(adapter, agent, "sess-serial");
    const queue = new TurnQueue(adapter);
    const first = queue.submit("sess-serial", "one");
    const second = queue.submit("sess-serial", "two");
    const third = queue.submit("sess-serial", "three");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    assert.equal(countMethod(agent, "session/prompt"), 1);
    await assert.rejects(
      adapter.send({ sessionId: "sess-serial", text: "direct" }),
      /steering is not verified/,
    );
    assert.equal(countMethod(agent, "session/prompt"), 1);

    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await waitFor(() => countMethod(agent, "session/prompt") === 2);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await waitFor(() => countMethod(agent, "session/prompt") === 3);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    assert.equal((await first).queued, false);
    assert.equal((await second).queued, true);
    assert.equal((await third).queued, true);
    await waitFor(() => countMethod(agent, "session/prompt") === 3);
  } finally {
    await adapter.dispose();
  }
});

test("unexpected exit rejects the turn, drops queued work, and resumes only when asked", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  const events = [];
  adapter.subscribe((event) => events.push(event));
  try {
    await openSession(adapter, agent, "sess-die");
    const queue = new TurnQueue(adapter);
    const first = queue.submit("sess-die", "one");
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    const second = await queue.submit("sess-die", "two");
    assert.equal(second.queued, true);
    agent.child.stderr.write("noise before exit\n");
    agent.exit(1, null);
    await assert.rejects(first, /exited code=1/);
    await new Promise((resolveWait) => setImmediate(resolveWait));
    assert.equal(countMethod(agent, "session/prompt"), 1);
    assert.equal(agent.spawnCount, 1);
    assert.equal(adapter.sessionId, "");
    assert.equal(adapter.recoverableSessionId, "sess-die");
    assert.equal(adapter.disconnected, true);
    assert.equal(events.some((event) => event.type === "provider_disconnected" && event.sessionId === "sess-die"), true);
    assert.equal(events.some((event) => event.type === "run_failed"), true);
    assert.equal(events.some((event) => event.type === "instruction_discarded"), true);

    const beforeInit = countMethod(agent, "initialize");
    const beforeAuth = countMethod(agent, "authenticate");
    const resumed = adapter.resumeSession({ sessionId: "sess-die" });
    await acceptHandshake(agent, {
      load: true,
      sessionId: "sess-die",
      beforeInit,
      beforeAuth,
    });
    assert.deepEqual(await resumed, { sessionId: "sess-die" });
    assert.equal(agent.spawnCount, 2);
    assert.equal(countMethod(agent, "session/load"), 1);
    assert.equal(lastMessage(agent, "session/load").params.sessionId, "sess-die");
    assert.equal(countMethod(agent, "session/new"), 1);
    assert.equal(countMethod(agent, "session/prompt"), 1);
    assert.equal(adapter.disconnected, false);
  } finally {
    await adapter.dispose();
  }
});

test("prompt timeout rejects the turn and reports the process lost", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({
    cwd: process.cwd(),
    timeoutMs: 40,
    spawnImpl: () => agent.spawn(),
  });
  try {
    await openSession(adapter, agent, "sess-timeout");
    const sent = adapter.send({ sessionId: "sess-timeout", text: "hang" });
    await assert.rejects(sent, /Timeout waiting for session\/prompt/);
    assert.equal(adapter.disconnected, true);
    assert.equal(adapter.sessionId, "");
    assert.equal(adapter.busy, false);
    await assert.rejects(
      adapter.send({ sessionId: "sess-timeout", text: "again" }),
      /not running/,
    );
  } finally {
    await adapter.dispose();
  }
});

test("dispose returns after the process exits without waiting out the kill timer", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  await openSession(adapter, agent, "sess-dispose");
  const started = Date.now();
  await adapter.dispose();
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 1000, `dispose took ${elapsed}ms`);
  await adapter.dispose();
});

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
        rejectWait(new Error("timed out waiting for adapter fixture"));
      }
    }, 10);
  });
}
