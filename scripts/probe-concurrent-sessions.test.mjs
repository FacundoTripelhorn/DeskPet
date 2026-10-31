import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import {
  categorizeProbeError,
  classifyCancelIsolation,
  classifyLifecycle,
  classifyOverlap,
  classifyRestore,
  combineQ4,
  decideRecommendation,
  formatCancelIsolation,
  formatDiscovery,
  formatLifecycle,
  formatOverlap,
  formatProcessState,
  formatPromptTiming,
  formatQuestionStatus,
  formatRecommendation,
  formatResourceSample,
  formatRestore,
  overlapStatus,
  scrubText,
  summarizeDiscovery,
} from "./probe-concurrent-sanitize.mjs";
import { createAcpProbeClient } from "./probe-concurrent-client.mjs";
import { runConcurrentProbe } from "./probe-concurrent-sessions.mjs";

const unhandled = [];
process.on("unhandledRejection", (reason) => unhandled.push(reason));

const FORBIDDEN = [
  /sess-[A-D]-[0-9a-f]{8}/,
  /C:\\Users/,
  /\/Users\//,
  /Facundo/,
  /Bearer\s+sk-/,
  /password=hunter2/,
  /Secret plan/,
  /Private history/,
  /Count from 1/,
  /READY/,
  /probe-[ab]-workdir/,
];

const LABELS = ["A", "B", "C", "D"];

/**
 * A world of fake `agent acp` processes sharing one session store (like Cursor's local chats).
 * Behaviors are per label in spawn order: A, B (originals), then C, D (fresh restorers).
 */
function createFakeWorld(behaviors = {}) {
  const world = { children: [], sessions: new Map(), events: [] };
  let pidSeq = 40_000;

  world.spawn = ({ cwd }) => {
    const label = LABELS[world.children.length] ?? `X${world.children.length}`;
    const behavior = { ...(behaviors.all ?? {}), ...(behaviors[label] ?? {}) };
    const child = createFakeChild(world, label, cwd, behavior, pidSeq++);
    world.children.push(child);
    world.events.push(`spawn:${label}`);
    return child;
  };
  world.byLabel = (label) => world.children.find((child) => child.label === label);
  return world;
}

