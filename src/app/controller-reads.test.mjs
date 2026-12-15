import assert from "node:assert/strict";
import test from "node:test";
import { RESUME_CANCELLED } from "./continue-restore.mjs";
import { MARK_ALL_FAILED, applyStoredRead, awaitHistoryWrites, markAllRead, settleHistoryWrites, trackHistoryWrite } from "./controller-reads.mjs";

const SAVED_ID = "saved";
const READ_REPLY = "m1";
const UNREAD_REPLY = "m2";
const SHORT_WAIT_MS = 5;

/** @param {Record<string, unknown>} fields */
function stubController(fields = {}) {
  return /** @type {import("./controller.mjs").DeskPetController} */ (/** @type {unknown} */ ({
    closed: false,
    historyWritePending: new Map(),
    resumeToken: 1,
    resumeWaiters: new Set(),
    shutdownWaitMs: SHORT_WAIT_MS,
    viewing: null,
    trackedRuntimes: () => [],
    publish() {},
    snapshot: () => ({}),
    ...fields,
  }));
}

test("History writes for one conversation run in order, and a failed one does not block the next", async () => {
  const controller = stubController();
  const failed = trackHistoryWrite(controller, SAVED_ID, Promise.reject(new Error("disk full")));
  await assert.rejects(failed, /disk full/);
  const next = trackHistoryWrite(controller, SAVED_ID, Promise.resolve(READ_REPLY));
  assert.equal(await next, READ_REPLY);
  await awaitHistoryWrites(controller, SAVED_ID);
  await settleHistoryWrites(controller, SHORT_WAIT_MS);
  assert.equal(controller.historyWritePending.size, 0);
});

test("Continue stops waiting on a History write that never finishes", async () => {
  const controller = stubController();
  // The deadline timers do not keep the process alive; this test does.
  const hold = setTimeout(() => {}, 1_000);
  trackHistoryWrite(controller, SAVED_ID, new Promise(() => {}));
  await assert.rejects(awaitHistoryWrites(controller, SAVED_ID, { token: 1, ms: SHORT_WAIT_MS }), new RegExp(RESUME_CANCELLED));
  assert.equal(controller.resumeWaiters.size, 0);
  // Quit gives up after its deadline too, and never rejects.
  await settleHistoryWrites(controller, SHORT_WAIT_MS);
  clearTimeout(hold);
});

test("a saved read clears only those replies on the conversation on screen", () => {
  const controller = stubController({ viewing: { id: SAVED_ID, unreadMessageIds: [READ_REPLY, UNREAD_REPLY] } });
  applyStoredRead(controller, SAVED_ID, [READ_REPLY]);
  assert.deepEqual(controller.viewing?.unreadMessageIds, [UNREAD_REPLY]);
  applyStoredRead(controller, SAVED_ID, null);
  assert.equal(controller.viewing && "unreadMessageIds" in controller.viewing, false);
});

test("Mark all as read tries every conversation and says so when one fails", async () => {
  const marked = /** @type {string[]} */ ([]);
  const controller = stubController({
    runtime: { unread: new Set(), commitActiveRead: async () => { throw new Error("disk full"); } },
    store: { markRead: async (/** @type {string} */ id) => { marked.push(id); } },
    unreadSummary: () => ({ conversations: [{ id: "current", current: true }, { id: SAVED_ID, current: false }] }),
  });
  await assert.rejects(markAllRead(controller), new RegExp(MARK_ALL_FAILED));
  assert.deepEqual(marked, [SAVED_ID]);
});
