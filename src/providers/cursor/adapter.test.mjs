import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { CursorAdapter } from "./adapter.mjs";
import { AcpOutcome, OptionKind } from "./approvals.mjs";
import { applyEvent } from "./events.mjs";
import { decidePermission, rememberToolCall } from "./permissions.mjs";
import { TurnQueue } from "../../session/turn-queue.mjs";

function createFakeAgent(options = {}) {
  const exitOnStdinEnd = options.exitOnStdinEnd !== false;
  const ignoreSignals = new Set(options.ignoreSignals ?? []);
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
    child.kills = [];
    child.kill = (signal = "SIGTERM") => {
      child.killed = true;
      child.killSignal = signal;
      child.kills.push(signal);
      if (!ignoreSignals.has(signal)) finishChild(child, null, signal);
    };
    if (exitOnStdinEnd) child.stdin.on("finish", () => finishChild(child, 0, null));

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

test("permission policy does not auto-approve git and never selects allow-always", () => {
  const params = {
    options: PERMISSION_OPTIONS,
    toolCall: { title: "`git status --short`", kind: "execute", rawInput: { command: "git status --short" } },
  };
  const automatic = decidePermission(params, { cancelRequested: false });
  assert.equal(automatic.decision, "reject");
  assert.equal(automatic.outcome.optionId, "reject-once");

  const manual = decidePermission(params, { manualAllowOnce: true });
  assert.equal(manual.decision, "allow-once");
  assert.equal(manual.outcome.optionId, "allow-once");

  const alwaysOnly = decidePermission({
    options: [{ optionId: "allow-always", kind: "allow_always" }],
    toolCall: params.toolCall,
  }, { manualAllowOnce: true });
  assert.notEqual(alwaysOnly.outcome.optionId, "allow-always");
  assert.notEqual(alwaysOnly.decision, "allow-once");
});

test("a file read is not an approval", () => {
  const decision = decidePermission(
    { options: [{ optionId: "allow-once", kind: "allow_once" }, { optionId: "reject-once", kind: "reject_once" }], toolCall: { title: "Read README.md", kind: "read" } },
    { cancelRequested: false },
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

test("adapter streams text, reports tools without permission, and rejects git status", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({
    cwd: process.cwd(),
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
  assert.equal(discovery.capabilities.list, true);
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
  assert.equal(permission.result.outcome.optionId, "reject-once");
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
  assert.equal(adapter.sessionReservation, 0);
  assert.equal(adapter.sessionId, "");
  await adapter.dispose();
});

test("listSessions is refused when sessionCapabilities.list is absent", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  const pending = adapter.listSessions();
  await waitFor(() => countMethod(agent, "initialize") === 1);
  agent.reply(lastMessage(agent, "initialize").id, {
    protocolVersion: 1,
    agentCapabilities: { loadSession: true },
    authMethods: [{ id: "cursor_login", name: "Cursor Login" }],
  });
  await waitFor(() => countMethod(agent, "authenticate") === 1);
  agent.reply(lastMessage(agent, "authenticate").id, {});
  await assert.rejects(pending, /not advertised/);
  assert.equal(countMethod(agent, "session/list"), 0);
  assert.equal(countMethod(agent, "session/new"), 0);
  await adapter.dispose();
});

test("listSessions calls session/list with filters, never session/new, and validates rows", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  const cwd = resolve(process.cwd());
  const pending = adapter.listSessions({ cwd, cursor: "page-1" });
  await waitFor(() => countMethod(agent, "initialize") === 1);
  agent.reply(lastMessage(agent, "initialize").id, INIT_RESULT);
  await waitFor(() => countMethod(agent, "authenticate") === 1);
  agent.reply(lastMessage(agent, "authenticate").id, {});
  await waitFor(() => countMethod(agent, "session/list") === 1);
  const request = lastMessage(agent, "session/list");
  assert.deepEqual(request.params, { cwd, cursor: "page-1" });
  agent.reply(request.id, {
    sessions: [
      { sessionId: "sess-a", cwd, title: "Alpha" },
      { sessionId: "bad-row" },
      { sessionId: "sess-b", cwd },
    ],
    nextCursor: "page-2",
  });
  const listed = await pending;
  assert.deepEqual(listed, {
    sessions: [
      { sessionId: "sess-a", cwd, title: "Alpha" },
      { sessionId: "sess-b", cwd },
    ],
    nextCursor: "page-2",
  });
  assert.equal(countMethod(agent, "session/new"), 0);
  assert.equal(countMethod(agent, "session/load"), 0);
  assert.equal(adapter.sessionId, "");
  assert.equal(adapter.sessionReservation, 0);
  await adapter.dispose();
});

test("listSessions refuses while a turn is in flight and does not call session/list", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  await openSession(adapter, agent, "sess-busy");
  const sent = adapter.send({ sessionId: "sess-busy", text: "working" });
  await waitFor(() => countMethod(agent, "session/prompt") === 1);
  const before = countMethod(agent, "session/list");
  await assert.rejects(() => adapter.listSessions(), /turn or restore/);
  assert.equal(countMethod(agent, "session/list"), before);
  agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
  await sent;
  await adapter.dispose();
});

test("listSessions rechecks idle state after ensureReady so a raced send wins", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  await openSession(adapter, agent, "sess-race");
  const before = countMethod(agent, "session/list");
  // listSessions passes the sync idle check, then awaits already-resolved readiness (one microtask).
  const listing = adapter.listSessions();
  const sent = adapter.send({ sessionId: "sess-race", text: "raced" });
  await assert.rejects(listing, /turn or restore/);
  assert.equal(countMethod(agent, "session/list"), before, "must not dispatch session/list after send started");
  await waitFor(() => countMethod(agent, "session/prompt") === 1);
  agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
  await sent;
  await adapter.dispose();
});

test("stalled listSessions timeout does not kill the ACP process during a later send", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({
    cwd: process.cwd(),
    timeoutMs: 80,
    spawnImpl: () => agent.spawn(),
  });
  await openSession(adapter, agent, "sess-list-timeout");
  // Dispatch while idle; leave the listing unanswered so it will soft-timeout.
  const listing = adapter.listSessions();
  await waitFor(() => countMethod(agent, "session/list") === 1);
  const sent = adapter.send({ sessionId: "sess-list-timeout", text: "after list" });
  await waitFor(() => countMethod(agent, "session/prompt") === 1);
  assert.equal(adapter.busy, true);
  await assert.rejects(listing, /Timeout waiting for session\/list/);
  assert.equal(agent.child.exited, false, "list timeout must not kill the shared child");
  assert.equal(agent.child.killed, false);
  assert.deepEqual(agent.child.kills, []);
  assert.equal(adapter.disconnected, false);
  assert.equal(adapter.busy, true, "active prompt must survive the stalled listing");
  agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
  assert.deepEqual(await sent, { stopReason: "end_turn" });
  await adapter.dispose();
});