function createFakeChild(world, label, cwd, behavior, pid) {
  const child = new EventEmitter();
  child.label = label;
  child.cwd = cwd;
  child.pid = pid;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.killed = false;
  child.exited = false;
  child.messages = [];
  child.answers = [];
  const timers = new Set();
  let active = null;

  const later = (ms, fn) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!child.exited) fn();
    }, ms);
    timers.add(timer);
    return timer;
  };
  const send = (message) => {
    if (!child.exited) child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  child.finish = (code, signal) => {
    if (child.exited) return;
    child.exited = true;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    world.events.push(`exit:${label}`);
    setImmediate(() => child.emit("exit", code, signal));
  };
  child.signals = [];
  child.kill = (signal = "SIGTERM") => {
    child.killed = true;
    child.signals.push(signal);
    if (behavior.ignoreAllSignals) return true; // survives even the final forced termination
    if (behavior.ignoreSigterm && signal !== "SIGKILL") return true;
    child.finish(null, signal);
    return true;
  };
  child.stdin.on("finish", () => {
    if (behavior.exitOnStdin === false) return;
    later(behavior.stdinExitDelayMs ?? 1, () => child.finish(0, null));
  });

  const update = (sessionId, sessionUpdate, extra = {}) => send({
    method: "session/update",
    params: { sessionId, update: { sessionUpdate, ...extra } },
  });

  function endPrompt(stopReason) {
    if (!active) return;
    const { id } = active;
    for (const timer of active.timers) clearTimeout(timer);
    active = null;
    send({ id, result: { stopReason } });
  }

  function startPrompt(message) {
    const text = message.params?.prompt?.[0]?.text ?? "";
    const kind = /300/.test(text) ? "long" : /READY/.test(text) ? "harmless" : "slow";
    const plan = { chunks: kind === "long" ? 30 : kind === "harmless" ? 1 : 4, chunkMs: 10, firstMs: 5, ...(behavior.prompt ?? {}), ...(behavior[kind] ?? {}) };
    const sessionId = message.params?.sessionId;
    if (plan.crash) {
      later(plan.crashMs ?? 5, () => child.finish(1, null));
      return;
    }
    if (plan.error) {
      later(1, () => send({ id: message.id, error: plan.error }));
      return;
    }
    if (plan.stdoutError) {
      // The read side fails asynchronously (EIO) while the request is pending; readline re-emits it.
      later(plan.stdoutErrorMs ?? 5, () => child.stdout.destroy(Object.assign(new Error("read EIO C:\\Users\\Facundo\\agent sess-A-abcdef00"), { code: "EIO" })));
      return;
    }
    if (plan.stdinError) {
      // The pipe breaks asynchronously while the request is pending.
      later(plan.stdinErrorMs ?? 5, () => child.stdin.emit("error", Object.assign(new Error("write EPIPE C:\\Users\\Facundo\\agent"), { code: "EPIPE" })));
      return;
    }
    active = { id: message.id, timers: new Set(), sessionId, plan };
    const prompt = active;
    if (plan.hang) return;
    // Non-progress update: must never count as provider progress.
    update(sessionId, "available_commands_update", { availableCommands: [] });
    if (plan.permission) {
      send({
        id: message.id, // colliding id on purpose
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: { toolCallId: "t1", title: "rm -rf C:\\Users\\Facundo", kind: "execute" },
          options: [{ optionId: "a1", kind: "allow_once" }, { optionId: "r1", kind: "reject_once" }],
        },
      });
    }
    if (plan.malformed) {
      child.stdout.write("not json C:\\Users\\Facundo\\leak\n");
      child.stdout.write("[1,2]\n");
      send({ id: 99_999, result: { leaked: "C:\\Users\\Facundo" } });
      update("someone-elses-session", "agent_message_chunk", { content: { type: "text", text: "Private history" } });
    }
    const total = plan.noProgress ? 0 : plan.chunks;
    for (let n = 1; n <= total; n += 1) {
      const timer = setTimeout(() => {
        if (active !== prompt) return;
        update(sessionId, "agent_message_chunk", { content: { type: "text", text: `${n}\n` } });
        child.progressSent = (child.progressSent ?? 0) + 1;
        if (plan.crashAfterChunk === n) child.finish(1, null);
      }, plan.firstMs + n * plan.chunkMs);
      prompt.timers.add(timer);
    }
    const doneTimer = setTimeout(() => {
      if (active === prompt) endPrompt(plan.stopReason ?? "end_turn");
    }, plan.firstMs + (total + 1) * plan.chunkMs);
    prompt.timers.add(doneTimer);
  }

  let buffer = "";
  child.stdin.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      child.messages.push(message);
      queueMicrotask(() => handle(message));
    }
  });

  function handle(message) {
    if (child.exited) return;
    if (message.method == null) {
      child.answers.push(message);
      return;
    }
    switch (message.method) {
      case "initialize": {
        if (behavior.failInitialize) {
          later(1, () => send({ id: message.id, error: { code: -32603, message: "initialize failed at C:\\Users\\Facundo" } }));
          return;
        }
        const agentCapabilities = {
          loadSession: behavior.loadSession !== false,
          sessionCapabilities: behavior.listCap === false ? {} : { list: {} },
        };
        later(1, () => send({ id: message.id, result: { protocolVersion: 1, agentCapabilities, authMethods: [{ id: "cursor_login" }] } }));
        return;
      }
      case "authenticate":
        later(1, () => {
          if (behavior.failAuth) send({ id: message.id, error: { code: -32000, message: "Authentication required" } });
          else send({ id: message.id, result: {} });
        });
        return;
      case "session/new": {
        const sessionId = behavior.sessionId ?? `sess-${label}-${(0xabcdef00 + world.sessions.size).toString(16)}`;
        world.sessions.set(sessionId, { cwd: message.params.cwd, title: "Secret plan" });
        later(1, () => send({ id: message.id, result: { sessionId } }));
        return;
      }
      case "session/prompt":
        startPrompt(message);
        return;
      case "session/cancel":
        if (active && !(active.plan.ignoreCancel)) {
          const prompt = active;
          later(2, () => { if (active === prompt) endPrompt("cancelled"); });
        }
        if (behavior.cancelHitsOther) {
          const other = world.children.find((candidate) => candidate !== child && !candidate.exited);
          other?.forceCancel();
        }
        return;
      case "session/list": {
        const pageSize = behavior.pageSize ?? 50;
        const all = [
          { sessionId: "ide-private-1", cwd: "C:\\Users\\Facundo\\elsewhere", title: "Private history" },
          ...[...world.sessions.entries()]
            .filter(([id]) => !(behavior.listOmit ?? []).some((prefix) => id.startsWith(`sess-${prefix}-`)))
            .map(([sessionId, entry]) => ({
              sessionId,
              cwd: behavior.listWrongCwd ? "C:\\Users\\Facundo\\wrong" : entry.cwd,
              title: entry.title,
              updatedAt: "2026-10-29T00:00:00Z",
            })),
        ];
        const offset = Number(message.params?.cursor ?? 0) || 0;
        const page = all.slice(offset, offset + pageSize);
        const next = behavior.loopCursor ? "0" : offset + pageSize < all.length ? String(offset + pageSize) : undefined;
        later(1, () => send({ id: message.id, result: next ? { sessions: page, nextCursor: next } : { sessions: page } }));
        return;
      }
      case "session/load": {
        const sessionId = message.params?.sessionId;
        if (behavior.loadError || !world.sessions.has(sessionId)) {
          later(1, () => send({ id: message.id, error: behavior.loadError ?? { code: -32602, message: "Session not found C:\\Users\\Facundo" } }));
          return;
        }
        if (!behavior.noReplay) {
          update(sessionId, "user_message_chunk", { content: { type: "text", text: "Private history" } });
          update(sessionId, "agent_message_chunk", { content: { type: "text", text: "Private history" } });
        }
        later(2, () => send({ id: message.id, result: {} }));
        return;
      }
      default:
        if (message.id != null) send({ id: message.id, error: { code: -32601, message: "Method not found" } });
    }
  }

  child.forceCancel = () => {
    if (active) endPrompt("cancelled");
  };
  child.reply = (id, result) => send({ id, result });
  child.notify = (method, params) => send({ method, params });
  child.request = (id, method, params) => send({ id, method, params });
  return child;
}

function collectLogs() {
  const lines = [];
  return { lines, onLog: (line) => lines.push(line), transcript: () => lines.join("\n") };
}

const FAST = {
  graceMs: 40,
  forceAfterMs: 20,
  staggerMs: 2,
  workingSampleWaitMs: 1_000,
  cancelWaitMs: 1_000,
  pollMs: 2,
  requestTimeoutMs: 1_000,
  promptTimeoutMs: 1_000,
};

async function runProbe(behaviors = {}, { spawnHook, ...extra } = {}) {
  const world = createFakeWorld(behaviors);
  spawnHook?.(world);
  const logs = collectLogs();
  const results = await runConcurrentProbe({
    mode: "live",
    approveUsage: true,
    launch: { note: "test-fake" },
    spawnChild: world.spawn,
    cwds: { a: "C:\\Users\\Facundo\\probe-a-workdir", b: "C:\\Users\\Facundo\\probe-b-workdir" },
    onLog: logs.onLog,
    resourceSampler: async (pid, phase) => ({ available: false, reason: "test", phase }),
    ...FAST,
    ...extra,
  });
  return { world, logs, results };
}

function assertRedacted(transcript) {
  for (const pattern of FORBIDDEN) assert.doesNotMatch(transcript, pattern, `must not match ${pattern}`);
}

/** Manually driven fake for exact clock control. */
function manualChild(pid) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.messages = [];
  child.exited = false;
  let buffer = "";
  child.stdin.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    for (let i = buffer.indexOf("\n"); i !== -1; i = buffer.indexOf("\n")) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      if (line.trim()) child.messages.push(JSON.parse(line));
    }
  });
  child.stdin.on("finish", () => {
    child.exited = true;
    setImmediate(() => child.emit("exit", 0, null));
  });
  child.kill = () => {
    child.exited = true;
    setImmediate(() => child.emit("exit", null, "SIGTERM"));
  };
  child.send = (message) => child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  child.last = (method) => child.messages.filter((m) => m.method === method).at(-1);
  return child;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

