import assert from "node:assert/strict";
import test from "node:test";
import { SEEN_TOLERANCE, attending, createSeenReporter, measureRows, repliesSeen, unreadBelow, unreadElsewhere } from "./read-tracking.mjs";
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

test("repeated checks send each reply once; reset or a failed delivery allows another try", async () => {
  const sent = [];
  let result = { ok: true };
  const reporter = createSeenReporter({ send: async (conversationId, ids) => { sent.push([conversationId, ids]); return result; } });
  assert.deepEqual(reporter.report("c1", ["r1", "r1", "r2"]), ["r1", "r2"]);
  assert.deepEqual(reporter.report("c1", ["r1", "r2"]), [], "same snapshot again");
  assert.deepEqual(reporter.report("c2", ["r1"]), ["r1"], "keyed by conversation");
  await Promise.resolve();
  reporter.reset();
  assert.deepEqual(reporter.report("c1", ["r1"]), ["r1"], "focus came back: main may accept now");
  result = undefined; // the bridge gave no result: it never arrived
  assert.deepEqual(reporter.report("c1", ["r3"]), ["r3"]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(reporter.report("c1", ["r3"]), ["r3"], "retried after a lost report");
  const failing = createSeenReporter({ send: () => { throw new Error("no bridge"); } });
  assert.deepEqual(failing.report("c1", ["r1"]), []);
  assert.equal(sent.length, 5);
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
  const snapshot = (content, status = "complete", unread = ["a1"]) => ({
    conversation: { id: "c", unreadMessageIds: unread },
    messages: [
      { id: "u1", role: "user", createdAt: 1, content: "Q", status: "complete" },
      { id: "a1", role: "assistant", createdAt: 2, content, status },
    ],
  });
  assert.deepEqual(bubbleReadableReplies(snapshot("Short answer.")), ["a1"]);
  assert.deepEqual(bubbleReadableReplies(snapshot("x".repeat(400))), [], "long: Continue in panel");
  assert.deepEqual(bubbleReadableReplies(snapshot("```js\nx\n```")), [], "code is shown as [code]");
  assert.deepEqual(bubbleReadableReplies(snapshot("Short", "streaming")), []);
  assert.deepEqual(bubbleReadableReplies(snapshot("Short", "complete", [])), []);
});
