import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createDraftStore, routeUnsent } from "./drafts.mjs";
import { needsYouAttention } from "./approval-view.mjs";

/*
 * The pet window (Quick Bubble and the desktop "Needs you" bubble) with two live conversations. Drafts stay with their conversation, and a request in a
 * conversation that is not focused is surfaced without its command.
 */

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const petMain = readFileSync(new URL("./pet-main.tsx", import.meta.url), "utf8");
const desktopBubble = readFileSync(new URL("./DesktopBubble.tsx", import.meta.url), "utf8");
const desktopRule = readFileSync(new URL("./desktop-bubble.mjs", import.meta.url), "utf8");
const bubble = readFileSync(new URL("./QuickBubble.tsx", import.meta.url), "utf8");

/** A React-style setter over a plain value, for the routing tests. */
function composer(initial = "") {
  const box = { value: initial };
  return { box, set: (update) => { box.value = typeof update === "function" ? update(box.value) : update; } };
}

test("Quick Bubble drafts follow the focused conversation A → B → A", () => {
  const drafts = createDraftStore();
  drafts.switchTo(A, "");
  // Typed for A, then the panel focuses B: B's bubble starts empty, A's text is kept for A.
  assert.equal(drafts.switchTo(B, "unsent for A"), "");
  assert.equal(drafts.switchTo(A, "unsent for B"), "unsent for A");
  assert.equal(drafts.switchTo(B, "unsent for A"), "unsent for B");
});

test("a late unsent reply for A goes back to A's draft, never into B's composer", () => {
  const drafts = createDraftStore();
  drafts.switchTo(A, "");
  const shown = composer("");
  // The send for A is in flight; meanwhile the panel focuses B and the person types there.
  shown.box.value = drafts.switchTo(B, "");
  shown.set("typing for B");
  assert.equal(routeUnsent(drafts, A, "Task for A", shown.set), false, "A is no longer shown");
  assert.equal(shown.box.value, "typing for B", "B's composer is untouched");
  assert.equal(drafts.peek(A), "Task for A");
  // Back on A, the message is there to send again; B's text is kept for B.
  shown.box.value = drafts.switchTo(A, shown.box.value);
  assert.equal(shown.box.value, "Task for A");
  assert.equal(drafts.peek(B), "typing for B");
});

test("an unsent reply for the conversation still shown goes back into the visible composer", () => {
  const drafts = createDraftStore();
  drafts.switchTo(A, "");
  const shown = composer("typed meanwhile");
  assert.equal(routeUnsent(drafts, A, "Task for A", shown.set), true);
  assert.equal(shown.box.value, "Task for A\ntyped meanwhile");
  assert.equal(drafts.peek(A), "");
});

test("a request in another conversation is counted, never described", () => {
  const approval = { requestId: "r1", command: "npm test", conversationId: A };
  assert.deepEqual(needsYouAttention({ approvals: [], needsYou: { count: 0 } }), { focused: null, more: 0, elsewhere: 0 });
  // Only B waits while A is focused: no command is available to show, only that one waits elsewhere.
  assert.deepEqual(needsYouAttention({ approvals: [], needsYou: { count: 1 } }), { focused: null, more: 0, elsewhere: 1 });
  // A waits too: A's command is shown, B adds to "+N more".
  assert.deepEqual(needsYouAttention({ approvals: [approval], needsYou: { count: 2 } }), { focused: approval, more: 1, elsewhere: 1 });
  assert.deepEqual(needsYouAttention({ approvals: [approval, { ...approval, requestId: "r2" }], needsYou: { count: 2 } }), { focused: approval, more: 1, elsewhere: 0 });
  assert.deepEqual(needsYouAttention({}), { focused: null, more: 0, elsewhere: 0 });
});

test("the pet window keeps one draft per conversation and routes unsent text to its own conversation", () => {
  // The same per-conversation draft hook as the panel; its store is tested above.
  assert.match(petMain, /= useConversationDraft\(snapshot\?\.conversation\.id \?\? null\)/);
  assert.match(petMain, /unsent=\{\{ putBack: putBackUnsent, shows \}\}/);
  // The bubble sends to the conversation it showed at Send and never restores into "whatever is shown".
  assert.match(bubble, /const target = snapshot\.conversation\.id;/);
  assert.match(bubble, /bridge\.sendPrompt\(\{ conversationId: target, text: outgoing \}\)/);
  assert.match(bubble, /unsent\.putBack\(target, outgoing\) : unsent\.shows\(target\)/);
  assert.doesNotMatch(bubble, /restoreDraft/);
});

test("background requests use the generic wording and the existing Review route only", () => {
  // Desktop bubble: the focused command, or "in another conversation" with no command at all.
  assert.match(desktopRule, /command: needsYouAttention\(snapshot\)\.focused\?\.command \?\? null/);
  assert.match(desktopBubble, /bubble\.command !== null\s+\? <><strong>Needs you<\/strong> · Run <code>\{shortCommand\(bubble\.command, 40\)\}<\/code>\?<\/>\s+: <><strong>Needs you<\/strong> · in another conversation<\/>/);
  for (const source of [petMain, desktopBubble, desktopRule]) assert.doesNotMatch(source, /approvals\[0\]/, "no fallback to an empty command");
  // Quick Bubble: a separate banner for another conversation, Review through reviewRequest.
  assert.match(bubble, /\{!needs && waitingElsewhere > 0 && <QuickNeedsElsewhere onReview=\{\(\) => void bridge\.reviewRequest\(\)\} \/>\}/);
  const strips = readFileSync(new URL("./AttentionStrips.tsx", import.meta.url), "utf8");
  const elsewhere = strips.slice(strips.indexOf("export function QuickNeedsElsewhere"));
  assert.match(elsewhere, /<strong>Needs you<\/strong> · in another conversation/);
  assert.match(elsewhere, /onClick=\{onReview\}/);
  assert.doesNotMatch(elsewhere, /command|approvals/);
  assert.doesNotMatch(bubble, /snapshot\.approvals/, "the bubble reads waiting requests only through needsYouAttention");
});