async function readyManualClient(label, child, clock) {
  const client = createAcpProbeClient({ label, cwd: `C:\\tmp\\${label}`, spawnChild: () => child, now: clock.now, requestTimeoutMs: 1_000 });
  await client.start();
  const init = client.initialize();
  await tick();
  child.send({ id: child.last("initialize").id, result: { agentCapabilities: { loadSession: true } } });
  await init;
  const auth = client.authenticate();
  await tick();
  child.send({ id: child.last("authenticate").id, result: {} });
  await auth;
  const created = client.createSession();
  await tick();
  child.send({ id: child.last("session/new").id, result: { sessionId: `sess-${label}-00000000` } });
  await created;
  return client;
}

// ---------------------------------------------------------------------------------------------
// Finding 1 — one clock, progress separate from completion
// ---------------------------------------------------------------------------------------------

test("classifyOverlap: overlapping progress on a shared clock", () => {
  const a = { submittedMs: 10, firstProgressMs: 20, completedMs: 100, stopReason: "end_turn" };
  const b = { submittedMs: 15, firstProgressMs: 25, completedMs: 110, stopReason: "end_turn" };
  assert.equal(classifyOverlap(a, b).kind, "overlapping-progress");
  assert.equal(overlapStatus(classifyOverlap(a, b)), "Confirmed");
});

test("classifyOverlap: completion is never progress; missing progress is inconclusive", () => {
  const a = { submittedMs: 10, firstProgressMs: null, completedMs: 100, stopReason: "end_turn" };
  const b = { submittedMs: 15, firstProgressMs: null, completedMs: 110, stopReason: "end_turn" };
  const result = classifyOverlap(a, b);
  assert.deepEqual(result, { kind: "incomplete", detail: "missing-progress" });
  assert.equal(overlapStatus(result), "Inconclusive");
});

test("classifyOverlap: sequential, non-overlapping, errors and unexpected stops", () => {
  const done = (s, p, c) => ({ submittedMs: s, firstProgressMs: p, completedMs: c, stopReason: "end_turn" });
  assert.equal(classifyOverlap(done(10, 20, 50), done(60, 70, 100)).kind, "sequential-submit");
  assert.equal(classifyOverlap(done(10, 20, 50), done(15, 55, 70)).kind, "concurrent-pending-only");
  assert.equal(classifyOverlap({ ...done(10, 20, 50), errorKind: "rpc-error" }, done(15, 20, 60)).kind, "failed");
  assert.equal(overlapStatus({ kind: "failed" }), "Failed");
  assert.equal(classifyOverlap({ ...done(10, 20, 50), stopReason: "cancelled" }, done(15, 20, 60)).detail, "unexpected-stop-reason");
  assert.equal(classifyOverlap({ submittedMs: 10 }, { submittedMs: 12 }).detail, "missing-completion");
});

test("different process start times cannot produce false overlap", async () => {
  let t = 0;
  const clock = { now: () => t };
  const childA = manualChild(1);
  const childB = manualChild(2);
  const origin = clock.now();

  const a = await readyManualClient("A", childA, clock);
  t = 100;
  const promptA = a.prompt("slow");
  await tick();
  const idA = childA.last("session/prompt").id;
  t = 150;
  childA.send({ method: "session/update", params: { sessionId: "sess-A-00000000", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "1" } } } });
  await tick();
  t = 200;
  childA.send({ id: idA, result: { stopReason: "end_turn" } });
  await promptA;

  // B's process starts 10 s later. Relative to its own start, its prompt would look identical
  // to A's (100/150/200) — which the old per-process origin misread as overlap.
  t = 10_000;
  const b = await readyManualClient("B", childB, clock);
  t = 10_100;
  const promptB = b.prompt("slow");
  await tick();
  const idB = childB.last("session/prompt").id;
  t = 10_150;
  childB.send({ method: "session/update", params: { sessionId: "sess-B-00000000", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "1" } } } });
  await tick();
  t = 10_200;
  childB.send({ id: idB, result: { stopReason: "end_turn" } });
  await promptB;

  const timingA = a.timing(origin);
  const timingB = b.timing(origin);
  assert.equal(timingA.submittedMs, 100);
  assert.equal(timingB.submittedMs, 10_100);
  assert.equal(classifyOverlap(timingA, timingB).kind, "sequential-submit");
  await a.dispose({ graceMs: 20, forceAfterMs: 10 });
  await b.dispose({ graceMs: 20, forceAfterMs: 10 });
});

test("non-progress updates (available_commands_update) do not count as progress", async () => {
  let t = 0;
  const clock = { now: () => t };
  const child = manualChild(3);
  const client = await readyManualClient("A", child, clock);
  t = 10;
  const prompt = client.prompt("slow");
  await tick();
  child.send({ method: "session/update", params: { sessionId: "sess-A-00000000", update: { sessionUpdate: "available_commands_update" } } });
  await tick();
  t = 50;
  child.send({ id: child.last("session/prompt").id, result: { stopReason: "end_turn" } });
  const turn = await prompt;
  assert.equal(turn.firstProgressAt, null);
  assert.equal(client.timing(0).firstProgressMs, null);
  assert.equal(client.timing(0).completedMs, 50);
  await client.dispose({ graceMs: 20, forceAfterMs: 10 });
});

test("the working resource sample waits until both sessions are streaming", async () => {
  const phases = [];
  let world = null;
  const progressAtSample = [];
  const { results } = await runProbe({ all: { slow: { firstMs: 80, chunks: 3 } } }, {
    resourceSampler: async (pid, phase) => {
      phases.push(phase);
      if (phase === "working") {
        progressAtSample.push(world.children.slice(0, 2).every((child) => (child.progressSent ?? 0) >= 1));
      }
      return { available: true, workingSetMb: 100, cpuSeconds: 1, phase };
    },
    spawnHook: (w) => { world = w; },
  });
  assert.deepEqual(phases.filter((phase) => phase.startsWith("working")), ["working", "working"]);
  assert.ok(progressAtSample.every(Boolean));
  assert.equal(results.q[7].status, "Measured");
});

test("two prompts that complete without progress events do not confirm Q2", async () => {
  const phases = [];
  const { results } = await runProbe({ all: { slow: { noProgress: true } } }, {
    resourceSampler: async (pid, phase) => { phases.push(phase); return { available: false, reason: "test", phase }; },
  });
  // Without progress the working sample is labelled unconfirmed, never "working".
  assert.equal(phases.includes("working"), false);
  assert.equal(results.overlap.kind, "incomplete");
  assert.equal(results.overlap.detail, "missing-progress");
  assert.equal(results.q[2].status, "Inconclusive");
  assert.notEqual(results.recommendation, "GO");
});

