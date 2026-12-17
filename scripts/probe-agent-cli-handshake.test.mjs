import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { AuthOutcome, authenticateFacts, failureKind, handshakeTarget } from "./probe-agent-cli-handshake.mjs";
import { TargetId, targetSpawner } from "./probe-agent-cli-targets.mjs";

const FAKE_AGENT = fileURLToPath(new URL("../tests/e2e/support/fake-agent.cjs", import.meta.url));
const FAST_STOP = Object.freeze({ graceMs: 100, killMs: 3_000, forceMs: 3_000 });

/** A process query that knows only the processes the test started. */
function fakeProcessDeps() {
  /** @type {Map<number, any>} */
  const known = new Map();
  /** @param {{ pids?: number[], parentPids?: number[] }} request */
  const query = async ({ pids = [], parentPids = [] }) => {
    const processes = new Map();
    for (const pid of pids) {
      if (!known.has(pid)) known.set(pid, { pid, ppid: process.pid, createdAt: Date.now(), startKey: null, commandLine: `node ${FAKE_AGENT}` });
      if (known.get(pid).alive !== false) processes.set(pid, known.get(pid));
    }
    return { processes, children: new Map(parentPids.map((pid) => [pid, []])) };
  };
  return { known, deps: { query: /** @type {any} */ (query), platform: process.platform } };
}

/** @param {string} command @param {string[]} args */
function target(command, args) {
  return { id: TargetId.DESKPET, available: true, command, args, env: { ...process.env }, versionArgs: null };
}

const SAMPLE = async () => ({ available: true, workingSetMb: 42, cpuSeconds: 0, phase: "idle" });

/**
 * @param {ReturnType<typeof target>} probeTarget @param {any} processDeps
 * @param {Partial<import("./probe-agent-cli-handshake.mjs").HandshakeDeps>} [overrides]
 */
async function runHandshake(probeTarget, processDeps, overrides = {}) {
  /** @type {string[]} */
  const lines = [];
  /** @type {number[]} */
  const killed = [];
  /** @type {import("node:child_process").ChildProcess[]} */
  const children = [];
  await handshakeTarget(probeTarget, {
    log: (line) => lines.push(line),
    readVersion: async () => null,
    spawnFor: (entry) => (cwd) => {
      const child = targetSpawner(entry)(cwd);
      children.push(child);
      return child;
    },
    processDeps,
    sample: SAMPLE,
    kill: (pid) => killed.push(pid),
    settleMs: 0,
    stopTimings: FAST_STOP,
    ...overrides,
  });
  const exited = children.every((child) => child.exitCode !== null || child.signalCode !== null);
  return { lines, facts: Object.fromEntries(lines.map((line) => line.split("="))), killed, exited, spawned: children.length };
}

/** A process that reads stdin and never answers. */
const SILENT_AGENT = ["-e", "process.stdin.resume(); setInterval(() => {}, 1e9);"];

test("handshakeTarget starts the agent twice, logs in with the CLI's login, and reports only facts", async () => {
  const { deps } = fakeProcessDeps();
  const { lines, facts, killed } = await runHandshake(target(process.execPath, [FAKE_AGENT]), deps);
  assert.equal(facts["deskpet-launcher.protocolVersion"], "1");
  assert.equal(facts["deskpet-launcher.auth.chosen"], "cursor_login");
  assert.equal(facts["deskpet-launcher.authenticate"], AuthOutcome.OK);
  assert.equal(facts["deskpet-launcher.tree.count"], "1");
  assert.equal(facts["deskpet-launcher.workingSetMb"], "42");
  assert.equal(facts["deskpet-launcher.instance.idReported"], "false");
  assert.equal(facts["deskpet-launcher.instance.firstCwd"], "absent");
  assert.equal(facts["deskpet-launcher.agentMessages"], "none");
  assert.equal(facts["deskpet-launcher.leftover.recorded"], "2", "the fake query still lists both");
  assert.deepEqual(killed.length, 2, "only the two recorded processes are ended");
  assert.equal(facts["deskpet-launcher.failed"], undefined);
  const text = lines.join("\n");
  assert.ok(!text.includes(tmpdir()) && !text.includes("\\"), "no path is printed");
});

test("handshakeTarget ends both agents it started", async () => {
  const { deps } = fakeProcessDeps();
  const { exited, spawned } = await runHandshake(target(process.execPath, [FAKE_AGENT]), deps);
  assert.equal(spawned, 2);
  assert.equal(exited, true);
});

test("handshakeTarget stops an agent that never answers initialize", async () => {
  const { deps } = fakeProcessDeps();
  const { facts, exited } = await runHandshake(target(process.execPath, SILENT_AGENT), deps, { requestTimeoutMs: 300 });
  assert.equal(facts["deskpet-launcher.failed"], "timeout");
  assert.equal(exited, true);
});

test("handshakeTarget labels its own failure as the probe's and still ends the agent", async () => {
  const { deps } = fakeProcessDeps();
  const broken = async () => {
    throw new TypeError("probe bug");
  };
  const { facts, exited } = await runHandshake(target(process.execPath, [FAKE_AGENT]), deps, { sample: broken });
  assert.equal(facts["deskpet-launcher.failed"], "probe-error");
  assert.equal(exited, true);
});

test("failureKind trusts only ACP failures", () => {
  assert.equal(failureKind(new ReferenceError("x is not defined")), "probe-error");
  assert.equal(failureKind(Object.assign(new Error("Timeout waiting for initialize"), { transportError: true })), "timeout");
});

test("handshakeTarget reports a CLI that cannot start as a transport failure and cleans up", async () => {
  const { deps } = fakeProcessDeps();
  const missing = join(tmpdir(), "deskpet-no-such-agent", "agent.exe");
  const { facts, killed } = await runHandshake(target(missing, ["acp"]), deps);
  assert.equal(facts["deskpet-launcher.failed"], "transport");
  assert.equal(facts["deskpet-launcher.leftover.recorded"], "0");
  assert.deepEqual(killed, []);
});

/** @param {(method: string) => Promise<unknown>} request */
const fakeConnection = (request) => /** @type {any} */ ({ request });

test("authenticateFacts never sends an API key login", async () => {
  /** @type {string[]} */
  const sent = [];
  const facts = await authenticateFacts("t", fakeConnection(async (method) => sent.push(method)), { authMethods: [{ id: "xai.api_key" }] });
  assert.deepEqual(facts, [["t.authenticate", AuthOutcome.NO_METHOD]]);
  assert.deepEqual(sent, []);
});

test("authenticateFacts does not start a terminal login", async () => {
  const facts = await authenticateFacts("t", fakeConnection(async () => assert.fail("no request")), {
    authMethods: [{ id: "cursor_login", type: "terminal" }],
  });
  assert.deepEqual(Object.fromEntries(facts), { "t.auth.chosenType": "terminal", "t.authenticate": AuthOutcome.TERMINAL });
});

test("authenticateFacts labels a refused login without its text", async () => {
  const refuse = async () => {
    throw Object.assign(new Error("Authentication required for pat@example.com"), { rpcError: true });
  };
  const facts = Object.fromEntries(await authenticateFacts("t", fakeConnection(refuse), { authMethods: [{ id: "cached_token" }] }));
  assert.equal(facts["t.authenticate"], "auth-required");
  assert.equal(facts["t.authenticate.agentAnswered"], true);
  assert.ok(!JSON.stringify(facts).includes("pat@"));
});
