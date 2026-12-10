import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { LiveStatus } from "../app/live-status.mjs";
import { MAX_LIVE_SESSIONS, SHIPPED_MAX_LIVE_SESSIONS, capacityMessage } from "../app/session-limits.mjs";
import {
  attentionElsewhere,
  capacityNote,
  errorBesideCapacityNote,
  rememberShownProblems,
  shownFailedStart,
} from "./attention.mjs";
import { createDraftStore } from "./drafts.mjs";

/* The at-capacity note, the Couldn't start note and the attention strip under the panel header. */

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";
const SECRET = "rm -rf ./build && echo private prompt text";

/**
 * A live row as main publishes it. `leak` stands for content a row must never carry or pass on.
 * @param {string} id
 * @param {Record<string, unknown>} [overrides]
 */
const row = (id, overrides = {}) => ({
  conversationId: id,
  title: id === A ? "Refactor tests" : id === B ? "Migrate handlers" : "Tidy imports",
  context: { kind: "project", label: id === A ? "deskpet" : id === B ? "api-service" : "tools" },
  status: LiveStatus.WORKING,
  focused: false,
  unread: 0,
  queued: 0,
  since: 1,
  ...overrides,
});

/**
 * A is on screen with limit 2.
 * @param {Record<string, unknown>} [overrides]
 */
function snapshot(overrides = {}) {
  return {
    capacity: { used: 2, limit: SHIPPED_MAX_LIVE_SESSIONS },
    capacityRefused: false,
    panelOpen: true,
    viewing: null,
    conversation: { id: A, title: "Refactor tests" },
    live: [row(A, { focused: true }), row(B)],
    messages: [{ id: "m", role: "user", content: SECRET }],
    ...overrides,
  };
}

/** @returns {Map<string, string>} */
const none = () => new Map();

test("the at-capacity note shows only for a refused draft on screen while every slot is taken, with the snapshot's numbers", () => {
  const refused = snapshot({ capacityRefused: true, live: [row(A), row(B)], conversation: { id: C, title: null } });
  assert.deepEqual(capacityNote(refused), {
    text: "2 of 2 Cursor sessions are running. End one in History to start this conversation.",
  });
  assert.equal(capacityNote({ ...refused, capacity: { used: 3, limit: 3 } })?.text,
    "3 of 3 Cursor sessions are running. End one in History to start this conversation.", "never a fixed 2");
  assert.equal(capacityNote(snapshot()), null, "nothing was refused");
  assert.equal(capacityNote({ ...refused, capacity: { used: 1, limit: 2 } }), null, "a slot is free again");
  assert.equal(capacityNote({ ...refused, viewing: { id: B } }), null, "a saved conversation is on screen");
  assert.equal(capacityNote({ ...refused, capacity: { used: 1, limit: MAX_LIVE_SESSIONS } }), null, "one session allowed");
  assert.equal(capacityNote(null), null);
});

test("the error row does not repeat the refusal the note explains, but keeps any other error", () => {
  const refused = snapshot({ capacityRefused: true });
  const limitMessage = capacityMessage(SHIPPED_MAX_LIVE_SESSIONS);
  assert.equal(errorBesideCapacityNote(limitMessage, refused), null);
  assert.equal(errorBesideCapacityNote("Could not open that conversation.", refused), "Could not open that conversation.");
  assert.equal(errorBesideCapacityNote(limitMessage, snapshot()), limitMessage, "without the note the error row says it");
  assert.equal(errorBesideCapacityNote(null, refused), null);
});

test("Dismiss is offered only for the Couldn't start conversation on screen", () => {
  const failed = snapshot({ live: [row(A, { focused: true, status: LiveStatus.START_FAILED }), row(B)] });
  assert.deepEqual(shownFailedStart(failed), { conversationId: A, title: "Refactor tests" });
  for (const status of Object.values(LiveStatus).filter((value) => value !== LiveStatus.START_FAILED)) {
    assert.equal(shownFailedStart(snapshot({ live: [row(A, { focused: true, status }), row(B)] })), null, status);
  }
  // A background Couldn't start row is never dismissed from here, nor over a saved view or with limit 1.
  assert.equal(shownFailedStart(snapshot({ live: [row(A, { focused: true }), row(B, { status: LiveStatus.START_FAILED })] })), null);
  assert.equal(shownFailedStart({ ...failed, viewing: { id: C } }), null);
  assert.equal(shownFailedStart({ ...failed, capacity: { used: 0, limit: MAX_LIVE_SESSIONS } }), null);
});