// ---------------------------------------------------------------------------------------------
// Full run, request shapes (Finding 5), restoration in fresh processes (Finding 2)
// ---------------------------------------------------------------------------------------------

test("full successful fake run confirms Q1–Q5 and recommends GO with redacted output", async () => {
  const { world, logs, results } = await runProbe();
  for (const id of [1, 2, 3, 4, 5]) assert.equal(results.q[id].status, "Confirmed", `Q${id}: ${results.q[id].note}`);
  assert.equal(results.recommendation, "GO");
  assert.deepEqual(results.blocking, []);
  assert.match(logs.transcript(), /recommendation=GO blocking=none q6=manual-risk-open/);
  assert.match(logs.transcript(), /Q6\.status=Inconclusive/);
  assertRedacted(logs.transcript());
  assert.equal(world.children.length, 4);
});

test("session/new and session/load use the production request shapes", async () => {
  const { world } = await runProbe();
  const [a, b, c, d] = world.children;
  assert.deepEqual(a.messages.find((m) => m.method === "session/new").params, { cwd: "C:\\Users\\Facundo\\probe-a-workdir", mcpServers: [] });
  assert.deepEqual(b.messages.find((m) => m.method === "session/new").params, { cwd: "C:\\Users\\Facundo\\probe-b-workdir", mcpServers: [] });
  const [idA, idB] = [...world.sessions.keys()];
  assert.deepEqual(c.messages.find((m) => m.method === "session/load").params, { cwd: "C:\\Users\\Facundo\\probe-a-workdir", mcpServers: [], sessionId: idA });
  assert.deepEqual(d.messages.find((m) => m.method === "session/load").params, { cwd: "C:\\Users\\Facundo\\probe-b-workdir", mcpServers: [], sessionId: idB });
  assert.equal(c.cwd, a.cwd);
  assert.equal(d.cwd, b.cwd);
});

test("restoration happens in fresh processes only after the originals exited", async () => {
  const { world } = await runProbe();
  const order = world.events;
  assert.ok(order.indexOf("exit:A") < order.indexOf("spawn:C"));
  assert.ok(order.indexOf("exit:B") < order.indexOf("spawn:C"));
  assert.equal(world.byLabel("A").messages.some((m) => m.method === "session/load"), false);
  assert.equal(world.byLabel("B").messages.some((m) => m.method === "session/load"), false);
  // A restorer never creates a session of its own.
  assert.equal(world.byLabel("C").messages.some((m) => m.method === "session/new"), false);
  // Restoration is verified with a follow-up prompt on the loaded session.
  assert.ok(world.byLabel("C").messages.some((m) => m.method === "session/prompt"));
});

test("discovery follows nextCursor pagination to find both sessions", async () => {
  const { world, logs, results } = await runProbe({ A: { pageSize: 1 } });
  const lists = world.byLabel("A").messages.filter((m) => m.method === "session/list");
  assert.ok(lists.length >= 3);
  assert.deepEqual(lists[0].params, {});
  assert.equal(lists[1].params.cursor, "1");
  assert.equal(results.discovery.status, "Confirmed");
  assert.equal(results.q[4].status, "Confirmed");
  assertRedacted(logs.transcript());
});

test("a repeating nextCursor is bounded", async () => {
  const { world, results } = await runProbe({ A: { pageSize: 1, loopCursor: true } }, { maxListPages: 4 });
  const lists = world.byLabel("A").messages.filter((m) => m.method === "session/list");
  assert.ok(lists.length <= 4);
  assert.equal(results.q[4].status, "Inconclusive");
});

test("a probe session missing from session/list leaves Q4 inconclusive", async () => {
  const { results } = await runProbe({ A: { listOmit: ["B"] } });
  assert.equal(results.discovery.detail, "probe-session-missing-from-list");
  assert.equal(results.discovery.found.A, true);
  assert.equal(results.discovery.found.B, undefined);
  assert.equal(results.q[4].status, "Inconclusive");
  assert.equal(results.recommendation, "INCONCLUSIVE");
});

test("a listed session with the wrong cwd is not confirmed", async () => {
  const { results } = await runProbe({ A: { listWrongCwd: true } });
  assert.equal(results.discovery.detail, "listed-cwd-mismatch");
  assert.equal(results.q[4].status, "Inconclusive");
});

test("unsupported list/load capabilities are not called and stay inconclusive", async () => {
  const { world, results } = await runProbe({ all: { listCap: false, loadSession: false } });
  for (const child of world.children) {
    assert.equal(child.messages.some((m) => m.method === "session/list"), false);
    assert.equal(child.messages.some((m) => m.method === "session/load"), false);
  }
  assert.equal(results.discovery.detail, "list-not-advertised");
  assert.equal(results.restores.C.detail, "load-not-advertised");
  assert.equal(results.q[4].status, "Inconclusive");
  assert.equal(results.recommendation, "INCONCLUSIVE");
});

test("a session/load failure in the fresh process is a restore failure and NO-GO", async () => {
  const { logs, results } = await runProbe({ C: { loadError: { code: -32603, message: "store locked C:\\Users\\Facundo" } } });
  assert.equal(results.restores.C.status, "Failed");
  assert.equal(results.q[4].status, "Failed");
  assert.equal(results.recommendation, "NO-GO");
  assertRedacted(logs.transcript());
});

test("a load without history replay is not confirmed", async () => {
  const { results } = await runProbe({ D: { noReplay: true } });
  assert.equal(results.restores.D.detail, "no-history-replay");
  assert.equal(results.q[4].status, "Inconclusive");
});

test("summarizeDiscovery compares ids internally and reports only booleans", () => {
  const summary = summarizeDiscovery({
    pages: [{ sessions: [{ sessionId: "x", cwd: "/a" }, { sessionId: "sess-A-1", cwd: "/a" }] }],
    exhausted: true,
    expected: { A: { sessionId: "sess-A-1", cwd: "/a" }, B: { sessionId: "sess-B-1", cwd: "/b" } },
  });
  assert.equal(summary.found.A, true);
  assert.equal(summary.status, "Inconclusive");
  const line = formatDiscovery(summary);
  assert.doesNotMatch(line, /sess-|\/a|\/b/);
  assert.match(line, /found\.A=true .*found\.B=false/);
});

