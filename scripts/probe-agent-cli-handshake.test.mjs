import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { AuthOutcome, authenticateFacts, handshakeTarget } from "./probe-agent-cli-handshake.mjs";
import { TargetId } from "./probe-agent-cli-targets.mjs";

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

/** @param {ReturnType<typeof target>} probeTarget @param {any} processDeps */
async function runHandshake(probeTarget, processDeps) {
  /** @type {string[]} */
  const lines = [];
  /** @type {number[]} */
  const killed = [];
  await handshakeTarget(probeTarget, {
    log: (line) => lines.push(line),
    readVersion: async () => null,
    processDeps,
    sample: async () => ({ available: true, workingSetMb: 42, cpuSeconds: 0, phase: "idle" }),
    kill: (pid) => killed.push(pid),
    settleMs: 0,
    stopTimings: FAST_STOP,
  });
  return { lines, facts: Object.fromEntries(lines.map((line) => line.split("="))), killed };
}

test("handshakeTarget starts the agent twice, logs in with the CLI's login, and reports only facts", async () => {
  const { deps } = fakeProcessDeps();
  const { lines, facts, killed } = await runHandshake(target(process.execPath, [FAKE_AGENT]), deps);
  assert.equal(facts["deskpet-launcher.protocolVersion"], "1");
  assert.equal(facts["deskpet-launcher.auth.chosen"], "cursor_login");
  assert.equal(facts["deskpet-launcher.authenticate"], AuthOutcome.OK);
  assert.equal(facts["deskpet-launcher.tree.count"], "1");
  assert.equal(facts["deskpet-launcher.workingSetMb"], "42");
  assert.equal(facts["deskpet-launcher.instance.idReported"], "false");
  assert.equal(facts["deskpet-launcher.agentMessages"], "none");
  assert.equal(facts["deskpet-launcher.leftover.recorded"], "2", "the fake query still lists both");
  assert.deepEqual(killed.length, 2, "only the two recorded processes are ended");
  assert.equal(facts["deskpet-launcher.failed"], undefined);
  const text = lines.join("\n");
  assert.ok(!text.includes(tmpdir()) && !text.includes("\\"), "no path is printed");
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
