import assert from "node:assert/strict";
import test from "node:test";
import { dismissFirstRunHelp, loadFirstRun, markHelpSeen } from "./controller-first-run.mjs";
import { watchSaves } from "./controller-history.mjs";
import { SAVE_FAILED, SHUTTING_DOWN } from "./controller-messages.mjs";
import { FIRST_RUN_VERSION } from "./first-run-store.mjs";

const SNAPSHOT = Object.freeze({ shown: true });
const DISK_FULL = "disk full";

/** A controller with only the fields these helpers read. @param {Record<string, unknown>} fields */
function stubController(fields) {
  const published = { count: 0 };
  const controller = /** @type {import("./controller.mjs").DeskPetController} */ (/** @type {unknown} */ ({
    closed: false,
    helpDismissed: false,
    firstRunStore: null,
    firstRunWrite: Promise.resolve(),
    saveNotice: null,
    store: null,
    publish: () => { published.count += 1; },
    snapshot: () => SNAPSHOT,
    ...fields,
  }));
  return { controller, published };
}

test("the help shows when nothing was saved, and stays hidden once a record says it was seen", async () => {
  const { controller } = stubController({ firstRunStore: { load: async () => ({ record: null }) } });
  assert.equal(await loadFirstRun(controller), SNAPSHOT);
  assert.equal(controller.helpDismissed, false);
  controller.firstRunStore = { load: async () => ({ record: { version: FIRST_RUN_VERSION, helpDismissed: true } }) };
  await loadFirstRun(controller);
  assert.equal(controller.helpDismissed, true);
});

test("marking the help seen writes the current record once and never rejects when the write fails", async () => {
  const saved = /** @type {unknown[]} */ ([]);
  const firstRunStore = { save: async (/** @type {unknown} */ record) => { saved.push(record); throw new Error(DISK_FULL); } };
  const { controller } = stubController({ firstRunStore });
  await markHelpSeen(controller);
  await markHelpSeen(controller);
  assert.deepEqual(saved, [{ version: FIRST_RUN_VERSION, helpDismissed: true }]);
  assert.equal(controller.helpDismissed, true);
});

test("dismissing the help is refused after Quit, and publishes otherwise", async () => {
  const closed = stubController({ closed: true });
  await assert.rejects(dismissFirstRunHelp(closed.controller), { message: SHUTTING_DOWN });
  const open = stubController({});
  assert.equal(await dismissFirstRunHelp(open.controller), SNAPSHOT);
  assert.equal(open.published.count, 1);
});

test("the save notice publishes only when it appears or clears", () => {
  const store = { onWriteError: () => {}, onWriteOk: () => {} };
  const { controller, published } = stubController({ store });
  watchSaves(controller);
  store.onWriteError();
  store.onWriteError();
  assert.equal(controller.saveNotice, SAVE_FAILED);
  assert.equal(published.count, 1);
  store.onWriteOk();
  store.onWriteOk();
  assert.equal(controller.saveNotice, null);
  assert.equal(published.count, 2);
});
