import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { CursorAdapter } from "./adapter.mjs";
import { applyEvent } from "./events.mjs";
import { decidePermission } from "./permissions.mjs";
import { TurnQueue } from "../../session/turn-queue.mjs";

function createFakeAgent() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    child.emit("exit", null, "SIGTERM");
  };
  child.stdin.on("finish", () => {
    if (!child.killed) child.emit("exit", 0, null);
  });

  const messages = [];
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

  return {
    messages,
    spawn() {
      return child;
    },
    reply(id, result) {
      child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
    },
    notify(method, params) {
      child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    },
    request(id, method, params) {
      child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    },
  };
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

function waitFor(predicate) {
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