test("the attention strip names one background conversation that failed, disconnected or could not start", () => {
  for (const [status, word] of [[LiveStatus.FAILED, "Failed"], [LiveStatus.DISCONNECTED, "Disconnected"], [LiveStatus.START_FAILED, "Couldn't start"]]) {
    assert.deepEqual(attentionElsewhere(snapshot({ live: [row(A, { focused: true }), row(B, { status })] }), none()), {
      one: { conversationId: B, title: "Migrate handlers", label: "api-service", status: word },
      count: 1,
    }, status);
  }
  // Waiting requests have their strip, unread replies theirs; running or ending ones need nothing.
  for (const status of [LiveStatus.NEEDS_YOU, LiveStatus.COMPLETED, LiveStatus.READY, LiveStatus.WORKING, LiveStatus.STARTING, LiveStatus.ENDING]) {
    assert.equal(attentionElsewhere(snapshot({ live: [row(A, { focused: true }), row(B, { status, unread: 2 })] }), none()), null, status);
  }
  // The conversation on screen is not "elsewhere", unless a saved conversation covers it.
  const shownFailed = snapshot({ live: [row(A, { focused: true, status: LiveStatus.FAILED }), row(B)] });
  assert.equal(attentionElsewhere(shownFailed, none()), null);
  assert.deepEqual(attentionElsewhere({ ...shownFailed, viewing: { id: C } }, none())?.one,
    { conversationId: null, title: "Refactor tests", label: "deskpet", status: "Failed" });
  assert.equal(attentionElsewhere({ live: [] }, none()), null);
  assert.equal(attentionElsewhere(null, none()), null);
});

test("several conversations needing attention are counted, not named", () => {
  const several = snapshot({
    live: [row(A, { focused: true }), row(B, { status: LiveStatus.DISCONNECTED }), row(C, { status: LiveStatus.START_FAILED })],
  });
  assert.deepEqual(attentionElsewhere(several, none()), { one: null, count: 2 });
});

test("nothing from a background conversation but its title, folder and status reaches the strip", () => {
  const leaky = snapshot({ live: [row(A, { focused: true }), row(B, { status: LiveStatus.FAILED, prompt: SECRET, command: SECRET, messages: [SECRET] })] });
  const attention = attentionElsewhere(leaky, none());
  assert.deepEqual(Object.keys(attention?.one ?? {}).sort(), ["conversationId", "label", "status", "title"]);
  assert.equal(JSON.stringify(attention).includes(SECRET), false);
  assert.equal(JSON.stringify(capacityNote({ ...leaky, capacityRefused: true })).includes(SECRET), false);
  assert.equal(JSON.stringify(shownFailedStart(leaky)).includes(SECRET), false);
});

test("a problem the open panel showed is not announced again until that conversation's status changes", () => {
  const seen = none();
  // B failed while it was on screen.
  rememberShownProblems(seen, snapshot({ conversation: { id: B }, live: [row(A), row(B, { focused: true, status: LiveStatus.FAILED })] }), true);
  const back = snapshot({ live: [row(A, { focused: true }), row(B, { status: LiveStatus.FAILED })] });
  rememberShownProblems(seen, back, true);
  assert.equal(attentionElsewhere(back, seen), null);
  // Its next turn ran and failed again in the background: that one is announced.
  rememberShownProblems(seen, snapshot({ live: [row(A, { focused: true }), row(B, { status: LiveStatus.WORKING })] }), true);
  assert.equal(attentionElsewhere(back, seen)?.count, 1);

  // Only an open panel showing it, never a saved view over it or a hidden panel, counts as shown.
  const hidden = none();
  rememberShownProblems(hidden, snapshot({ panelOpen: false, live: [row(A, { focused: true, status: LiveStatus.DISCONNECTED })] }), true);
  rememberShownProblems(hidden, snapshot({ viewing: { id: C }, live: [row(A, { focused: true, status: LiveStatus.DISCONNECTED })] }), true);
  assert.equal(hidden.size, 0);
  // A conversation that leaves `live` is forgotten.
  rememberShownProblems(seen, snapshot({ live: [row(A, { focused: true })] }), true);
  assert.equal(seen.size, 0);
});

