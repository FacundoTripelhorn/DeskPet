import assert from "node:assert/strict";
import test from "node:test";
import { FOLLOW_THRESHOLD, ResizeAction, SCROLL_IDLE_MS, createChatFollow } from "./chat-follow.mjs";

const CONVERSATION = "conversation-a";
const OTHER_CONVERSATION = "conversation-b";
const REQUEST = "request-1";
const OTHER_REQUEST = "request-2";
const AT_BOTTOM = 0;
const FAR_UP = 600;

/** A chat whose distance from the bottom the test sets, with a timer it fires by hand. */
function harness() {
  const chat = { distance: /** @type {number | null} */ (AT_BOTTOM) };
  /** @type {Array<{ fn: () => void, ms: number, cleared: boolean }>} */
  const timers = [];
  const follow = createChatFollow({
    distanceFromBottom: () => chat.distance,
    setTimer: (fn, ms) => {
      const timer = { fn, ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      /** @type {{ cleared: boolean }} */ (timer).cleared = true;
    },
  });
  const live = () => timers.filter((timer) => !timer.cleared);
  const fireIdle = () => {
    for (const timer of live()) {
      timer.cleared = true;
      timer.fn();
    }
  };
  return { chat, follow, live, fireIdle };
}

test("a fresh chat follows the stream, including layout-only growth", () => {
  const { follow } = harness();
  assert.equal(follow.following, true);
  assert.equal(follow.contentResized(), ResizeAction.BOTTOM);
});

test("wheel-away stops following at once and keeps the reader's place as content grows", () => {
  const { follow, chat, fireIdle } = harness();
  follow.userScrollStarted();
  assert.equal(follow.following, false);
  assert.equal(follow.contentResized(), ResizeAction.NONE);
  chat.distance = FAR_UP;
  fireIdle();
  assert.equal(follow.following, false);
  assert.equal(follow.userScrolling, false);
  assert.equal(follow.contentResized(), ResizeAction.NONE);
});

test("returning to the bottom resumes following once the gesture settles", () => {
  const { follow, chat } = harness();
  follow.userScrollStarted();
  chat.distance = FOLLOW_THRESHOLD - 1;
  follow.scrollEnded();
  assert.equal(follow.following, true);
});

test("a gesture that ends just outside the threshold does not follow", () => {
  const { follow, chat } = harness();
  follow.userScrollStarted();
  chat.distance = FOLLOW_THRESHOLD;
  follow.scrollEnded();
  assert.equal(follow.following, false);
});

test("scroll events re-arm the idle fallback only during a reader's gesture", () => {
  const { follow, live } = harness();
  follow.scrolled();
  assert.equal(live().length, 0, "programmatic scrolls start no timer");
  follow.userScrollStarted();
  follow.scrolled();
  follow.scrolled();
  assert.equal(live().length, 1, "one timer, restarted by each scroll");
  assert.equal(live()[0].ms, SCROLL_IDLE_MS);
});

test("scrollend settles the gesture and cancels the idle fallback", () => {
  const { follow, live } = harness();
  follow.userScrollStarted();
  follow.scrollEnded();
  assert.equal(follow.userScrolling, false);
  assert.equal(live().length, 0);
});

test("an unmounted chat keeps the follow intent it had when a gesture settles", () => {
  const { follow, chat } = harness();
  follow.userScrollStarted();
  chat.distance = null;
  follow.scrollEnded();
  assert.equal(follow.userScrolling, false);
  assert.equal(follow.following, false);
});

test("keyboard focus in the transcript keeps the focused control visible, not the bottom", () => {
  const { follow } = harness();
  follow.transcriptFocused();
  assert.equal(follow.following, false);
  assert.equal(follow.contentResized(), ResizeAction.KEEP_FOCUS_VISIBLE);
});

test("focus then an explicit scroll: the old focus can no longer recapture the view", () => {
  const { follow, chat, fireIdle } = harness();
  follow.transcriptFocused();
  follow.userScrollStarted();
  assert.equal(follow.contentResized(), ResizeAction.NONE, "nothing moves while the reader scrolls");
  chat.distance = FAR_UP;
  fireIdle();
  assert.equal(follow.contentResized(), ResizeAction.NONE);
});

test("Tab or Space on Allow once or Deny neither stops following nor revives an older focus", () => {
  const { follow } = harness();
  follow.approvalFocused();
  assert.equal(follow.following, true);
  assert.equal(follow.contentResized(), ResizeAction.BOTTOM);

  const focused = harness().follow;
  focused.transcriptFocused();
  focused.approvalFocused();
  assert.equal(focused.contentResized(), ResizeAction.NONE);
});

test("an approval that fits below the stream keeps following", () => {
  const { follow } = harness();
  follow.approvalRevealed({ requestId: REQUEST, conversationId: CONVERSATION, pauseFollowing: false });
  assert.equal(follow.following, true);
  assert.equal(follow.approvalsChanged([], CONVERSATION), false, "nothing was paused, so nothing resumes");
});

test("a new approval outranks focus left on an older transcript control", () => {
  const { follow } = harness();
  follow.transcriptFocused();
  follow.approvalRevealed({ requestId: REQUEST, conversationId: CONVERSATION, pauseFollowing: false });
  assert.equal(follow.contentResized(), ResizeAction.NONE);
});

test("an oversized approval, or one above queued content, pauses following until it goes away", () => {
  const { follow } = harness();
  follow.approvalRevealed({ requestId: REQUEST, conversationId: CONVERSATION, pauseFollowing: true });
  assert.equal(follow.following, false);
  assert.equal(follow.contentResized(), ResizeAction.NONE, "the stream must not push the card out of view");
  assert.equal(follow.approvalsChanged([REQUEST], CONVERSATION), false, "still waiting");
  assert.equal(follow.approvalsChanged([], CONVERSATION), true);
  assert.equal(follow.following, true, "streaming continues to follow after the request disappears");
});

test("following does not resume after an approval if the reader scrolled meanwhile", () => {
  const { follow, chat, fireIdle } = harness();
  follow.approvalRevealed({ requestId: REQUEST, conversationId: CONVERSATION, pauseFollowing: true });
  follow.userScrollStarted();
  chat.distance = FAR_UP;
  fireIdle();
  assert.equal(follow.approvalsChanged([], CONVERSATION), false);
  assert.equal(follow.following, false);
});

test("following does not resume after an approval if the reader focused the transcript meanwhile", () => {
  const { follow } = harness();
  follow.approvalRevealed({ requestId: REQUEST, conversationId: CONVERSATION, pauseFollowing: true });
  follow.transcriptFocused();
  assert.equal(follow.approvalsChanged([], CONVERSATION), false);
});

test("following resumes only in the conversation that was paused", () => {
  const { follow } = harness();
  follow.approvalRevealed({ requestId: REQUEST, conversationId: CONVERSATION, pauseFollowing: true });
  assert.equal(follow.approvalsChanged([], OTHER_CONVERSATION), false);
  assert.equal(follow.approvalsChanged([], CONVERSATION), false, "the pause was used up");
});

test("following does not resume while another approval still waits", () => {
  const { follow } = harness();
  follow.approvalRevealed({ requestId: REQUEST, conversationId: CONVERSATION, pauseFollowing: true });
  assert.equal(follow.approvalsChanged([OTHER_REQUEST], CONVERSATION), false);
  assert.equal(follow.following, false);
});

test("a reader who was not following before the approval is not pulled to the bottom after it", () => {
  const { follow, chat } = harness();
  follow.userScrollStarted();
  chat.distance = FAR_UP;
  follow.scrollEnded();
  follow.approvalRevealed({ requestId: REQUEST, conversationId: CONVERSATION, pauseFollowing: true });
  assert.equal(follow.approvalsChanged([], CONVERSATION), false);
});

test("sending or opening a conversation follows again", () => {
  const { follow } = harness();
  follow.transcriptFocused();
  follow.follow();
  assert.equal(follow.following, true);
  assert.equal(follow.contentResized(), ResizeAction.BOTTOM);
});

test("following again lets a running gesture settle on its own; New reply below ends it", () => {
  const { follow, live } = harness();
  follow.userScrollStarted();
  follow.follow();
  assert.equal(follow.userScrolling, true);
  assert.equal(live().length, 1);
  follow.jumpToBottom();
  assert.equal(follow.userScrolling, false);
  assert.equal(follow.following, true);
  assert.equal(live().length, 0);
});

test("dispose stops the idle timer", () => {
  const { follow, live } = harness();
  follow.userScrollStarted();
  follow.dispose();
  assert.equal(live().length, 0);
});