test("listSessions refuses when authenticate did not succeed", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  const pending = adapter.listSessions();
  await waitFor(() => countMethod(agent, "initialize") === 1);
  agent.reply(lastMessage(agent, "initialize").id, INIT_RESULT);
  await waitFor(() => countMethod(agent, "authenticate") === 1);
  agent.fail(lastMessage(agent, "authenticate").id, { code: -32000, message: "Authentication required" });
  await assert.rejects(pending, /login is required|Authentication required|not signed/i);
  assert.equal(countMethod(agent, "session/list"), 0);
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
  const policy = { cancelRequested: false };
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
  }, { cancelRequested: false });
  assert.equal(deniedByDefault.decision, "reject");

  const cancelled = decidePermission({
    options: PERMISSION_OPTIONS,
    toolCall: { kind: "execute", title: "git status --short", rawInput: { command: "git status --short" } },
  }, { cancelRequested: true });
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
  assert.equal(fromEarlierTool.decision, "reject");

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
  }, { cancelRequested: false }, store.get(id));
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
  assert.equal(adapter.stream.buffer.length, 200);
  assert.equal(adapter.stream.start, 300);
  assert.equal(adapter.stream.buffer.at(-1).text, "499");
});

test("adapter rejects shell permissions even when the tool id matches", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({
    cwd: process.cwd(),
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
    const matched = agent.messages.find((message) => message.id === 13 && message.result);
    assert.equal(matched.result.outcome.optionId, "reject-once");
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
    assert.deepEqual(
      agent.messages.filter((message) => message.method === "session/prompt").map((message) => message.params.prompt[0].text),
      ["one", "two", "three"],
    );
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

test("a quiet prompt stalls without killing the agent, then still accepts the result", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({
    cwd: process.cwd(),
    timeoutMs: 60,
    spawnImpl: () => agent.spawn(),
  });
  const events = [];
  adapter.subscribe((event) => events.push(event));
  try {
    await openSession(adapter, agent, "sess-timeout");
    const sent = adapter.send({ sessionId: "sess-timeout", text: "hang" });
    await waitFor(() => events.some((event) => event.type === "run_stalled"));
    assert.match(events.find((event) => event.type === "run_stalled").message, /stalled/);
    assert.equal(adapter.disconnected, false);
    assert.equal(adapter.sessionId, "sess-timeout");
    assert.equal(adapter.busy, true);
    assert.equal(agent.child.exited, false);
    assert.equal(events.some((event) => event.type === "provider_disconnected"), false);

    agent.notify("session/update", {
      sessionId: "sess-timeout",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "still here" } },
    });
    await waitFor(() => events.some((event) => event.type === "run_resumed"));
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    assert.deepEqual(await sent, { stopReason: "end_turn" });
    assert.equal(adapter.disconnected, false);
    assert.equal(adapter.sessionId, "sess-timeout");
  } finally {
    await adapter.dispose();
  }
});

