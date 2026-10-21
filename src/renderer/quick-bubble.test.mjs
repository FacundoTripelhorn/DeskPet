import assert from "node:assert/strict";
import test from "node:test";
import {
  LONG_REPLY_CHARS,
  MAX_VISIBLE_MESSAGES,
  bubbleMessages,
  bubbleText,
  catClickAction,
  quickBubbleModel,
  replyNeedsPanel,
  shouldDismissOnBlur,
  shouldDismissOnKey,
  shouldDismissOnPointer,
  shouldFocusComposer,
} from "./quick-bubble.mjs";
import { restoreDraft } from "./composer.mjs";
import { sendOutcome } from "./connection.mjs";

let counter = 0;
const message = (role, content, status = "complete", extra = {}) => ({ id: `m${++counter}`, role, createdAt: counter, content, status, ...extra });

function snapshot(overrides = {}) {
  return {
    cli: { available: true, detail: "" },
    auth: { checked: true, authenticated: true, method: "cursor_login", reasonCode: null, reason: null },
    context: { kind: "general", label: "General chat" },
    setup: null,
    sessions: [{ deskpetSessionId: "d1", providerSessionId: "p1", cwd: "/x", active: true }],
    phase: "idle",
    messages: [],
    activity: null,
    queued: 0,
    error: null,
    errorKind: null,
    viewing: null,
    ...overrides,
  };
}

test("the bubble shows the latest exchange, not the whole conversation", () => {
  const messages = [
    message("user", "old question"), message("assistant", "old answer"),
    message("user", "new question"), message("assistant", "new answer", "streaming"),
  ];
  assert.deepEqual(bubbleMessages(messages).map((m) => m.content), ["new question", "new answer"]);
  assert.deepEqual(bubbleMessages([]), []);
  assert.deepEqual(bubbleMessages(undefined), []);
});

test("queued follow-ups appear after the reply they wait behind, and do not hide it", () => {
  const messages = [
    message("user", "first"), message("assistant", "working", "streaming"),
    message("user", "second", "queued"), message("user", "third", "queued"),
  ];
  assert.deepEqual(bubbleMessages(messages).map((m) => [m.content, m.status]), [
    ["first", "complete"], ["working", "streaming"], ["second", "queued"], ["third", "queued"],
  ]);
});

test("the bubble caps what it shows and skips empty assistant messages", () => {
  const many = Array.from({ length: 12 }, (_, i) => message("user", `queued ${i}`, "queued"));
  assert.equal(bubbleMessages(many).length, MAX_VISIBLE_MESSAGES);
  const messages = [message("user", "q"), message("assistant", "", "complete")];
  assert.deepEqual(bubbleMessages(messages).map((m) => m.role), ["user"]);
  // An assistant message that is streaming but empty stays, so "Thinking…" can show.
  assert.deepEqual(bubbleMessages([message("user", "q"), message("assistant", "", "streaming")]).map((m) => m.role), ["user", "assistant"]);
});

test("long, code-heavy, tabular or step-heavy replies point to the panel", () => {
  assert.equal(replyNeedsPanel(message("assistant", "Short.")), false);
  assert.equal(replyNeedsPanel(message("assistant", "x".repeat(LONG_REPLY_CHARS))), false);
  assert.equal(replyNeedsPanel(message("assistant", "x".repeat(LONG_REPLY_CHARS + 1))), true);
  assert.equal(replyNeedsPanel(message("assistant", "Try:\n```js\nrun()\n```")), true);
  assert.equal(replyNeedsPanel(message("assistant", "| a | b |\n| --- | --- |\n| 1 | 2 |")), true);
  assert.equal(replyNeedsPanel(message("assistant", "ok", "complete", { steps: Array.from({ length: 5 }, (_, i) => ({ id: `${i}` })) })), true);
  assert.equal(replyNeedsPanel(message("user", "```code```")), false);
  assert.equal(replyNeedsPanel(undefined), false);
});

test("bubble text turns code into [code] and stays plain text", () => {
  assert.equal(bubbleText("Run:\n```sh\nrm -rf x\n```\nDone."), "Run:\n[code]\nDone.");
  assert.equal(bubbleText("Start ```js\nconst a ="), "Start [code]", "an unfinished fence while streaming");
  assert.equal(bubbleText("a\n\n\n\n\nb"), "a\n\nb");
  assert.equal(bubbleText("<img src=x onerror=alert(1)> **bold**"), "<img src=x onerror=alert(1)> **bold**", "never interpreted as markup");
  assert.equal(bubbleText(undefined), "");
});

