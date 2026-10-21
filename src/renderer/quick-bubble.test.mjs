import assert from "node:assert/strict";
import test from "node:test";
import {
  BLUR_GRACE_MS,
  LONG_REPLY_CHARS,
  MAX_VISIBLE_MESSAGES,
  blurDecision,
  bubbleAlerts,
  bubbleMessages,
  bubbleText,
  cancelOutcome,
  catClickAction,
  createBlurGuard,
  quickBubbleModel,
  replyNeedsPanel,
  shouldDismissOnKey,
  shouldDismissOnPointer,
  shouldFocusComposer,
  shouldPassThrough,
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

test("a blur after the grace period dismisses at once; an early one is re-checked, not dropped", () => {
  assert.deepEqual(blurDecision({ open: true, openedAt: 1000, now: 1000 + BLUR_GRACE_MS }), { dismiss: true, retryIn: 0 });
  assert.deepEqual(blurDecision({ open: true, openedAt: 1000, now: 1050 }), { dismiss: false, retryIn: BLUR_GRACE_MS - 50 });
  assert.deepEqual(blurDecision({ open: false, openedAt: 0, now: 99999 }), { dismiss: false, retryIn: 0 });
});

function guardHarness({ openedAt = 1000, focused = false } = {}) {
  const clock = { now: openedAt, focused, dismissed: 0, timers: new Map(), nextId: 1 };
  const guard = createBlurGuard({
    openedAt,
    now: () => clock.now,
    hasFocus: () => clock.focused,
    dismiss: () => { clock.dismissed += 1; },
    setTimer: (callback, ms) => {
      const id = clock.nextId++;
      clock.timers.set(id, { callback, at: clock.now + ms });
      return id;
    },
    clearTimer: (id) => clock.timers.delete(id),
  });
  clock.advance = (ms) => {
    clock.now += ms;
    for (const [id, timer] of [...clock.timers]) {
      if (timer.at <= clock.now) {
        clock.timers.delete(id);
        timer.callback();
      }
    }
  };
  return { clock, guard };
}

test("blur at 50 ms followed by sustained unfocus dismisses when the grace ends", () => {
  const { clock, guard } = guardHarness();
  clock.advance(50);
  guard.onBlur();
  assert.equal(clock.dismissed, 0, "not during the handoff");
  assert.equal(guard.pending, true);
  clock.advance(BLUR_GRACE_MS - 51);
  assert.equal(clock.dismissed, 0);
  clock.advance(1);
  assert.equal(clock.dismissed, 1, "a rapid app switch no longer leaves the bubble open");
  assert.equal(guard.pending, false);
});

test("the focus handoff does not dismiss: regaining focus cancels the check, and focus at the check wins", () => {
  const first = guardHarness();
  first.clock.advance(20);
  first.guard.onBlur();
  first.clock.focused = true;
  first.guard.onFocus();
  assert.equal(first.guard.pending, false);
  first.clock.advance(500);
  assert.equal(first.clock.dismissed, 0);

  const flap = guardHarness();
  flap.clock.advance(20);
  flap.guard.onBlur();
  flap.clock.focused = true; // focus came back without a focus event
  flap.clock.advance(BLUR_GRACE_MS);
  assert.equal(flap.clock.dismissed, 0, "re-checked, found focused");
});

test("a blur after the grace dismisses immediately, and repeated blurs never stack timers", () => {
  const late = guardHarness();
  late.clock.advance(BLUR_GRACE_MS + 10);
  late.guard.onBlur();
  assert.equal(late.clock.dismissed, 1);
  assert.equal(late.clock.timers.size, 0);

  const early = guardHarness();
  early.clock.advance(10);
  early.guard.onBlur();
  early.guard.onBlur();
  early.guard.onBlur();
  assert.equal(early.clock.timers.size, 1);
  early.clock.advance(BLUR_GRACE_MS);
  assert.equal(early.clock.dismissed, 1, "one dismissal, not three");
});

test("closing or reopening the bubble cancels a pending check so it cannot fire late", () => {
  const { clock, guard } = guardHarness();
  clock.advance(30);
  guard.onBlur();
  guard.dispose();
  assert.equal(clock.timers.size, 0);
  clock.advance(1000);
  assert.equal(clock.dismissed, 0);
  // A reopened bubble gets a fresh guard with its own grace period.
  const reopened = guardHarness({ openedAt: 5000 });
  reopened.clock.advance(10);
  reopened.guard.onBlur();
  assert.equal(reopened.clock.dismissed, 0);
});

test("a failure the notice already explains shows once; other errors still show", () => {
  const status = snapshot({
    sessions: [],
    auth: { checked: true, authenticated: false, method: null, reasonCode: "cli-missing", reason: "Cursor CLI (agent) was not found on PATH." },
    cli: { available: false, detail: "" },
    error: "Cursor CLI (agent) was not found on PATH.",
    errorKind: "status",
  });
  const same = bubbleAlerts(status, "Cursor CLI (agent) was not found on PATH.");
  assert.equal(same.notice.kind, "cli-missing");
  assert.equal(same.error, null, "one actionable notice, no duplicated alert");
  assert.equal(bubbleAlerts(status, "Cursor CLI (agent)   was not found\non PATH.").error, null, "tidied whitespace still matches");
  assert.equal(bubbleAlerts(status, null).error, null);
  // A different send error is not hidden by the notice.
  assert.equal(bubbleAlerts(status, "The Quick Bubble is closed. Click Dinosaurio to open it.").error, "The Quick Bubble is closed. Click Dinosaurio to open it.");
  // Without a notice, run errors and send errors show as before.
  const run = snapshot({ error: "Cursor stopped before the reply finished.", errorKind: "run" });
  assert.deepEqual(bubbleAlerts(run, null), { notice: null, error: "Cursor stopped before the reply finished." });
  assert.equal(bubbleAlerts(snapshot(), "Could not send the message.").error, "Could not send the message.");
});

test("a click on Dinosaurio opens and focuses; another click goes to the panel; nothing else focuses", () => {
  assert.deepEqual(catClickAction(false), { action: "open", focusComposer: true });
  assert.deepEqual(catClickAction(true), { action: "panel", focusComposer: false });
  // Open bubble, then panel, then closed: the third click closes the panel.
  assert.deepEqual(catClickAction(false, true), { action: "close-panel", focusComposer: false });
  assert.deepEqual(catClickAction(true, true), { action: "close-panel", focusComposer: false }, "the panel wins if both ever showed");
  assert.deepEqual(catClickAction(false, false), { action: "open", focusComposer: true }, "a fourth click starts over");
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

test("a failed Stop keeps its error and can be retried; a good one waits for the snapshot", () => {
  assert.deepEqual(cancelOutcome({ ok: true }), { ok: true, error: null });
  assert.deepEqual(cancelOutcome({ ok: false, error: "Nothing is running." }), { ok: false, error: "Nothing is running." });
  assert.deepEqual(cancelOutcome({ ok: false }), { ok: false, error: "Could not stop the reply." });
  assert.deepEqual(cancelOutcome({ ok: false, error: "" }), { ok: false, error: "Could not stop the reply." });
  assert.deepEqual(cancelOutcome(undefined, { threw: true }), { ok: false, error: "Could not stop the reply." });
  assert.deepEqual(cancelOutcome(null), { ok: false, error: "Could not stop the reply." });
});

test("the window is click-through everywhere except the bubble, the cat's pixels, and during a drag", () => {
  assert.equal(shouldPassThrough({ insideBubble: true, overCat: false, dragging: false }), false);
  assert.equal(shouldPassThrough({ insideBubble: false, overCat: true, dragging: false }), false);
  // The transparent margin and shadow around the bubble, and a transparent pixel of the cat's frame.
  assert.equal(shouldPassThrough({ insideBubble: false, overCat: false, dragging: false }), true);
  // A drag keeps the window solid even if the pointer outruns the cat.
  assert.equal(shouldPassThrough({ insideBubble: false, overCat: false, dragging: true }), false);
});