test("combineQ4 and classifyRestore are conservative", () => {
  const ok = { status: "Confirmed", detail: "x" };
  assert.equal(combineQ4(ok, [ok, ok]).status, "Confirmed");
  assert.equal(combineQ4(ok, [ok]).status, "Inconclusive");
  assert.equal(combineQ4({ status: "Inconclusive", detail: "page-limit-reached" }, [ok, ok]).status, "Inconclusive");
  assert.equal(combineQ4(ok, [ok, { status: "Failed", detail: "load-error-rpc-error" }]).status, "Failed");
  assert.equal(classifyRestore({ loadAdvertised: true, loaded: true, replayEvents: 2, followUpStopReason: "end_turn" }).status, "Confirmed");
  assert.equal(classifyRestore({ loadAdvertised: true, loadErrorKind: "auth-required" }).status, "Inconclusive");
  assert.equal(classifyRestore({ loadAdvertised: true, loadErrorKind: "rpc-error" }).status, "Failed");
  assert.equal(classifyRestore({ setupErrorKind: "rpc-error" }).status, "Inconclusive");
  assert.equal(classifyRestore({ loadAdvertised: true, loaded: true, replayEvents: 2, followUpErrorKind: "transport" }).status, "Failed");
  assert.equal(classifyRestore({ loadAdvertised: true, loaded: true, replayEvents: 2 }).status, "Inconclusive");
});

// ---------------------------------------------------------------------------------------------
// Finding 3 — decision matrix
// ---------------------------------------------------------------------------------------------

const ALL_CONFIRMED = Object.fromEntries([1, 2, 3, 4, 5].map((id) => [id, { status: "Confirmed" }]));

test("decision matrix: all required Confirmed is GO", () => {
  const result = decideRecommendation({ ...ALL_CONFIRMED, 6: { status: "Inconclusive" }, 7: { status: "Not measured" } });
  assert.equal(result.decision, "GO");
  assert.equal(result.q6, "manual-risk-open");
  assert.match(formatRecommendation(result), /recommendation=GO blocking=none q6=manual-risk-open/);
});

for (const id of [1, 2, 3, 4, 5]) {
  test(`decision matrix: Q${id} Failed is NO-GO`, () => {
    const result = decideRecommendation({ ...ALL_CONFIRMED, [id]: { status: "Failed" } });
    assert.equal(result.decision, "NO-GO");
    assert.deepEqual(result.blocking, [`Q${id}`]);
  });
  test(`decision matrix: Q${id} Inconclusive is INCONCLUSIVE`, () => {
    const result = decideRecommendation({ ...ALL_CONFIRMED, [id]: { status: "Inconclusive" } });
    assert.equal(result.decision, "INCONCLUSIVE");
    assert.deepEqual(result.blocking, [`Q${id}`]);
  });
}

test("decision matrix: a Failed outranks Inconclusive; Q6/Q7 never decide", () => {
  assert.equal(decideRecommendation({ 1: { status: "Inconclusive" }, 4: { status: "Failed" } }).decision, "NO-GO");
  assert.equal(decideRecommendation({ ...ALL_CONFIRMED, 6: { status: "Failed" }, 7: { status: "Measured" } }).decision, "GO");
  assert.equal(decideRecommendation({}).decision, "INCONCLUSIVE");
});

test("classifyLifecycle: forced cleanup is never Confirmed; a live process is Failed", () => {
  const graceful = { started: true, exited: true, forced: false };
  assert.equal(classifyLifecycle([graceful, graceful]).status, "Confirmed");
  assert.equal(classifyLifecycle([graceful, { started: true, exited: true, forced: true }]).status, "Inconclusive");
  assert.equal(classifyLifecycle([graceful, { started: true, exited: false, forced: true }]).status, "Failed");
  assert.equal(classifyLifecycle([graceful, { started: true, exited: true, exitedBeforeDispose: true }]).status, "Inconclusive");
  assert.equal(classifyLifecycle([{ started: false }]).status, "Inconclusive");
});

test("processes that need forced termination keep the recommendation off GO", async () => {
  const { results, logs } = await runProbe({ all: { exitOnStdin: false } });
  assert.equal(results.q[5].status, "Inconclusive");
  assert.match(results.q[5].note, /forced/);
  assert.notEqual(results.recommendation, "GO");
  assert.match(logs.transcript(), /lifecycle\.A\.stdin_closed=true graceful_ms=n\/a forced=true exit=exited/);
});

test("SIGTERM ignored: dispose escalates to SIGKILL on the same handle", async () => {
  const { world, results } = await runProbe({ B: { exitOnStdin: false, ignoreSigterm: true } }, { graceMs: 10, forceAfterMs: 10 });
  assert.equal(world.byLabel("B").exited, true);
  assert.equal(results.lifecycle.B.forced, true);
  assert.notEqual(results.recommendation, "GO");
});

test("a process still alive after forced termination is NO-GO", async () => {
  const child = manualChild(77);
  child.stdin.removeAllListeners("finish");
  child.kill = () => true; // never exits
  const client = createAcpProbeClient({ label: "A", cwd: "C:\\tmp\\stuck", spawnChild: () => child });
  await client.start();
  const life = await client.dispose({ graceMs: 10, forceAfterMs: 10 });
  assert.equal(life.exited, false);
  assert.equal(classifyLifecycle([life]).status, "Failed");
  assert.equal(decideRecommendation({ ...ALL_CONFIRMED, 5: classifyLifecycle([life]) }).decision, "NO-GO");
  child.emit("exit", null, "SIGKILL");
});

test("an unauthenticated environment is INCONCLUSIVE, not NO-GO", async () => {
  const { logs, results } = await runProbe({ all: { failAuth: true } });
  assert.equal(results.q[1].status, "Inconclusive");
  assert.match(results.q[1].note, /environment-auth-required/);
  assert.equal(results.recommendation, "INCONCLUSIVE");
  assert.match(logs.transcript(), /authenticate=failed kind=auth-required/);
  assertRedacted(logs.transcript());
});