test("session events reset the prompt idle timeout past the old 180s cap", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({
    cwd: process.cwd(),
    timeoutMs: 80,
    spawnImpl: () => agent.spawn(),
  });
  const events = [];
  adapter.subscribe((event) => events.push(event.type));
  try {
    await openSession(adapter, agent, "sess-live");
    const sent = adapter.send({ sessionId: "sess-live", text: "What do we have in this folder?" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    const started = Date.now();
    while (Date.now() - started < 240) {
      agent.notify("session/update", {
        sessionId: "sess-live",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "." } },
      });
      await new Promise((resolveWait) => setTimeout(resolveWait, 30));
    }
    assert.equal(events.includes("run_stalled"), false);
    assert.equal(events.includes("provider_disconnected"), false);
    assert.equal(agent.child.exited, false);
    assert.equal(adapter.sessionId, "sess-live");
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    assert.deepEqual(await sent, { stopReason: "end_turn" });
    assert.equal(adapter.disconnected, false);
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
  assert.deepEqual(agent.child.kills, []);
  await adapter.dispose();
});

test("untrusted git executables are never auto-approved", () => {
  const policy = { cancelRequested: false };
  const workspace = process.cwd();
  const commands = [
    { command: "C:\\Windows\\System32\\git.exe", args: ["status", "--short"] },
    { command: "C:\\Windows\\System32\\git.exe status --short" },
    { command: "D:\\tools\\Git\\cmd\\git.exe", args: ["status"] },
    { command: `${workspace}\\git.exe`, args: ["status", "--short"] },
    { command: `${workspace}/git`, args: ["status", "--short"] },
    { command: ".\\git.exe", args: ["status", "--short"] },
    { command: "./git", args: ["status", "--short"] },
    { command: "git", args: ["status", "--short"] },
    { command: "git", args: ["status", "--short", "--untracked-files=all"] },
    { command: "git status --short && calc.exe" },
    { command: "git status --short; whoami" },
    { command: "git status --short\nwhoami" },
  ];
  for (const rawInput of commands) {
    const decision = decidePermission({
      options: PERMISSION_OPTIONS,
      toolCall: { kind: "execute", title: "`git status --short`", rawInput },
    }, policy);
    assert.equal(decision.decision, "reject", JSON.stringify(rawInput));
    assert.equal(decision.outcome.optionId, "reject-once", JSON.stringify(rawInput));
    assert.notEqual(decision.outcome.optionId, "allow-always");
    assert.notEqual(decision.decision, "allow-once");
  }
});