test("an empty bubble is one line: no thread, send gated on text", () => {
  const model = quickBubbleModel(snapshot(), "");
  assert.equal(model.empty, true);
  assert.equal(model.composer.canSend, false);
  assert.equal(model.canStop, false);
  assert.equal(model.status.text, "Listening");
  assert.equal(model.context.label, "General");
  assert.equal(quickBubbleModel(snapshot(), "hello").composer.canSend, true);
  assert.equal(quickBubbleModel(snapshot(), "   ").composer.canSend, false);
});

test("while a turn runs, sending queues and Stop is real; the box stays usable", () => {
  const model = quickBubbleModel(snapshot({ phase: "working", messages: [message("user", "go"), message("assistant", "", "streaming")] }), "next");
  assert.equal(model.working, true);
  assert.equal(model.canStop, true);
  assert.equal(model.composer.sendLabel, "Queue");
  assert.equal(model.composer.canSend, true);
  assert.equal(model.inputDisabled, false);
  assert.equal(model.status.text, "Thinking…");
  assert.equal(model.placeholder, "Add another message…");
  assert.equal(quickBubbleModel(snapshot({ phase: "stalled" }), "").canStop, true);
});

test("the box is disabled, with the reason, for an ended or saved conversation and while setting up", () => {
  const ended = quickBubbleModel(snapshot({ sessions: [{ deskpetSessionId: "d1", active: false }] }), "hi");
  assert.equal(ended.inputDisabled, true);
  assert.equal(ended.composer.canSend, false);
  assert.match(ended.placeholder, /ended/);
  const viewing = quickBubbleModel(snapshot({ viewing: { id: "v" } }), "hi");
  assert.equal(viewing.inputDisabled, true);
  assert.equal(viewing.composer.canSend, false);
  const setup = quickBubbleModel(snapshot({ sessions: [], setup: "starting" }), "hi");
  assert.equal(setup.composer.canSend, false, "no second send while a session is being created");
  assert.equal(setup.inputDisabled, false, "but the person can keep typing");
  assert.equal(setup.status.text, "Starting conversation…");
});

test("the model reports the real queue and the panel suggestion", () => {
  const model = quickBubbleModel(snapshot({ queued: 2, messages: [message("user", "q"), message("assistant", "```js\nx\n```")] }), "");
  assert.equal(model.queued, 2);
  assert.equal(model.suggestPanel, true);
});

test("Esc dismisses, but not mid-IME composition and not when something already handled it", () => {
  assert.equal(shouldDismissOnKey({ key: "Escape" }), true);
  assert.equal(shouldDismissOnKey({ key: "Enter" }), false);
  assert.equal(shouldDismissOnKey({ key: "a" }), false);
  assert.equal(shouldDismissOnKey({ key: "Escape", isComposing: true }), false);
  assert.equal(shouldDismissOnKey({ key: "Escape", keyCode: 229 }), false);
  assert.equal(shouldDismissOnKey({ key: "Escape", defaultPrevented: true }), false);
  assert.equal(shouldDismissOnKey(null), false);
});

test("an outside press dismisses; a press in the bubble or on the cat does not", () => {
  assert.equal(shouldDismissOnPointer({ insideBubble: false, overCat: false }), true);
  assert.equal(shouldDismissOnPointer({ insideBubble: true, overCat: false }), false);
  assert.equal(shouldDismissOnPointer({ insideBubble: false, overCat: true }), false, "a drag starts here");
});

test("losing focus dismisses, except for a moment after opening", () => {
  assert.equal(shouldDismissOnBlur({ open: true, openedAt: 1000, now: 1050 }), false);
  assert.equal(shouldDismissOnBlur({ open: true, openedAt: 1000, now: 1150 }), true);
  assert.equal(shouldDismissOnBlur({ open: false, openedAt: 0, now: 99999 }), false);
});

test("a click on Dinosaurio opens and focuses; another click goes to the panel; nothing else focuses", () => {
  assert.deepEqual(catClickAction(false), { action: "open", focusComposer: true });
  assert.deepEqual(catClickAction(true), { action: "panel", focusComposer: false });
  assert.equal(shouldFocusComposer({ open: true, requested: true }), true);
  assert.equal(shouldFocusComposer({ open: true, requested: false }), false, "opened by anything but a click");
  assert.equal(shouldFocusComposer({ open: false, requested: true }), false);
});

test("a send the bubble loses is restored without dropping what was typed since", () => {
  assert.deepEqual(sendOutcome({ ok: false, error: "Cursor CLI not found", unsent: true }).restore, true);
  assert.equal(restoreDraft("typed since", "outgoing"), "outgoing\ntyped since");
  assert.equal(restoreDraft("", "outgoing"), "outgoing");
  // A failure after Cursor accepted the message must not put it back, or it would be sent twice.
  assert.equal(sendOutcome({ ok: false, error: "The reply did not finish", unsent: false }).restore, false);
  assert.equal(sendOutcome({ ok: true }).restore, false);
  assert.equal(sendOutcome(undefined, { threw: true }).restore, true);
});
