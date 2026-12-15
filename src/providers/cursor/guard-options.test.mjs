import assert from "node:assert/strict";
import { test } from "node:test";
import { agentEnv, parseGuardArgs } from "./guard-options.mjs";

const TOKEN = "0123456789abcdef0123456789abcdef";

/** @param {unknown} spec */
function encode(spec) {
  return Buffer.from(JSON.stringify(spec)).toString("base64");
}

/** @param {unknown} spec @param {string} [token] @param {string} [parent] */
function argv(spec, token = TOKEN, parent = "42") {
  return [`--deskpet-guard=${token}`, `--parent=${parent}`, `--spec=${encode(spec)}`];
}

test("a complete command line is parsed, with defaults for missing or negative durations", () => {
  const options = parseGuardArgs(argv({ command: "agent", args: ["acp"], graceMs: 10, startTimeoutMs: -1, stripRunAsNode: true }));
  assert.deepEqual(options, {
    token: TOKEN,
    parent: 42,
    command: "agent",
    args: ["acp"],
    graceMs: 10,
    startTimeoutMs: 30_000,
    openTimeoutMs: 120_000,
    stripRunAsNode: true,
  });
});

test("anything malformed refuses the whole command line", () => {
  const good = { command: "agent", args: [] };
  assert.equal(parseGuardArgs(argv(good, "not-a-token")), null);
  assert.equal(parseGuardArgs(argv(good, TOKEN, "0")), null);
  assert.equal(parseGuardArgs(argv(good, TOKEN, "1.5")), null);
  assert.equal(parseGuardArgs(argv({ command: "", args: [] })), null);
  assert.equal(parseGuardArgs(argv({ command: "agent", args: [1] })), null);
  assert.equal(parseGuardArgs(argv(null)), null);
  assert.equal(parseGuardArgs([`--deskpet-guard=${TOKEN}`, "--parent=42", "--spec=%%%"]), null);
  assert.equal(parseGuardArgs([]), null);
});

test("the agent never inherits the guard's IPC channel, and loses run-as-node only when asked", () => {
  const source = { PATH: "/bin", NODE_CHANNEL_FD: "3", NODE_CHANNEL_SERIALIZATION_MODE: "json", NODE_UNIQUE_ID: "1", ELECTRON_RUN_AS_NODE: "1" };
  assert.deepEqual(agentEnv(source, false), { PATH: "/bin", ELECTRON_RUN_AS_NODE: "1" });
  assert.deepEqual(agentEnv(source, true), { PATH: "/bin" });
  assert.equal(source.NODE_CHANNEL_FD, "3");
});