test("two concurrent createSession calls open one session", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  try {
    const first = adapter.createSession();
    const second = adapter.createSession();
    await assert.rejects(second, /already open/);
    await acceptHandshake(agent, { sessionId: "sess-one" });
    assert.deepEqual(await first, { sessionId: "sess-one" });
    assert.equal(countMethod(agent, "session/new"), 1);
    assert.equal(adapter.sessionId, "sess-one");
    assert.equal(adapter.sessionReservation, 0);
    assert.equal(agent.spawnCount, 1);
  } finally {
    await adapter.dispose();
  }
});

test("two concurrent resumeSession calls load one session", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  try {
    const first = adapter.resumeSession({ sessionId: "sess-a" });
    const second = adapter.resumeSession({ sessionId: "sess-b" });
    await assert.rejects(second, /already open/);
    await acceptHandshake(agent, { load: true, sessionId: "sess-a" });
    assert.deepEqual(await first, { sessionId: "sess-a" });
    assert.equal(countMethod(agent, "session/load"), 1);
    assert.equal(lastMessage(agent, "session/load").params.sessionId, "sess-a");
    assert.equal(countMethod(agent, "session/new"), 0);
    assert.equal(adapter.sessionId, "sess-a");
    assert.equal(adapter.sessionReservation, 0);
  } finally {
    await adapter.dispose();
  }
});

test("createSession and resumeSession cannot run together", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  try {
    const created = adapter.createSession();
    const resumed = adapter.resumeSession({ sessionId: "sess-old" });
    await assert.rejects(resumed, /already open/);
    await acceptHandshake(agent, { sessionId: "sess-new" });
    assert.deepEqual(await created, { sessionId: "sess-new" });
    assert.equal(countMethod(agent, "session/new"), 1);
    assert.equal(countMethod(agent, "session/load"), 0);
    assert.equal(adapter.sessionId, "sess-new");
    assert.equal(adapter.sessionReservation, 0);
  } finally {
    await adapter.dispose();
  }
});

test("resumeSession reserves the slot before a concurrent createSession", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  try {
    const resumed = adapter.resumeSession({ sessionId: "sess-old" });
    const created = adapter.createSession();
    await assert.rejects(created, /already open/);
    await acceptHandshake(agent, { load: true, sessionId: "sess-old" });
    assert.deepEqual(await resumed, { sessionId: "sess-old" });
    assert.equal(countMethod(agent, "session/load"), 1);
    assert.equal(countMethod(agent, "session/new"), 0);
    assert.equal(adapter.sessionId, "sess-old");
    assert.equal(adapter.sessionReservation, 0);
  } finally {
    await adapter.dispose();
  }
});

test("initialization error releases the session reservation", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  try {
    const pending = adapter.createSession();
    await waitFor(() => countMethod(agent, "initialize") > 0);
    agent.fail(lastMessage(agent, "initialize").id, { code: -32000, message: "init failed" });
    await assert.rejects(pending, /init failed/);
    assert.equal(adapter.sessionId, "");
    assert.equal(adapter.sessionReservation, 0);
    assert.equal(countMethod(agent, "session/new"), 0);

    const beforeInit = countMethod(agent, "initialize");
    const beforeAuth = countMethod(agent, "authenticate");
    const retry = adapter.createSession();
    await acceptHandshake(agent, { sessionId: "sess-retry", beforeInit, beforeAuth });
    assert.deepEqual(await retry, { sessionId: "sess-retry" });
    assert.equal(countMethod(agent, "session/new"), 1);
    assert.equal(adapter.sessionReservation, 0);
  } finally {
    await adapter.dispose();
  }
});

test("initialization timeout releases the session reservation", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({
    cwd: process.cwd(),
    timeoutMs: 40,
    spawnImpl: () => agent.spawn(),
  });
  try {
    const pending = adapter.createSession();
    await assert.rejects(pending, /Timeout waiting for initialize/);
    assert.equal(adapter.sessionId, "");
    assert.equal(adapter.sessionReservation, 0);
    assert.equal(adapter.disconnected, true);
    assert.equal(countMethod(agent, "session/new"), 0);

    const beforeInit = countMethod(agent, "initialize");
    const beforeAuth = countMethod(agent, "authenticate");
    const retry = adapter.createSession();
    await acceptHandshake(agent, { sessionId: "sess-after-timeout", beforeInit, beforeAuth });
    assert.deepEqual(await retry, { sessionId: "sess-after-timeout" });
    assert.equal(agent.spawnCount, 2);
    assert.equal(countMethod(agent, "session/new"), 1);
    assert.equal(adapter.sessionReservation, 0);
    assert.equal(adapter.disconnected, false);
  } finally {
    await adapter.dispose();
  }
});