test("one of two simultaneous logins failing is NO-GO", async () => {
  const { results } = await runProbe({ B: { failAuth: true } });
  assert.equal(results.q[1].status, "Failed");
  assert.equal(results.recommendation, "NO-GO");
});

test("a rejected concurrent prompt (provider limit) fails Q2 and is NO-GO", async () => {
  const { logs, results } = await runProbe({ B: { slow: { error: { code: -32603, message: "Concurrent limit for Facundo" } } } });
  assert.equal(results.q[2].status, "Failed");
  assert.equal(results.recommendation, "NO-GO");
  assertRedacted(logs.transcript());
});

// ---------------------------------------------------------------------------------------------
// Finding 4 — cancellation isolation
// ---------------------------------------------------------------------------------------------

test("cancel isolation confirmed: only A gets session/cancel; B completes and answers again", async () => {
  const { world, results, logs } = await runProbe();
  const cancelA = world.byLabel("A").messages.filter((m) => m.method === "session/cancel");
  const cancelB = world.byLabel("B").messages.filter((m) => m.method === "session/cancel");
  assert.equal(cancelA.length, 1);
  assert.equal(cancelB.length, 0);
  assert.equal(cancelA[0].params.sessionId, [...world.sessions.keys()][0]);
  assert.equal(results.q[3].status, "Confirmed");
  assert.match(logs.transcript(), /cancel\.A\.stop=cancelled .*cancel\.B\.stop=end_turn .*cancel\.B\.follow_up=end_turn/);
});

test("B also cancelled is a cancellation-isolation failure", async () => {
  const { results } = await runProbe({ A: { cancelHitsOther: true } });
  assert.equal(results.cancel.detail, "B-cancelled-by-A-cancel");
  assert.equal(results.q[3].status, "Failed");
  assert.equal(results.recommendation, "NO-GO");
});

test("B disconnecting during A's cancellation is a failure", async () => {
  // B crashes well after the cancel window opens (both progress at ~15 ms), even on a slow runner.
  const { results } = await runProbe({ B: { long: { crashAfterChunk: 20 } } });
  assert.equal(results.q[3].status, "Failed");
  assert.match(results.q[3].note, /B-prompt-error|B-disconnected/);
  assert.equal(results.recommendation, "NO-GO");
});

test("A ignoring the cancel is inconclusive, never confirmed", async () => {
  const { results } = await runProbe({ A: { long: { ignoreCancel: true } } });
  assert.equal(results.cancel.detail, "A-finished-or-ignored-cancel");
  assert.equal(results.q[3].status, "Inconclusive");
});

test("A finishing before the cancel can be sent is inconclusive", async () => {
  const { world, results } = await runProbe({ A: { long: { chunks: 1, chunkMs: 1, firstMs: 0 } }, B: { long: { firstMs: 60 } } });
  assert.equal(results.cancel.detail, "A-finished-before-cancel");
  assert.equal(results.q[3].status, "Inconclusive");
  // Nothing was cancelled on A, and B's own long turn was stopped by the probe, not by A.
  assert.equal(world.byLabel("A").messages.some((m) => m.method === "session/cancel"), false);
});

test("classifyCancelIsolation table", () => {
  const base = { cancelSent: true, aStopReason: "cancelled", bStopReason: "end_turn", bAliveAfter: true, bFollowUpStopReason: "end_turn" };
  const cases = [
    [base, "Confirmed"],
    [{ ...base, cancelSent: false, skipReason: "A-finished-before-cancel" }, "Inconclusive"],
    [{ ...base, bStopReason: "cancelled" }, "Failed"],
    [{ ...base, bErrorKind: "transport" }, "Failed"],
    [{ ...base, bAliveAfter: false }, "Failed"],
    [{ ...base, bFollowUpErrorKind: "transport" }, "Failed"],
    [{ ...base, bStopReason: "max_tokens" }, "Inconclusive"],
    [{ ...base, aStopReason: "end_turn" }, "Inconclusive"],
    [{ ...base, aErrorKind: "timeout" }, "Inconclusive"],
    [{ ...base, bFollowUpStopReason: null }, "Inconclusive"],
  ];
  for (const [facts, status] of cases) assert.equal(classifyCancelIsolation(facts).status, status, JSON.stringify(facts));
  // A fulfilled B with stopReason=cancelled must never pass.
  assert.notEqual(classifyCancelIsolation({ ...base, bStopReason: "cancelled" }).status, "Confirmed");
});

// ---------------------------------------------------------------------------------------------
// Finding 6 — asynchronous stdin failure
// ---------------------------------------------------------------------------------------------

test("an asynchronous stdin error rejects the pending request with a sanitized transport failure", async () => {
  const world = createFakeWorld({ A: { harmless: { stdinError: true } } });
  const client = createAcpProbeClient({ label: "A", cwd: "C:\\tmp\\a", spawnChild: world.spawn, requestTimeoutMs: 2_000 });
  await client.start();
  await client.initialize();
  await client.authenticate();
  await client.createSession();
  const turn = await client.prompt("harmless", { timeoutMs: 2_000 });
  assert.equal(turn.errorKind, "transport");
  assert.equal(client.alive, false);
  await assert.rejects(() => client.request("session/list", {}), (error) => {
    assert.doesNotMatch(String(error.message), /Facundo|C:\\/);
    return categorizeProbeError(error).kind === "transport";
  });
  const life = await client.dispose({ graceMs: 20, forceAfterMs: 20 });
  assert.equal(life.exited, true);
});

test("an asynchronous stdin error during a full run is reported, cleaned up and not GO", async () => {
  const { world, logs, results } = await runProbe({ B: { slow: { stdinError: true } } });
  assert.equal(results.q[2].status, "Failed");
  assert.ok(world.children.every((child) => child.exited));
  assertRedacted(logs.transcript());
});

// ---------------------------------------------------------------------------------------------
// Final review P2 — readline Interface errors (asynchronous stdout EIO)
// ---------------------------------------------------------------------------------------------

/** Collect uncaught exceptions for the duration of `fn` instead of crashing the test runner. */
async function withUncaughtCapture(fn) {
  const uncaught = [];
  const capture = (error) => uncaught.push(error);
  process.on("uncaughtException", capture);
  try {
    const value = await fn();
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { value, uncaught };
  } finally {
    process.off("uncaughtException", capture);
  }
}

