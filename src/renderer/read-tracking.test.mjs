import assert from "node:assert/strict";
import test from "node:test";
import { MAX_REPORTS, SEEN_TOLERANCE, attending, createSeenReporter, measureRows, repliesSeen, unreadBelow, unreadElsewhere } from "./read-tracking.mjs";
import { bubbleReadableReplies } from "./quick-bubble.mjs";

const viewport = { top: 100, bottom: 500 };
const look = { attending: true, viewport };

test("a reply is seen when its end is on screen while the page is attended", () => {
  const rows = [
    { id: "above", top: 0, bottom: 90 }, // scrolled past: its end is not on screen now
    { id: "end-visible", top: 50, bottom: 300 }, // started above, ends on screen
    { id: "whole", top: 320, bottom: 480 },
    { id: "at-edge", top: 400, bottom: 500 + SEEN_TOLERANCE },
    { id: "cut-off", top: 450, bottom: 700 }, // its end is below the list
    { id: "not-unread", top: 200, bottom: 260 },
  ];
  const unreadIds = ["above", "end-visible", "whole", "at-edge", "cut-off"];
  assert.deepEqual(repliesSeen({ unreadIds, rows, ...look }), ["end-visible", "whole", "at-edge"]);
});

test("nothing is seen while the page is not attended, or with nothing laid out", () => {
  const rows = [{ id: "a", top: 120, bottom: 200 }];
  assert.deepEqual(repliesSeen({ unreadIds: ["a"], rows, viewport, attending: false }), []);
  assert.deepEqual(repliesSeen({ unreadIds: ["a"], rows: [{ id: "a", top: 0, bottom: 0 }], ...look }), [], "a row with no height");
  assert.deepEqual(repliesSeen({ unreadIds: ["a"], rows, attending: true, viewport: { top: 0, bottom: 0 } }), [], "a list with no height");
  assert.deepEqual(repliesSeen({ unreadIds: [], rows, ...look }), []);
  assert.deepEqual(repliesSeen({ unreadIds: ["a"], rows: [{ id: "a", top: NaN, bottom: 200 }], ...look }), []);
});

test("attending needs focus, a visible page, and no overlay over the conversation", () => {
  assert.equal(attending({ hasFocus: true, visibility: "visible", overlay: false }), true);
  assert.equal(attending({ hasFocus: false, visibility: "visible", overlay: false }), false, "another app has focus");
  assert.equal(attending({ hasFocus: true, visibility: "hidden", overlay: false }), false, "window hidden");
  assert.equal(attending({ hasFocus: true, visibility: "visible", overlay: true }), false, "History or Settings covers it");
});

test("New reply below appears only for an unread reply ending under the visible list", () => {
  assert.equal(unreadBelow({ unreadIds: ["a"], rows: [{ id: "a", top: 450, bottom: 700 }], viewport }), true);
  assert.equal(unreadBelow({ unreadIds: ["a"], rows: [{ id: "a", top: 120, bottom: 200 }], viewport }), false);
  assert.equal(unreadBelow({ unreadIds: [], rows: [{ id: "a", top: 450, bottom: 700 }], viewport }), false);
});

test("a reply is never sent twice at once, and is sent again after main answered", async () => {
  const sent = [];
  let answer;
  const reporter = createSeenReporter({
    send: (conversationId, ids) => {
      sent.push([conversationId, ids]);
      return new Promise((resolve) => { answer = resolve; });
    },
  });
  assert.deepEqual(reporter.report("c1", ["r1", "r1", "r2"]), ["r1", "r2"]);
  assert.deepEqual(reporter.report("c1", ["r1", "r2"]), [], "in flight: repeated snapshots and scrolls wait");
  assert.deepEqual(reporter.report("c2", ["r1"]), ["r1"], "keyed by conversation");
  answer({ ok: true });
  await new Promise((resolve) => setImmediate(resolve));
  // Main answered but the reply is still on screen and unread (a failed save, or a stale
  // report after a switch): the next check retries instead of waiting for a focus change.
  assert.deepEqual(reporter.report("c2", ["r1"]), ["r1"]);
  assert.equal(sent.length, 3);
});

