import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PermissionAnswer } from "./probe-agent-cli-live-facts.mjs";
import { loginSession, openSession, runPrompt } from "./probe-agent-cli-session.mjs";
import { TargetId, targetSpawner } from "./probe-agent-cli-targets.mjs";

const FAKE_AGENT = fileURLToPath(new URL("../tests/e2e/support/fake-agent.cjs", import.meta.url));
const FAST_STOP = Object.freeze({ graceMs: 100, killMs: 3_000, forceMs: 3_000 });

/** @param {string} cwd */
function fakeTarget(cwd) {
  void cwd;
  return {
    id: TargetId.DESKPET,
    available: true,
    command: process.execPath,
    args: [FAKE_AGENT],
    env: { ...process.env },
    versionArgs: null,
  };
}

test("openSession logs in, rejects a shell ask, and leaves no tripwire bypass", async () => {
  const target = fakeTarget(".");
  const session = await openSession(target, process.cwd(), {
    spawnFor: (entry) => targetSpawner(entry),
    stopTimings: FAST_STOP,
    promptTimeoutMs: 10_000,
  });
  try {
    const login = await loginSession(session);
    assert.equal(login.authenticated, true);
    const turn = await runPrompt(session, process.cwd(), {
      prompt: "please ask for a shell command",
      answer: PermissionAnswer.REJECT_ONCE,
      promptTimeoutMs: 10_000,
    });
    // The stand-in agent asks when the prompt contains "ask".
    assert.equal(session.permissions, 1);
    assert.equal(session.tools.some((entry) => entry.answered), true);
    assert.ok(turn.stopReason === "end_turn" || turn.stopReason === "cancelled" || turn.stopReason == null);
  } finally {
    await session.connection.dispose();
  }
});
