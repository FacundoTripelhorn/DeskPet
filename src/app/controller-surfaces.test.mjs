import assert from "node:assert/strict";
import test from "node:test";
import { Settle } from "../providers/cursor/adapter-permissions.mjs";
import { onRuntimeChange, trackedRuntimes } from "./controller-runtimes.mjs";
import { shutdown } from "./controller-shutdown.mjs";
import { BUBBLE_CLOSED, armSpeechPreview, assertQuickBubbleOpen, setPanelOpen, setPetHidden, setQuickBubbleOpen, showFocusedConversation } from "./controller-surfaces.mjs";
import { ConversationStatus } from "./conversation-status.mjs";

const REPLY_ID = "reply";
const REPLY_TEXT = "Done: the tests pass.";
const NO_WAIT_MS = 0;
const FOCUSED_ID = "focused";
const LIVE_ID = "live";
/** What the fake runtime records as Quit reaches each step. */
const Step = Object.freeze({ INTERRUPTED: "interrupted", READS: "reads", SAVED: "saved" });

/** @param {Record<string, unknown>} fields */
function stubController(fields = {}) {
  const runtime = { conversation: { id: FOCUSED_ID } };
  const counts = { published: 0 };
  const controller = /** @type {import("./controller.mjs").DeskPetController} */ (/** @type {unknown} */ ({
    closed: false,
    panelOpen: false,
    quickBubbleOpen: false,
    petHidden: false,
    prefs: { settings: { desktopPreviews: true }, previewMs: NO_WAIT_MS },
    previewTimer: null,
    speechPreview: null,
    runtime,
    backgroundTimers: new Map(),
    disconnectedRuntimes: [],
    restoreRuntime: null,
    manager: { runtimes: new Map() },
    trackedRuntimes: () => [],
    notePanelShown() {},
    publish: () => { counts.published += 1; },
    snapshot: () => ({}),
    ...fields,
  }));
  return { controller, runtime, counts };
}

test("the panel and the Quick Bubble are never open together, and a hidden pet opens neither", () => {
  const { controller } = stubController();
  setQuickBubbleOpen(controller, true);
  assert.equal(controller.quickBubbleOpen, true);
  setPanelOpen(controller, true);
  assert.deepEqual([controller.panelOpen, controller.quickBubbleOpen], [true, false]);
  setQuickBubbleOpen(controller, true);
  assert.equal(controller.quickBubbleOpen, false);
  assert.throws(() => assertQuickBubbleOpen(controller), (error) => error.message === BUBBLE_CLOSED);
});

test("putting Dinosaurio away denies every waiting request and drops the preview", () => {
  const denied = /** @type {string[]} */ ([]);
  const background = { denyApprovals: (/** @type {string} */ reason) => denied.push(reason) };
  const { controller, runtime } = stubController({ trackedRuntimes: () => [background] });
  armSpeechPreview(controller, { id: REPLY_ID, content: REPLY_TEXT }, runtime);
  assert.equal(controller.speechPreview?.messageId, REPLY_ID);
  setPetHidden(controller, true);
  assert.deepEqual(denied, [Settle.HIDDEN]);
  assert.equal(controller.speechPreview, null);
});

test("a background runtime's change publishes later, once, and a focused one at once", () => {
  const { controller, runtime, counts } = stubController();
  const background = {};
  onRuntimeChange(controller, background, { visible: false });
  onRuntimeChange(controller, background, { visible: false });
  assert.deepEqual([counts.published, controller.backgroundTimers.size], [0, 1]);
  onRuntimeChange(controller, runtime, null);
  onRuntimeChange(controller, background, { visible: true });
  assert.deepEqual([counts.published, controller.backgroundTimers.size], [2, 0]);
});

test("each runtime is tracked once, focused first", () => {
  const { controller, runtime } = stubController();
  const live = { conversation: { id: LIVE_ID } };
  controller.manager.runtimes.set(LIVE_ID, live);
  controller.disconnectedRuntimes = [live, runtime];
  assert.deepEqual(trackedRuntimes(controller), [runtime, live]);
});

test("Quit ends an active conversation as interrupted when a turn still runs, and runs once", async () => {
  const conversation = { status: ConversationStatus.ACTIVE };
  const steps = /** @type {string[]} */ ([]);
  const runtime = {
    conversation,
    sessions: [{ active: true }],
    turnInFlight: () => true,
    markInterrupted: () => steps.push(Step.INTERRUPTED),
    touch() {},
    settleReads: async () => steps.push(Step.READS),
    denyApprovals: (/** @type {string} */ reason) => steps.push(reason),
    saveActive: () => steps.push(Step.SAVED),
  };
  const { controller } = stubController({
    shutdownWaitMs: NO_WAIT_MS,
    firstRunWrite: Promise.resolve(),
    store: null,
    abandonResume() {},
    clearSpeechPreview() {},
    trackedRuntimes: () => [runtime],
    settleHistoryWrites: async () => undefined,
    manager: { disposeAll: async () => ({ unresolved: 0 }) },
  });
  await shutdown(controller);
  await shutdown(controller);
  assert.equal(conversation.status, ConversationStatus.INTERRUPTED);
  assert.deepEqual(steps, [Step.INTERRUPTED, Step.READS, Settle.CLOSED, Step.SAVED]);
  assert.equal(runtime.sessions[0].active, false);
});

test("the problem bubble's Open leaves a saved conversation for the focused one, and reconnects nothing", () => {
  const closed = [];
  const { controller } = stubController({
    viewing: { id: "saved" },
    viewToken: 0,
    closeViewing() { closed.push(controller.viewing); controller.viewing = null; },
  });
  showFocusedConversation(controller);
  assert.deepEqual(closed, [{ id: "saved" }], "the saved conversation gives way");
  assert.equal(controller.viewToken, 1, "a saved conversation still loading cannot come back");
  assert.equal(controller.panelOpen, true);

  showFocusedConversation(controller);
  assert.equal(closed.length, 1, "nothing to leave the second time");
  assert.equal(controller.viewToken, 1);
});

test("the problem bubble's Open is refused while DeskPet shuts down", () => {
  const { controller } = stubController({ closed: true });
  assert.throws(() => showFocusedConversation(controller));
  assert.equal(controller.panelOpen, false);
});