test("retries are bounded per stretch of attention, and reset starts a new one", async () => {
  let sends = 0;
  const reporter = createSeenReporter({ send: async () => { sends += 1; return { ok: true }; } });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  for (let check = 0; check < 10; check += 1) {
    reporter.report("c1", ["r1"]);
    await settle();
  }
  assert.equal(sends, MAX_REPORTS, "a reply that stays unread is not resent forever");
  reporter.reset();
  reporter.report("c1", ["r1"]);
  assert.equal(sends, MAX_REPORTS + 1, "focus, visibility or another conversation allows more");
});

test("a report that throws or rejects is forgotten, so the next check can try again", async () => {
  const throwing = createSeenReporter({ send: () => { throw new Error("no bridge"); } });
  assert.deepEqual(throwing.report("c1", ["r1"]), []);
  assert.deepEqual(throwing.report("c1", ["r1"]), [], "a bridge that throws sends nothing, and is not stuck in flight");
  let calls = 0;
  const rejecting = createSeenReporter({ send: async () => { calls += 1; throw new Error("ipc"); } });
  rejecting.report("c1", ["r1"]);
  await new Promise((resolve) => setImmediate(resolve));
  rejecting.report("c1", ["r1"]);
  assert.equal(calls, 2);
});

test("rows are measured from data-message-id elements only", () => {
  const element = (id, top, bottom) => ({ getAttribute: () => id, getBoundingClientRect: () => ({ top, bottom }) });
  assert.deepEqual(measureRows([element("a", 1, 2), element(null, 3, 4)]), [{ id: "a", top: 1, bottom: 2 }]);
});

test("the panel line names other conversations only, one by title or several by number", () => {
  const unread = { total: 3, conversations: [
    { id: "c1", title: "Plan", count: 2, current: true },
    { id: "c2", title: "Trip", count: 1, current: false },
  ] };
  assert.equal(unreadElsewhere(unread, "c1").text, "New reply in “Trip”");
  assert.equal(unreadElsewhere(unread, "c2").id, "c1");
  assert.equal(unreadElsewhere(unread, "c3").text, "New replies in 2 conversations");
  assert.equal(unreadElsewhere({ total: 0, conversations: [] }, "c1"), null);
  assert.equal(unreadElsewhere(undefined, null), null);
});

test("the Quick Bubble reads only short finished replies it shows whole", () => {
  const snapshot = (content, status = "complete", unread = ["a1"], steps = undefined) => ({
    conversation: { id: "c", unreadMessageIds: unread },
    messages: [
      { id: "u1", role: "user", createdAt: 1, content: "Q", status: "complete" },
      { id: "a1", role: "assistant", createdAt: 2, content, status, ...(steps ? { steps } : {}) },
    ],
  });
  const step = (i) => ({ id: `s${i}`, title: "Read files", kind: "read", status: "completed" });
  assert.deepEqual(bubbleReadableReplies(snapshot("Short answer.")), ["a1"]);
  assert.deepEqual(bubbleReadableReplies(snapshot("x".repeat(400))), [], "long: Continue in panel");
  assert.deepEqual(bubbleReadableReplies(snapshot("```js\nx\n```")), [], "code is shown as [code]");
  assert.deepEqual(bubbleReadableReplies(snapshot("Short", "streaming")), []);
  assert.deepEqual(bubbleReadableReplies(snapshot("Short", "complete", [])), []);
  // The bubble draws text only, never steps: a reply with any step is not shown whole there.
  assert.deepEqual(bubbleReadableReplies(snapshot("Short answer.", "complete", ["a1"], [step(1)])), [], "one step");
  assert.deepEqual(bubbleReadableReplies(snapshot("Short answer.", "complete", ["a1"], [1, 2, 3, 4].map(step))), [], "four steps");
  assert.deepEqual(bubbleReadableReplies(snapshot("", "complete", ["a1"], [step(1)])), [], "steps and no text");
});