test("History or Settings over the conversation does not count as showing its problem", () => {
  for (const status of [LiveStatus.FAILED, LiveStatus.DISCONNECTED, LiveStatus.START_FAILED]) {
    const seen = none();
    // A failed, disconnected or could not start while History or Settings covered it.
    rememberShownProblems(seen, snapshot({ live: [row(A, { focused: true, status }), row(B)] }), false);
    assert.equal(seen.size, 0, `${status} is not recorded as seen`);
    // The person picks B in History: A's problem is announced.
    const moved = snapshot({ conversation: { id: B }, live: [row(A, { status }), row(B, { focused: true })] });
    rememberShownProblems(seen, moved, true);
    assert.deepEqual(attentionElsewhere(moved, seen)?.one?.conversationId, A, `${status} is announced`);
  }
  // A saved conversation opened from History does not hide it either.
  const viewed = snapshot({ viewing: { id: C }, live: [row(A, { focused: true, status: LiveStatus.FAILED }), row(B)] });
  const seen = none();
  rememberShownProblems(seen, snapshot({ live: [row(A, { focused: true, status: LiveStatus.FAILED }), row(B)] }), false);
  rememberShownProblems(seen, viewed, true);
  assert.equal(attentionElsewhere(viewed, seen)?.count, 1);
});

test("a problem shown earlier is still forgotten while History or Settings covers the conversation", () => {
  const seen = none();
  rememberShownProblems(seen, snapshot({ live: [row(A, { focused: true, status: LiveStatus.FAILED }), row(B)] }), true);
  assert.equal(seen.get(A), LiveStatus.FAILED);
  // Its status changes while History is open: the entry goes.
  rememberShownProblems(seen, snapshot({ live: [row(A, { focused: true }), row(B)] }), false);
  assert.equal(seen.size, 0);
  rememberShownProblems(seen, snapshot({ live: [row(A, { focused: true, status: LiveStatus.DISCONNECTED }), row(B)] }), true);
  // It leaves `live` while Settings is open: the entry goes.
  rememberShownProblems(seen, snapshot({ conversation: { id: B }, live: [row(B, { focused: true })] }), false);
  assert.equal(seen.size, 0);
});

test("a dismissed conversation's stored draft is discarded", () => {
  const drafts = createDraftStore();
  drafts.switchTo(A, "");
  drafts.switchTo(B, "Retry the migration");
  assert.equal(drafts.peek(A), "Retry the migration");
  drafts.discard(A);
  assert.equal(drafts.peek(A), "");
  assert.equal(drafts.switchTo(A, ""), "", "nothing comes back for it");
});

const read = (/** @type {string} */ name) => readFileSync(new URL(name, import.meta.url), "utf8");

test("the strips are polite live regions in one order, and their actions only show or dismiss", () => {
  const strips = read("./AttentionStrips.tsx");
  const panelStrips = read("./PanelStrips.tsx");
  assert.match(strips, /<div className="attention-live" role="status" aria-live="polite">/);
  assert.match(strips, /<div className="capacity-live" role="status" aria-live="polite">/);
  const order = ["<CapacityNote ", "<StartFailedNote ", "<NeedsYouStrip ", "<AttentionStrip ", "<UnreadStrip "].map((tag) => panelStrips.indexOf(tag));
  assert.ok(order.every((index, position) => index > 0 && (position === 0 || index > order[position - 1])), "on screen first, then most urgent elsewhere");
  // Open shows a conversation; Show opens History. Nothing ends, stops, retries or answers.
  const attention = strips.slice(strips.indexOf("export function AttentionStrip"), strips.indexOf("export function StartFailedNote"));
  assert.match(attention, /onClick=\{\(\) => onShow\(one\.conversationId\)\}/);
  assert.match(attention, /onClick=\{onShowAll\}/);
  const panelSide = attention + panelStrips;
  assert.doesNotMatch(panelSide, /endSession|cancel\(|sendPrompt|answerPermission|removeQueued|selectConversation/);
  assert.match(panelStrips, /api\?\.dismissFailedStart\(\{ conversationId \}\)/);
  // The strips read the snapshot's summaries only, never a transcript, command or prompt.
  assert.doesNotMatch(strips + panelStrips, /\.messages|\.approvals|\.command|\.prompt|rawInput/);
  // A problem counts as shown only while History and Settings leave the conversation on screen.
  assert.match(read("./panel-main.tsx"), /useSeenProblems\(snapshot, !historyOpen && !settingsOpen\)/);
});