test("cancel during creation does not keep a session", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  try {
    const pending = adapter.createSession();
    await waitFor(() => countMethod(agent, "initialize") > 0);
    adapter.cancel();
    agent.reply(lastMessage(agent, "initialize").id, INIT_RESULT);
    await waitFor(() => countMethod(agent, "authenticate") > 0);
    agent.reply(lastMessage(agent, "authenticate").id, {});
    await assert.rejects(pending, /cancelled/);
    assert.equal(countMethod(agent, "session/new"), 0);
    assert.equal(countMethod(agent, "session/cancel"), 0);
    assert.equal(adapter.sessionId, "");
    assert.equal(adapter.sessionReservation, 0);

    const retry = adapter.createSession();
    await waitFor(() => countMethod(agent, "session/new") === 1);
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-after-cancel" });
    assert.deepEqual(await retry, { sessionId: "sess-after-cancel" });
    assert.equal(countMethod(agent, "session/new"), 1);
    assert.equal(adapter.sessionReservation, 0);
  } finally {
    await adapter.dispose();
  }
});

test("cancel after session/new abandons that session id", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  try {
    const pending = adapter.createSession();
    await waitFor(() => countMethod(agent, "initialize") > 0);
    agent.reply(lastMessage(agent, "initialize").id, INIT_RESULT);
    await waitFor(() => countMethod(agent, "authenticate") > 0);
    agent.reply(lastMessage(agent, "authenticate").id, {});
    await waitFor(() => countMethod(agent, "session/new") > 0);
    adapter.cancel();
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-abandoned" });
    await assert.rejects(pending, /cancelled/);
    assert.equal(adapter.sessionId, "");
    assert.equal(adapter.sessionReservation, 0);
    assert.equal(countMethod(agent, "session/new"), 1);
    assert.equal(countMethod(agent, "session/cancel"), 1);
    assert.equal(lastMessage(agent, "session/cancel").params.sessionId, "sess-abandoned");

    const retry = adapter.createSession();
    await waitFor(() => countMethod(agent, "session/new") === 2);
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-kept" });
    assert.deepEqual(await retry, { sessionId: "sess-kept" });
    assert.equal(adapter.sessionId, "sess-kept");
    assert.equal(countMethod(agent, "session/new"), 2);
    assert.equal(adapter.sessionReservation, 0);
  } finally {
    await adapter.dispose();
  }
});

test("process exit during creation releases the reservation", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  try {
    const pending = adapter.createSession();
    await waitFor(() => countMethod(agent, "initialize") > 0);
    agent.reply(lastMessage(agent, "initialize").id, INIT_RESULT);
    await waitFor(() => countMethod(agent, "authenticate") > 0);
    agent.reply(lastMessage(agent, "authenticate").id, {});
    await waitFor(() => countMethod(agent, "session/new") > 0);
    agent.exit(1, null);
    await assert.rejects(pending, /exited/);
    assert.equal(adapter.sessionId, "");
    assert.equal(adapter.sessionReservation, 0);
    assert.equal(adapter.disconnected, true);
    assert.equal(countMethod(agent, "session/new"), 1);
    assert.equal(agent.spawnCount, 1);
  } finally {
    await adapter.dispose();
  }
});

test("dispose during creation rejects the attempt and clears the reservation", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  const pending = adapter.createSession();
  await waitFor(() => countMethod(agent, "initialize") > 0);
  const closing = adapter.dispose();
  await assert.rejects(pending, /disposed/);
  await closing;
  assert.equal(adapter.sessionId, "");
  assert.equal(adapter.sessionReservation, 0);
  assert.equal(countMethod(agent, "session/new"), 0);
});