test("an asynchronous stdout EIO settles the pending request with a sanitized transport failure, never uncaught", async () => {
  const unrelated = createFakeWorld().spawn({ cwd: "C:\\elsewhere" });
  const world = createFakeWorld({ A: { harmless: { stdoutError: true } } });
  const { value, uncaught } = await withUncaughtCapture(async () => {
    const client = createAcpProbeClient({ label: "A", cwd: "C:\\tmp\\a", spawnChild: world.spawn, requestTimeoutMs: 2_000 });
    await client.start();
    await client.initialize();
    await client.authenticate();
    await client.createSession();
    // The active request is outstanding when the read side fails.
    const turn = await client.prompt("harmless", { timeoutMs: 2_000 });
    const after = await client.request("session/list", {}).then(() => null, (error) => error);
    const life = await client.dispose({ graceMs: 40, forceAfterMs: 20 });
    return { client, turn, after, life };
  });
  assert.deepEqual(uncaught.map((error) => error?.code ?? "unknown"), []);
  // Settled as a transport failure, not as a timeout.
  assert.equal(value.turn.errorKind, "transport");
  assert.equal(value.client.alive, false);
  assert.equal(categorizeProbeError(value.after).kind, "transport");
  for (const text of [String(value.after?.message), JSON.stringify(value.turn)]) {
    assert.doesNotMatch(text, /Facundo|C:\\|sess-A-|EIO C:/);
  }
  // Only the probe's own child was disposed, by its handle.
  assert.equal(value.life.exited, true);
  assert.equal(world.byLabel("A").exited, true);
  assert.equal(unrelated.killed, false);
  assert.equal(unrelated.exited, false);
  unrelated.finish(0, null);
});

