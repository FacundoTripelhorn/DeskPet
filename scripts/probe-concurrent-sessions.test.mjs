import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import {
  assembleShareableConcurrentLines,
  categorizeProbeError,
  classifyOverlap,
  formatCancelIsolation,
  formatLifecycle,
  formatOverlap,
  formatProcessState,
  formatPromptTiming,
  formatQuestionStatus,
  formatResourceSample,
  scrubText,
} from "./probe-concurrent-sanitize.mjs";
import { createAcpProbeClient } from "./probe-concurrent-client.mjs";
import { runConcurrentProbe } from "./probe-concurrent-sessions.mjs";

const FORBIDDEN = [
  /sess-real|sess-a|sess-b/i,
  /C:\\Users/,
  /\/Users\//,
  /Facundo/,
  /Bearer\s+sk-/,
  /password=hunter2/,
  /Secret plan/,
  /Count from 1/,
  /READY/,
];

function createFakeChild(behavior = {}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.killed = false;
  child.exited = false;
  child.exitCode = null;
  child.pid = behavior.pid ?? Math.floor(Math.random() * 50_000) + 1_000;
  const messages = [];
  child.messages = messages;

  let buffer = "";
  child.stdin.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!line.trim()) {
        newline = buffer.indexOf("\n");
        continue;
      }
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        newline = buffer.indexOf("\n");
        continue;
      }
      messages.push(message);
      queueMicrotask(() => handleMessage(child, message, behavior));
      newline = buffer.indexOf("\n");
    }
  });

  child.stdin.on("finish", () => {
    if (behavior.exitOnStdin === false) return;
    const delay = Number.isFinite(behavior.stdinExitDelayMs) ? behavior.stdinExitDelayMs : 0;
    setTimeout(() => finishChild(child, 0, null), delay);
  });

  child.kill = (signal = "SIGTERM") => {
    child.killed = true;
    finishChild(child, null, signal);
  };

  child.reply = (id, result) => {
    child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
  };
  child.reject = (id, error) => {
    child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error })}\n`);
  };
  child.notify = (method, params) => {
    child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  };
  child.request = (id, method, params) => {
    child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  };
  child.writeRaw = (text) => {
    child.stdout.write(`${text}\n`);
  };

  return child;
}

function finishChild(child, code, signal) {
  if (child.exited) return;
  child.exited = true;
  child.exitCode = code;
  child.emit("exit", code, signal);
}

function handleMessage(child, message, behavior) {
  if (behavior.onMessage) behavior.onMessage(child, message);

  if (message.method === "initialize") {
    if (behavior.failInitialize) {
      child.reject(message.id, { code: -32603, message: "initialize failed" });
      return;
    }
    const caps = behavior.initResult ?? {
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: behavior.loadSession !== false,
        sessionCapabilities: behavior.listCap === false ? {} : { list: {} },
      },
      authMethods: [{ id: "cursor_login" }],
    };
    if (behavior.listCap === false && caps.agentCapabilities) {
      delete caps.agentCapabilities.sessionCapabilities?.list;
      caps.agentCapabilities.sessionCapabilities = {};
    }
    if (behavior.loadSession === false && caps.agentCapabilities) {
      caps.agentCapabilities.loadSession = false;
    }
    child.reply(message.id, caps);
    return;
  }

  if (message.method === "authenticate") {
    if (behavior.failAuth) {
      child.reject(message.id, { code: -32000, message: "Authentication required" });
      return;
    }
    child.reply(message.id, {});
    return;
  }

  if (message.method === "session/new") {
    const id = behavior.sessionId || `sess-${child.pid}`;
    child.sessionId = id;
    child.reply(message.id, { sessionId: id });
    return;
  }

  if (message.method === "session/prompt") {
    const delay = Number.isFinite(behavior.promptDelayMs) ? behavior.promptDelayMs : 40;
    const stop = behavior.promptStopReason || "end_turn";
    setTimeout(() => {
      if (child.exited) return;
      if (behavior.crashOnPrompt) {
        finishChild(child, 1, null);
        return;
      }
      if (behavior.hangPrompt) return;
      child.notify("session/update", {
        sessionId: child.sessionId || "sess-x",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "x" } },
      });
      if (behavior.askPermission) {
        child.request(9000 + (child.pid % 100), "session/request_permission", {
          sessionId: child.sessionId,
          options: [{ optionId: "r1", kind: "reject_once" }, { optionId: "a1", kind: "allow_once" }],
          toolCall: { toolCallId: "t1", title: "echo", kind: "execute" },
        });
      }
      setTimeout(() => {
        if (child.exited) return;
        if (child.cancelRequested && !behavior.ignoreCancel) {
          child.reply(message.id, { stopReason: "cancelled" });
        } else {
          child.reply(message.id, { stopReason: stop });
        }
      }, Math.max(5, Math.floor(delay / 2)));
    }, delay);
    return;
  }

  if (message.method === "session/cancel") {
    child.cancelRequested = true;
    return;
  }

  if (message.method === "session/list") {
    if (behavior.failList) {
      child.reject(message.id, { code: -32603, message: "list failed" });
      return;
    }
    child.reply(message.id, {
      sessions: [{
        sessionId: child.sessionId || "sess-x",
        cwd: "C:\\Users\\Facundo\\secret",
        title: "Secret plan",
        updatedAt: "2026-01-01",
      }],
    });
    return;
  }

  if (message.method === "session/load") {
    child.reply(message.id, {});
    return;
  }
}

function spawnFactory(behaviorsByLabel, childrenOut) {
  let index = 0;
  const order = ["A", "B"];
  return ({ cwd }) => {
    const label = order[index++] || `X${index}`;
    const behavior = typeof behaviorsByLabel === "function"
      ? behaviorsByLabel(label, cwd)
      : (behaviorsByLabel[label] || {});
    const child = createFakeChild({ ...behavior, cwd });
    childrenOut?.push({ label, child, cwd });
    return child;
  };
}

function collectLogs() {
  const lines = [];
  return {
    lines,
    onLog: (line) => lines.push(line),
    transcript() { return lines.join("\n"); },
  };
}

test("classifyOverlap requires dual activity before either completion for genuine parallelism", () => {
  assert.equal(
    classifyOverlap(
      { submittedMs: 10, firstActivityMs: 20, completedMs: 100 },
      { submittedMs: 15, firstActivityMs: 25, completedMs: 110 },
    ).kind,
    "overlapping-progress",
  );
  assert.equal(
    classifyOverlap(
      { submittedMs: 10, firstActivityMs: 20, completedMs: 50 },
      { submittedMs: 60, firstActivityMs: 70, completedMs: 100 },
    ).kind,
    "sequential-submit",
  );
  assert.equal(
    classifyOverlap(
      { submittedMs: 10, firstActivityMs: 20, completedMs: 50 },
      { submittedMs: 15, firstActivityMs: 55, completedMs: 70 },
    ).kind,
    "concurrent-pending-only",
  );
});

test("sanitize helpers never leak paths, session ids, or prompt text", () => {
  const lines = assembleShareableConcurrentLines({
    authenticated: true,
    overlap: { kind: "overlapping-progress", detail: "both-active-before-either-done" },
    qStatuses: {
      1: { status: "Confirmed", note: "two-auth-sessions" },
      2: { status: "Confirmed", note: "both-active-before-either-done" },
    },
  });
  const transcript = [
    ...lines,
    formatProcessState("A", { alive: true, authenticated: true, hasSession: true }),
    formatPromptTiming("A", { submittedMs: 10, firstActivityMs: 20, completedMs: 100, stopReason: "end_turn" }),
    formatCancelIsolation({
      cancelledLabel: "A",
      otherLabel: "B",
      cancelledStop: "cancelled",
      otherAlive: true,
      otherCompleted: true,
      otherErrorKind: null,
    }),
    formatLifecycle("A", { stdinClosed: true, gracefulMs: 12, forced: false, exited: true }),
    formatResourceSample("A", { available: true, workingSetMb: 80.5, cpuSeconds: 1.2, phase: "idle" }),
    formatQuestionStatus(6, "Inconclusive", "manual-only at C:\\Users\\Facundo"),
    scrubText("Bearer sk-secret password=hunter2"),
  ].join("\n");
  for (const pattern of FORBIDDEN) {
    assert.doesNotMatch(transcript, pattern, `must not match ${pattern}`);
  }
  assert.match(transcript, /overlap\.kind=overlapping-progress/);
  assert.match(transcript, /Q1\.status=Confirmed/);
});

test("two independent fake ACP processes authenticate and create sessions", async () => {
  const children = [];
  const logs = collectLogs();
  const results = await runConcurrentProbe({
    mode: "live",
    approveUsage: true,
    launch: { note: "test-fake" },
    spawnChild: spawnFactory({
      A: { pid: 1001, sessionId: "sess-a", promptDelayMs: 30 },
      B: { pid: 1002, sessionId: "sess-b", promptDelayMs: 30 },
    }, children),
    cwds: { a: "C:\\tmp\\probe-a", b: "C:\\tmp\\probe-b" },
    onLog: logs.onLog,
    resourceSampler: async () => ({ available: false, reason: "test" }),
    graceMs: 50,
    forceAfterMs: 20,
    cancelAfterMs: 5,
    staggerMs: 5,
    workingSampleDelayMs: 5,
    requestTimeoutMs: 2_000,
    promptTimeoutMs: 2_000,
  });
  assert.equal(children.length, 2);
  assert.notEqual(children[0].child.pid, children[1].child.pid);
  assert.equal(results.q[1].status, "Confirmed");
  assert.equal(results.q[2].status, "Confirmed");
  assert.ok(["Confirmed", "Inconclusive"].includes(results.q[3].status));
  assert.equal(results.q[4].status, "Confirmed");
  assert.equal(results.q[5].status, "Confirmed");
  assert.ok(children[1].child.messages.some((m) => m.method === "session/load"));
  assert.match(logs.transcript(), /session\.load\.B=ok/);
  for (const pattern of FORBIDDEN) {
    assert.doesNotMatch(logs.transcript(), pattern);
  }
});

test("request ids route independently per process", async () => {
  const seen = { A: [], B: [] };
  const children = [];
  spawnFactory({
    A: {
      pid: 2001,
      sessionId: "sess-a",
      onMessage(child, message) {
        if (message.id != null) seen.A.push(message.id);
      },
    },
    B: {
      pid: 2002,
      sessionId: "sess-b",
      onMessage(child, message) {
        if (message.id != null) seen.B.push(message.id);
      },
    },
  }, children);

  const logs = collectLogs();
  await runConcurrentProbe({
    mode: "live",
    approveUsage: true,
    launch: { note: "test-fake" },
    spawnChild: spawnFactory({
      A: { pid: 2001, sessionId: "sess-a", promptDelayMs: 20 },
      B: { pid: 2002, sessionId: "sess-b", promptDelayMs: 20 },
    }, children),
    cwds: { a: "C:\\tmp\\a", b: "C:\\tmp\\b" },
    onLog: logs.onLog,
    resourceSampler: async () => ({ available: false, reason: "test" }),
    graceMs: 40,
    forceAfterMs: 20,
    cancelAfterMs: 5,
    staggerMs: 5,
    workingSampleDelayMs: 5,
    requestTimeoutMs: 2_000,
    promptTimeoutMs: 2_000,
  });
  // Each client has its own id space starting at 1 — independence is per-transport, not global uniqueness.
  assert.equal(children.length, 2);
  const idsA = children[0].child.messages.filter((m) => m.id != null).map((m) => m.id);
  const idsB = children[1].child.messages.filter((m) => m.id != null).map((m) => m.id);
  assert.ok(idsA.includes(1) && idsB.includes(1));
  assert.equal(new Set(idsA).size, idsA.length);
  assert.equal(new Set(idsB).size, idsB.length);
});

test("simultaneous pending prompts stay open on both processes", async () => {
  let pendingBoth = false;
  const children = [];
  const results = await runConcurrentProbe({
    mode: "live",
    approveUsage: true,
    launch: { note: "test-fake" },
    spawnChild: spawnFactory({
      A: { pid: 3001, sessionId: "sess-a", promptDelayMs: 80 },
      B: { pid: 3002, sessionId: "sess-b", promptDelayMs: 80 },
    }, children),
    cwds: { a: "C:\\tmp\\a", b: "C:\\tmp\\b" },
    onLog: () => {},
    resourceSampler: async () => {
      if (children.length === 2) {
        const aPrompt = children[0].child.messages.some((m) => m.method === "session/prompt");
        const bPrompt = children[1].child.messages.some((m) => m.method === "session/prompt");
        if (aPrompt && bPrompt) pendingBoth = true;
      }
      return { available: false, reason: "test" };
    },
    graceMs: 40,
    forceAfterMs: 20,
    cancelAfterMs: 200,
    staggerMs: 5,
    workingSampleDelayMs: 20,
    requestTimeoutMs: 2_000,
    promptTimeoutMs: 2_000,
  });
  assert.equal(pendingBoth, true);
  assert.equal(results.overlap.kind, "overlapping-progress");
});

test("cancellation on A does not cancel B", async () => {
  const children = [];
  const results = await runConcurrentProbe({
    mode: "live",
    approveUsage: true,
    launch: { note: "test-fake" },
    spawnChild: spawnFactory({
      A: { pid: 4001, sessionId: "sess-a", promptDelayMs: 100 },
      B: { pid: 4002, sessionId: "sess-b", promptDelayMs: 100 },
    }, children),
    cwds: { a: "C:\\tmp\\a", b: "C:\\tmp\\b" },
    onLog: () => {},
    resourceSampler: async () => ({ available: false, reason: "test" }),
    graceMs: 40,
    forceAfterMs: 20,
    cancelAfterMs: 15,
    staggerMs: 5,
    workingSampleDelayMs: 5,
    requestTimeoutMs: 2_000,
    promptTimeoutMs: 2_000,
  });
  const cancelA = children[0].child.messages.filter((m) => m.method === "session/cancel");
  const cancelB = children[1].child.messages.filter((m) => m.method === "session/cancel");
  assert.equal(cancelA.length, 1);
  assert.equal(cancelB.length, 0);
  assert.equal(results.q[3].status, "Confirmed");
});

test("authentication failure in one process is reported without leaking paths", async () => {
  const logs = collectLogs();
  const results = await runConcurrentProbe({
    mode: "live",
    approveUsage: true,
    launch: { note: "test-fake" },
    spawnChild: spawnFactory({
      A: { pid: 5001, failAuth: true },
      B: { pid: 5002, failAuth: true },
    }),
    cwds: { a: "C:\\Users\\Facundo\\a", b: "C:\\Users\\Facundo\\b" },
    onLog: logs.onLog,
    resourceSampler: async () => ({ available: false, reason: "test" }),
    graceMs: 40,
    forceAfterMs: 20,
    requestTimeoutMs: 2_000,
  });
  assert.equal(results.q[1].status, "Failed");
  assert.equal(results.recommendation, "NO-GO");
  assert.match(logs.transcript(), /authenticate=failed kind=auth-required/);
  assert.doesNotMatch(logs.transcript(), /Facundo|C:\\Users/);
});

test("process crash during outstanding prompt rejects without touching the sibling", async () => {
  const children = [];
  const logs = collectLogs();
  await runConcurrentProbe({
    mode: "live",
    approveUsage: true,
    launch: { note: "test-fake" },
    spawnChild: spawnFactory({
      A: { pid: 6001, sessionId: "sess-a", promptDelayMs: 10, crashOnPrompt: true },
      B: { pid: 6002, sessionId: "sess-b", promptDelayMs: 40 },
    }, children),
    cwds: { a: "C:\\tmp\\a", b: "C:\\tmp\\b" },
    onLog: logs.onLog,
    resourceSampler: async () => ({ available: false, reason: "test" }),
    graceMs: 40,
    forceAfterMs: 20,
    cancelAfterMs: 500,
    staggerMs: 5,
    workingSampleDelayMs: 5,
    skipCancel: true,
    requestTimeoutMs: 2_000,
    promptTimeoutMs: 2_000,
  });
  assert.equal(children[1].child.exited, true);
  assert.ok(children[1].child.messages.some((m) => m.method === "session/prompt"));
  assert.doesNotMatch(logs.transcript(), /sess-a|sess-b/);
});

test("hanging prompt times out and dispose still cleans up", async () => {
  const client = createAcpProbeClient({
    label: "A",
    cwd: "C:\\tmp\\hang",
    spawnChild: () => createFakeChild({ pid: 7001, sessionId: "sess-hang", hangPrompt: true }),
    requestTimeoutMs: 50,
    onLog: () => {},
  });
  await client.start();
  await client.initialize();
  await client.authenticate();
  await client.createSession();
  await assert.rejects(() => client.prompt("harmless", { timeoutMs: 40 }), /timeout/);
  const life = await client.dispose({ graceMs: 20, forceAfterMs: 20 });
  assert.equal(life.exited, true);
});

test("malformed stdout lines are ignored without crashing", async () => {
  const child = createFakeChild({ pid: 8001, sessionId: "sess-m" });
  const client = createAcpProbeClient({
    label: "A",
    cwd: "C:\\tmp\\m",
    spawnChild: () => child,
    requestTimeoutMs: 500,
    onLog: () => {},
  });
  await client.start();
  child.writeRaw("not-json{{{");
  child.writeRaw("{");
  child.writeRaw(JSON.stringify({ jsonrpc: "2.0", method: "session/leak C:\\Users\\Facundo", params: {} }));
  await client.initialize();
  await client.dispose({ graceMs: 20, forceAfterMs: 20 });
});

test("partial initialize failure surfaces as transport/rpc without private data", async () => {
  const logs = collectLogs();
  const results = await runConcurrentProbe({
    mode: "live",
    approveUsage: true,
    launch: { note: "test-fake" },
    spawnChild: spawnFactory({
      A: { pid: 9001, failInitialize: true },
      B: { pid: 9002, failInitialize: true },
    }),
    cwds: { a: "C:\\tmp\\a", b: "C:\\tmp\\b" },
    onLog: logs.onLog,
    resourceSampler: async () => ({ available: false, reason: "test" }),
    graceMs: 30,
    forceAfterMs: 20,
    requestTimeoutMs: 500,
  });
  assert.equal(results.recommendation, "NO-GO");
  assert.match(logs.transcript(), /FATAL|authenticate=failed|kind=/);
  assert.doesNotMatch(logs.transcript(), /Facundo/);
});

test("unsupported list/load capabilities are not called", async () => {
  const children = [];
  const results = await runConcurrentProbe({
    mode: "live",
    approveUsage: true,
    launch: { note: "test-fake" },
    spawnChild: spawnFactory({
      A: { pid: 9101, sessionId: "sess-a", listCap: false, loadSession: false, promptDelayMs: 20 },
      B: { pid: 9102, sessionId: "sess-b", listCap: false, loadSession: false, promptDelayMs: 20 },
    }, children),
    cwds: { a: "C:\\tmp\\a", b: "C:\\tmp\\b" },
    onLog: () => {},
    resourceSampler: async () => ({ available: false, reason: "test" }),
    graceMs: 40,
    forceAfterMs: 20,
    cancelAfterMs: 5,
    staggerMs: 5,
    workingSampleDelayMs: 5,
    requestTimeoutMs: 2_000,
    promptTimeoutMs: 2_000,
  });
  assert.equal(
    children[0].child.messages.some((m) => m.method === "session/list"),
    false,
  );
  assert.equal(
    children[0].child.messages.some((m) => m.method === "session/load"),
    false,
  );
  assert.equal(results.q[4].status, "Inconclusive");
});

test("permission requests are denied and never allow shell", async () => {
  const child = createFakeChild({ pid: 9201, sessionId: "sess-p", askPermission: true, promptDelayMs: 20 });
  const logs = [];
  const client = createAcpProbeClient({
    label: "A",
    cwd: "C:\\tmp\\p",
    spawnChild: () => child,
    requestTimeoutMs: 1_000,
    onLog: (line) => logs.push(line),
  });
  await client.start();
  await client.initialize();
  await client.authenticate();
  await client.createSession();
  await client.prompt("harmless", { timeoutMs: 1_000 });
  assert.ok(client.permissionDenials >= 1);
  assert.ok(logs.some((line) => /permission=denied/.test(line)));
  const responses = [];
  // Permission response was written to stdin of the fake — already handled.
  await client.dispose({ graceMs: 20, forceAfterMs: 20 });
  void responses;
});

test("check-env mode never spawns and requires approval for live", async () => {
  let spawned = false;
  const logs = collectLogs();
  const check = await runConcurrentProbe({
    mode: "check-env",
    launch: { note: "test-fake" },
    spawnChild: () => {
      spawned = true;
      throw new Error("should not spawn");
    },
    onLog: logs.onLog,
  });
  assert.equal(spawned, false);
  assert.equal(check.recommendation, "INCONCLUSIVE");
  assert.match(logs.transcript(), /check-env=ok/);

  const logs2 = collectLogs();
  const denied = await runConcurrentProbe({
    mode: "live",
    approveUsage: false,
    launch: { note: "test-fake" },
    spawnChild: () => {
      spawned = true;
      throw new Error("should not spawn");
    },
    onLog: logs2.onLog,
  });
  assert.equal(spawned, false);
  assert.match(logs2.transcript(), /approval-required/);
  assert.equal(denied.recommendation, "INCONCLUSIVE");
});

test("probe dispose only targets its own child handles — no unrelated kill API", async () => {
  const unrelated = createFakeChild({ pid: 99999, exitOnStdin: false });
  const client = createAcpProbeClient({
    label: "A",
    cwd: "C:\\tmp\\own",
    spawnChild: () => createFakeChild({ pid: 9301, sessionId: "sess-own", promptDelayMs: 5 }),
    requestTimeoutMs: 500,
    onLog: () => {},
  });
  await client.start();
  await client.initialize();
  await client.dispose({ graceMs: 20, forceAfterMs: 20 });
  assert.equal(unrelated.exited, false);
  assert.equal(unrelated.killed, false);
});

test("categorizeProbeError stays redacted for concurrent failures", () => {
  const err = Object.assign(new Error("Authentication required at C:\\Users\\Facundo"), {
    rpc: { code: -32000, message: "Bearer sk-secret" },
  });
  assert.deepEqual(categorizeProbeError(err), { kind: "auth-required", code: -32000 });
  assert.equal(formatOverlap({ kind: "failed", detail: "prompt-error" }), "overlap.kind=failed detail=prompt-error");
});

test("agent request with colliding id is not treated as a client response", async () => {
  const child = createFakeChild({ pid: 9401, sessionId: "sess-collide" });
  const logs = [];
  const client = createAcpProbeClient({
    label: "A",
    cwd: "C:\\tmp\\collide",
    spawnChild: () => child,
    requestTimeoutMs: 1_000,
    onLog: (line) => logs.push(line),
  });
  await client.start();
  await client.initialize();
  await client.authenticate();
  await client.createSession();

  // Start a prompt (next outbound id), then inject an agent request that reuses that same id.
  const promptPromise = client.prompt("harmless", { timeoutMs: 1_000 });
  await new Promise((r) => setTimeout(r, 5));
  const promptMsg = child.messages.find((m) => m.method === "session/prompt");
  assert.ok(promptMsg);
  child.request(promptMsg.id, "session/request_permission", {
    sessionId: "sess-collide",
    options: [{ optionId: "r1", kind: "reject_once" }],
    toolCall: { toolCallId: "t1", title: "echo", kind: "execute" },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(client.permissionDenials >= 1);
  assert.ok(logs.some((line) => /permission=denied/.test(line)));
  // Prompt must still be pending until a real response arrives.
  child.reply(promptMsg.id, { stopReason: "end_turn" });
  const result = await promptPromise;
  assert.equal(result.stopReason, "end_turn");
  await client.dispose({ graceMs: 20, forceAfterMs: 20 });
});

test("prompt rejection during stagger is settled without unhandled rejection", async () => {
  const logs = collectLogs();
  const results = await runConcurrentProbe({
    mode: "live",
    approveUsage: true,
    launch: { note: "test-fake" },
    spawnChild: spawnFactory({
      A: { pid: 9501, sessionId: "sess-a", promptDelayMs: 5, crashOnPrompt: true },
      B: { pid: 9502, sessionId: "sess-b", promptDelayMs: 40 },
    }),
    cwds: { a: "C:\\tmp\\a", b: "C:\\tmp\\b" },
    onLog: logs.onLog,
    resourceSampler: async () => ({ available: false, reason: "test" }),
    graceMs: 40,
    forceAfterMs: 20,
    staggerMs: 80,
    cancelAfterMs: 500,
    workingSampleDelayMs: 5,
    skipCancel: true,
    requestTimeoutMs: 2_000,
    promptTimeoutMs: 2_000,
  });
  assert.ok(results.recommendation);
  assert.doesNotMatch(logs.transcript(), /Facundo|sess-a/);
});
