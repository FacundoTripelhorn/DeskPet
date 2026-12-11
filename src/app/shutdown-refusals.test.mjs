import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DeskPetController, SHUTTING_DOWN } from "./controller.mjs";
import { ConversationRuntime } from "./conversation-runtime.mjs";
import { ConversationStore } from "./conversation-store.mjs";
import { createFakeAgent } from "./fake-cursor-agent.mjs";
import { SessionManager } from "./session-manager.mjs";

/*
 * Once DeskPet has started to quit, the session manager and the conversation store refuse with the
 * controller's own shutting-down message, by name, so the three cannot drift apart.
 */

/** @returns {string} a fresh temporary folder */
function workdir() {
  return mkdtempSync(join(tmpdir(), "deskpet-shutdown-"));
}

/**
 * Whether `error` is the controller's shutting-down refusal, exactly.
 * @param {unknown} error
 * @returns {boolean}
 */
function shuttingDown(error) {
  return error instanceof Error && error.message === SHUTTING_DOWN;
}

/**
 * A session manager whose adapter factory only counts calls: nothing here may spawn.
 * @param {{ recover?: () => Promise<void> }} [options] a startup sweep to wait for, when there is one
 * @returns {{ manager: SessionManager, constructed: () => number }}
 */
function countingManager({ recover } = {}) {
  let count = 0;
  const recovery = recover ? { recover, retry: async () => {}, blockedReason: () => null } : null;
  const manager = new SessionManager({
    recovery,
    createAdapter: () => {
      count += 1;
      throw new Error("No adapter may be constructed once DeskPet is shutting down.");
    },
  });
  return { manager, constructed: () => count };
}

test("the session manager refuses a start and a status check with the controller's message once it is disposed", async () => {
  const { manager, constructed } = countingManager();
  await manager.disposeAll();
  assert.throws(() => manager.attach(new ConversationRuntime(), workdir()), shuttingDown);
  await assert.rejects(manager.checkStatus(workdir()), shuttingDown);
  assert.equal(constructed(), 0);
});

test("a status check waiting for the startup sweep refuses with the controller's message when DeskPet quits meanwhile", async () => {
  /** @type {() => void} */
  let finishSweep = () => {};
  const sweep = new Promise((resolveSweep) => {
    finishSweep = () => resolveSweep(undefined);
  });
  const { manager, constructed } = countingManager({ recover: () => sweep });
  const checking = manager.checkStatus(workdir());
  await manager.disposeAll();
  finishSweep();
  await assert.rejects(checking, shuttingDown);
  assert.equal(constructed(), 0);
});

test("the conversation store refuses a confirmed save with the controller's message once it is closed", async () => {
  const store = new ConversationStore({ directory: join(workdir(), "conversations") });
  await store.close();
  await assert.rejects(store.saveConfirmed({ id: randomUUID() }), shuttingDown);
});

test("the controller refuses with the same message once it has shut down", async () => {
  const agent = createFakeAgent();
  const controller = new DeskPetController({
    timeoutMs: 1500,
    resolveLaunch: () => ({ command: "agent", args: ["acp"], note: "direct-binary" }),
    spawnImpl: (/** @type {string} */ cwd) => agent.spawn(cwd),
    generalChatDirectory: workdir(),
  });
  await controller.shutdown();
  await assert.rejects(controller.createSession(), shuttingDown);
  assert.equal(agent.spawnCount, 0);
});

test("the session manager and the conversation store name the shutting-down message instead of repeating it", () => {
  for (const file of ["session-manager.mjs", "conversation-store.mjs"]) {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    assert.equal(source.includes(SHUTTING_DOWN), false, `${file} repeats the message as a literal`);
    assert.match(source, /import \{[^}]*\bSHUTTING_DOWN\b[^}]*\} from "\.\/controller-messages\.mjs";/, `${file} imports the name`);
  }
});