test("readline errors break the transport once; stdout + Interface handlers do not conflict", async () => {
  const child = manualChild(81);
  const { value, uncaught } = await withUncaughtCapture(async () => {
    const client = createAcpProbeClient({ label: "A", cwd: "C:\\tmp\\eio", spawnChild: () => child, requestTimeoutMs: 1_000 });
    await client.start();
    const first = client.request("initialize", {}).then(() => null, (error) => error);
    const second = client.request("authenticate", {}).then(() => null, (error) => error);
    await tick();
    child.stdout.destroy(Object.assign(new Error("read EIO /Users/Facundo/.cursor"), { code: "EIO" }));
    const errors = await Promise.all([first, second]);
    const life = await client.dispose({ graceMs: 20, forceAfterMs: 20 });
    return { client, errors, life };
  });
  assert.deepEqual(uncaught.map((error) => error?.code ?? "unknown"), []);
  assert.equal(value.errors.length, 2);
  for (const error of value.errors) {
    assert.equal(categorizeProbeError(error).kind, "transport");
    assert.doesNotMatch(String(error.message), /Facundo|\/Users\/|EIO \//);
  }
  assert.equal(value.client.alive, false);
  assert.equal(value.life.exited, true);
});

test("a stdout EIO during a full run is reported, cleaned up, redacted and not GO", async () => {
  const unrelated = createFakeWorld().spawn({ cwd: "C:\\elsewhere" });
  const { value, uncaught } = await withUncaughtCapture(() => runProbe({ B: { slow: { stdoutError: true } } }));
  const { world, logs, results } = value;
  assert.deepEqual(uncaught.map((error) => error?.code ?? "unknown"), []);
  assert.equal(results.q[2].status, "Failed");
  assert.notEqual(results.recommendation, "GO");
  assert.ok(world.children.every((child) => child.exited));
  assert.equal(unrelated.killed, false);
  assertRedacted(logs.transcript());
  assert.doesNotMatch(logs.transcript(), /EIO/);
  unrelated.finish(0, null);
});

// ---------------------------------------------------------------------------------------------
// Final review P1 — never restore while an original ACP process may still be alive
// ---------------------------------------------------------------------------------------------

test("an original that survives stdin EOF, kill() and SIGKILL blocks restoration entirely", async () => {
  const unrelated = createFakeWorld().spawn({ cwd: "C:\\elsewhere" });
  let world;
  try {
    const run = await runProbe({ A: { exitOnStdin: false, ignoreAllSignals: true } });
    world = run.world;
    const { logs, results } = run;
    const a = world.byLabel("A");
    const b = world.byLabel("B");
    // A survived every termination attempt, all made on its own handle; B exited normally.
    assert.equal(a.exited, false);
    assert.deepEqual(a.signals, ["SIGTERM", "SIGKILL"]);
    assert.equal(results.lifecycle.A.exited, false);
    assert.equal(results.lifecycle.A.forced, true);
    assert.equal(b.exited, true);
    assert.deepEqual(b.signals, []);
    assert.equal(results.lifecycle.B.exited, true);
    // Neither restorer was created and no session/load was ever sent.
    assert.equal(world.children.length, 2);
    assert.equal(world.byLabel("C"), undefined);
    assert.equal(world.byLabel("D"), undefined);
    assert.ok(world.events.every((event) => !/^spawn:[CD]$/.test(event)));
    for (const child of world.children) {
      assert.equal(child.messages.some((m) => m.method === "session/load"), false);
    }
    assert.deepEqual(results.restores, {});
    // Q1–Q3 still ran; Q4 is inconclusive, Q5 failed, and the run is NO-GO.
    assert.equal(results.q[1].status, "Confirmed");
    assert.equal(results.q[4].status, "Inconclusive");
    assert.equal(results.q[4].note, "restore-skipped-original-process-still-alive");
    assert.equal(results.q[5].status, "Failed");
    assert.equal(results.recommendation, "NO-GO");
    assert.ok(results.blocking.includes("Q4") && results.blocking.includes("Q5"));
    assert.match(logs.transcript(), /restore=skipped reason=original-process-still-alive/);
    assert.match(logs.transcript(), /lifecycle\.A\.stdin_closed=true graceful_ms=n\/a forced=true exit=alive/);
    assert.match(logs.transcript(), /recommendation=NO-GO/);
    assertRedacted(logs.transcript());
    // Cleanup never reached a process the probe did not spawn.
    assert.equal(unrelated.killed, false);
    assert.equal(unrelated.exited, false);
  } finally {
    world?.byLabel("A")?.finish(0, null);
    unrelated.finish(0, null);
  }
});

test("restoration still runs in fresh processes when both originals exit", async () => {
  const { world, results } = await runProbe({ all: { exitOnStdin: false } });
  // Both originals needed kill() but did exit, so restoration is allowed.
  assert.equal(results.lifecycle.A.exited, true);
  assert.equal(results.lifecycle.B.exited, true);
  assert.equal(world.children.length, 4);
  assert.ok(world.events.indexOf("exit:A") < world.events.indexOf("spawn:C"));
  assert.ok(world.events.indexOf("exit:B") < world.events.indexOf("spawn:C"));
  assert.ok(world.byLabel("C").messages.some((m) => m.method === "session/load"));
  assert.ok(world.byLabel("D").messages.some((m) => m.method === "session/load"));
  assert.equal(results.q[4].status, "Confirmed");
  assert.equal(results.q[5].status, "Inconclusive");
  assert.equal(results.recommendation, "INCONCLUSIVE");
});

// ---------------------------------------------------------------------------------------------
// Robustness: ids, crash, timeout, malformed, partial init, permissions, ownership
// ---------------------------------------------------------------------------------------------

test("request ids are per process and responses route to the right process", async () => {
  const { world } = await runProbe();
  const ids = (child) => child.messages.filter((m) => m.method && m.id != null).map((m) => m.id);
  const [a, b] = world.children;
  assert.ok(ids(a).includes(1) && ids(b).includes(1));
  assert.equal(new Set(ids(a)).size, ids(a).length);
  assert.equal(new Set(ids(b)).size, ids(b).length);
});

test("process crash during an outstanding prompt is handled and the sibling is still cleaned up", async () => {
  const { world, logs, results } = await runProbe({ A: { slow: { crash: true } } });
  assert.equal(results.q[2].status, "Failed");
  assert.ok(world.children.every((child) => child.exited));
  assert.notEqual(results.recommendation, "GO");
  assertRedacted(logs.transcript());
});

test("a hanging prompt times out and dispose still cleans up", async () => {
  const world = createFakeWorld({ A: { harmless: { hang: true }, exitOnStdin: false } });
  const client = createAcpProbeClient({ label: "A", cwd: "C:\\tmp\\hang", spawnChild: world.spawn, requestTimeoutMs: 200 });
  await client.start();
  await client.initialize();
  await client.authenticate();
  await client.createSession();
  const turn = await client.prompt("harmless", { timeoutMs: 30 });
  assert.equal(turn.errorKind, "timeout");
  const life = await client.dispose({ graceMs: 20, forceAfterMs: 20 });
  assert.equal(life.forced, true);
  assert.equal(life.exited, true);
});

test("malformed lines, unknown ids and foreign session updates are counted, not echoed", async () => {
  const { logs, results } = await runProbe({ A: { slow: { malformed: true } } });
  assert.match(logs.transcript(), /transport\.A malformed_lines=2 unknown_responses=1 foreign_updates=1/);
  assert.equal(results.q[2].status, "Confirmed");
  assertRedacted(logs.transcript());
});

test("partial initialization failure leaves Q1 inconclusive and disposes both processes", async () => {
  const { world, logs, results } = await runProbe({ B: { failInitialize: true } });
  assert.equal(results.q[1].status, "Inconclusive");
  assert.equal(results.recommendation, "INCONCLUSIVE");
  assert.equal(world.children.length, 2);
  assert.ok(world.children.every((child) => child.exited));
  assert.match(logs.transcript(), /initialize\.B=ERROR kind=rpc-error/);
  assertRedacted(logs.transcript());
});

test("permission requests with colliding ids are denied and never allowed", async () => {
  const { world, results } = await runProbe({ A: { slow: { permission: true } } });
  const a = world.byLabel("A");
  const prompt = a.messages.find((m) => m.method === "session/prompt");
  const answers = a.answers.filter((m) => m.id === prompt.id);
  assert.equal(answers.length, 1);
  assert.deepEqual(answers[0].result, { outcome: { outcome: "cancelled" } });
  assert.equal(results.q[2].status, "Confirmed");
});

test("check-env mode never spawns and live requires explicit approval", async () => {
  let spawned = false;
  const logs = collectLogs();
  const check = await runConcurrentProbe({
    mode: "check-env",
    launch: { note: "test-fake" },
    spawnChild: () => { spawned = true; throw new Error("should not spawn"); },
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
    spawnChild: () => { spawned = true; throw new Error("should not spawn"); },
    onLog: logs2.onLog,
  });
  assert.equal(spawned, false);
  assert.match(logs2.transcript(), /approval-required/);
  assert.equal(denied.recommendation, "INCONCLUSIVE");
});

test("dispose only targets the probe's own child handles", async () => {
  const unrelated = createFakeWorld().spawn({ cwd: "C:\\elsewhere" });
  const { world } = await runProbe();
  assert.equal(unrelated.killed, false);
  assert.equal(unrelated.exited, false);
  assert.ok(world.children.every((child) => child.exited));
  unrelated.finish(0, null);
});

test("sanitize helpers never leak paths, session ids, or prompt text", () => {
  const transcript = [
    formatProcessState("A", { alive: true, authenticated: true, hasSession: true, listCap: true, loadSession: true }),
    formatPromptTiming("A", { submittedMs: 10, firstProgressMs: 20, completedMs: 100, progressEvents: 3, stopReason: "C:\\Users\\Facundo" }),
    formatCancelIsolation({ cancelSent: true, aStopReason: "cancelled", bStopReason: "end_turn", bAliveAfter: true }),
    formatLifecycle("A", { stdinClosed: true, gracefulMs: 12, forced: false, exited: true }),
    formatResourceSample("A", { available: true, workingSetMb: 80.5, cpuSeconds: 1.2, phase: "idle" }),
    formatRestore("C", "A", { loaded: true, replayEvents: 2, followUpStopReason: "end_turn" }, { status: "Confirmed", detail: "x" }),
    formatOverlap({ kind: "overlapping-progress", detail: "both-progressed-before-either-done" }),
    formatQuestionStatus(6, "Inconclusive", "manual-only at C:\\Users\\Facundo"),
    scrubText("Bearer sk-secret password=hunter2"),
  ].join("\n");
  assertRedacted(transcript);
  assert.match(transcript, /stop=other/);
});

test("no unhandled rejections were raised by any probe scenario", async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(unhandled.map((reason) => String(reason?.message ?? reason)), []);
});
