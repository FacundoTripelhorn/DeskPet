import assert from "node:assert/strict";
import test from "node:test";
import { Flag, parseArgs, runProbe } from "./probe-agent-cli.mjs";
import { TargetId } from "./probe-agent-cli-targets.mjs";
import { LEGACY_LAUNCH, freshGrokMachine, legacyMachine } from "../tests/support/agent-cli-io.mjs";

test("parseArgs: the default run starts nothing", () => {
  assert.deepEqual(parseArgs([]), {
    help: false, handshake: false, live: false, approved: false, usageApproved: false, target: null, error: null,
  });
});

test("parseArgs: the handshake needs an explicit approval", () => {
  assert.match(parseArgs([Flag.HANDSHAKE]).error ?? "", /--i-approve-cli-run/);
  assert.equal(parseArgs([Flag.HANDSHAKE, Flag.APPROVE_CLI_RUN]).error, null);
});

test("parseArgs: the live stage needs usage approval", () => {
  assert.match(parseArgs([Flag.LIVE]).error ?? "", /--i-approve-usage/);
  assert.equal(parseArgs([Flag.LIVE, Flag.APPROVE_USAGE]).error, null);
});

test("parseArgs: unknown arguments and targets are refused", () => {
  assert.ok(parseArgs(["--other"]).error);
  assert.ok(parseArgs([Flag.TARGET, "other"]).error);
  assert.equal(parseArgs([Flag.TARGET, TargetId.GROK_STDIO]).target, TargetId.GROK_STDIO);
});

/** @param {ReturnType<typeof parseArgs>} args @param {import("./probe-agent-cli-layout.mjs").LayoutIo} io @param {any} deskpetSpec */
async function run(args, io, deskpetSpec) {
  /** @type {string[]} */
  const lines = [];
  /** @type {string[]} */
  const started = [];
  await runProbe(args, {
    io,
    log: (line) => lines.push(line),
    deskpetSpec,
    handshake: async (target) => {
      started.push(target.id);
    },
  });
  return { lines, started };
}

test("runProbe without the handshake prints facts and starts no CLI", async () => {
  const io = legacyMachine();
  const { lines, started } = await run(parseArgs([]), io, () => ({ ...LEGACY_LAUNCH, env: io.env }));
  assert.deepEqual(started, []);
  assert.ok(lines.includes("target.deskpet-launcher=true"));
  assert.ok(lines.includes("target.grok-stdio=false"));
  assert.ok(lines.every((line) => /^[A-Za-z0-9._:-]+=/.test(line)), "every line is a key=value fact");
});

test("runProbe with the handshake starts only available targets, filtered by --target", async () => {
  const missing = () => {
    throw new Error("not found");
  };
  const all = await run(parseArgs([Flag.HANDSHAKE, Flag.APPROVE_CLI_RUN]), freshGrokMachine(), missing);
  assert.deepEqual(all.started, [TargetId.GROK_STDIO, TargetId.AGENT_ACP]);
  const one = await run(parseArgs([Flag.HANDSHAKE, Flag.APPROVE_CLI_RUN, Flag.TARGET, TargetId.AGENT_ACP]), freshGrokMachine(), missing);
  assert.deepEqual(one.started, [TargetId.AGENT_ACP]);
});

test("runProbe with the live stage starts available targets and not the handshake", async () => {
  /** @type {string[]} */
  const lines = [];
  /** @type {string[]} */
  const live = [];
  /** @type {string[]} */
  const handshake = [];
  const missing = () => {
    throw new Error("not found");
  };
  await runProbe(parseArgs([Flag.LIVE, Flag.APPROVE_USAGE]), {
    io: freshGrokMachine(),
    log: (line) => lines.push(line),
    deskpetSpec: missing,
    handshake: async (target) => {
      handshake.push(target.id);
    },
    live: async (target) => {
      live.push(target.id);
    },
  });
  assert.deepEqual(handshake, []);
  assert.deepEqual(live, [TargetId.GROK_STDIO, TargetId.AGENT_ACP]);
  assert.ok(lines.some((line) => line.startsWith("target.")));
});