test("stderr is consumed while a prompt is in flight", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  try {
    await openSession(adapter, agent, "sess-stderr");
    const sent = adapter.send({ sessionId: "sess-stderr", text: "look" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    const chunk = Buffer.alloc(256 * 1024, 0x61);
    agent.child.stderr.write(chunk);
    assert.equal(agent.child.stderr.readableFlowing, true);
    assert.ok(agent.child.stderr.readableLength < chunk.length);
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    assert.deepEqual(await sent, { stopReason: "end_turn" });
  } finally {
    await adapter.dispose();
  }
});

test("an idle auth recheck sees an external login on a new handshake", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), timeoutMs: 1500, spawnImpl: () => agent.spawn() });
  const events = [];
  adapter.subscribe((event) => events.push(event.type));
  const cwd = adapter.cwd;
  try {
    const first = adapter.getAuthStatus();
    await waitFor(() => countMethod(agent, "initialize") === 1);
    agent.reply(lastMessage(agent, "initialize").id, INIT_RESULT);
    await waitFor(() => countMethod(agent, "authenticate") === 1);
    agent.fail(lastMessage(agent, "authenticate").id, { message: "not logged in" });
    const loggedOut = await first;
    assert.equal(loggedOut.authenticated, false);
    assert.match(loggedOut.reason, /not logged in/);
    assert.equal(agent.spawnCount, 1);

    const cached = await adapter.getAuthStatus();
    assert.equal(cached.authenticated, false);
    assert.equal(countMethod(agent, "authenticate"), 1);
    assert.equal(agent.spawnCount, 1);

    const second = adapter.recheckAuth();
    await waitFor(() => countMethod(agent, "initialize") === 2);
    agent.reply(lastMessage(agent, "initialize").id, INIT_RESULT);
    await waitFor(() => countMethod(agent, "authenticate") === 2);
    agent.reply(lastMessage(agent, "authenticate").id, {});
    const loggedIn = await second;
    assert.equal(loggedIn.authenticated, true);
    assert.equal(agent.spawnCount, 2);
    assert.equal(adapter.cwd, cwd);
    assert.equal(adapter.sessionId, "");
    assert.equal(adapter.disconnected, false);
    assert.equal(events.includes("provider_disconnected"), false);
  } finally {
    await adapter.dispose();
  }
});

test("auth recheck does not replace the process during an open turn", async () => {
  const agent = createFakeAgent();
  const adapter = new CursorAdapter({ cwd: process.cwd(), timeoutMs: 1500, spawnImpl: () => agent.spawn() });
  try {
    await openSession(adapter, agent, "sess-auth");
    const sent = adapter.send({ sessionId: "sess-auth", text: "keep going" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1);
    const auth = await adapter.recheckAuth();
    assert.equal(auth.authenticated, true);
    assert.equal(agent.spawnCount, 1);
    assert.equal(countMethod(agent, "initialize"), 1);
    assert.equal(countMethod(agent, "authenticate"), 1);
    assert.equal(countMethod(agent, "session/cancel"), 0);
    assert.equal(adapter.busy, true);
    assert.equal(adapter.sessionId, "sess-auth");
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    assert.deepEqual(await sent, { stopReason: "end_turn" });
  } finally {
    await adapter.dispose();
  }
});

test("forced shutdown clears the secondary kill timers", async () => {
  const agent = createFakeAgent({ exitOnStdinEnd: false, ignoreSignals: ["SIGTERM"] });
  const adapter = new CursorAdapter({ cwd: process.cwd(), spawnImpl: () => agent.spawn() });
  await openSession(adapter, agent, "sess-force");
  const started = Date.now();
  await adapter.dispose();
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 5_000 && elapsed < 9_000, `dispose took ${elapsed}ms`);
  assert.deepEqual(agent.child.kills, ["SIGTERM", "SIGKILL"]);
  assert.equal(agent.child.exited, true);
  await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  assert.deepEqual(agent.child.kills, ["SIGTERM", "SIGKILL"]);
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

test("the permission outcomes and option kinds keep ACP's own spelling", () => {
  // These are wire values defined by ACP; spelling them here is the point of the test.
  assert.deepEqual({ ...AcpOutcome }, { SELECTED: "selected", CANCELLED: "cancelled" });
  assert.deepEqual({ ...OptionKind }, { ALLOW_ONCE: "allow_once", REJECT_ONCE: "reject_once" });
  const cancelled = decidePermission({ options: [] }, {});
  assert.deepEqual(cancelled.outcome, { outcome: AcpOutcome.CANCELLED });
});
