import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { DeskPetController, READ_NOT_SAVED, SAVE_FAILED } from "./controller.mjs";
import { MAX_UNREAD, normalizeConversation, unreadIdsIn } from "./conversation-record.mjs";
import { summarize } from "./conversation-summary.mjs";
import { ConversationStore, INDEX_FILE } from "./conversation-store.mjs";
import { chunk, countMethod, createFakeAgent, handshakeNumber, lastMessage, prompts, waitFor } from "./fake-cursor-agent.mjs";
import { IpcAction, dispatchIpc, knownIpcActions } from "./ipc.mjs";
import { validateSeen } from "./validate.mjs";
import { endThenNew } from "./concurrent-fixture.mjs";
import { HeldOutcome, failWrites, holdWrite, shownOnlyAs } from "./write-failure-fixture.mjs";
import { MAX_REPORTS, createSeenReporter } from "../renderer/read-tracking.mjs";

/*
 * Unread assistant replies. Every wait here is on observable state (waitFor), never a
 * sleep, so read/unread correctness never depends on how fast the machine is.
 */

function userData() {
  return mkdtempSync(join(tmpdir(), "deskpet-unread-"));
}

function setup(root, { agent = createFakeAgent(), ...overrides } = {}) {
  const store = new ConversationStore({ directory: join(root, "conversations"), delayMs: 20 });
  const controller = new DeskPetController({
    timeoutMs: 1500,
    resolveLaunch: () => ({ command: "agent", args: ["acp"], note: "direct-binary" }),
    spawnImpl: () => agent.spawn(),
    generalChatDirectory: join(root, "general-chat"),
    conversationStore: store,
    previewMs: 0,
    ...overrides,
  });
  return { agent, store, controller };
}

/** First message of a conversation; resolves once the prompt reached the fake Cursor. */
async function firstMessage(controller, agent, text, sessionId, handshakes = 1) {
  const running = controller.sendPrompt(text);
  await handshakeNumber(agent, handshakes);
  await waitFor(() => countMethod(agent, "session/new") >= handshakes, "session/new");
  agent.reply(lastMessage(agent, "session/new").id, { sessionId });
  await waitFor(() => prompts(agent).at(-1) === text, "prompt");
  // Wrapped: an async function returning the turn's promise would wait for the whole turn.
  return { running };
}

function endTurn(agent, stopReason = "end_turn") {
  agent.reply(lastMessage(agent, "session/prompt").id, { stopReason });
}

/** One full turn on an open session: send, stream, finish. Resolves with the reply's id. */
async function turn(controller, agent, sessionId, text, reply) {
  const count = countMethod(agent, "session/prompt");
  const running = controller.sendPrompt(text);
  await waitFor(() => countMethod(agent, "session/prompt") > count, "prompt");
  chunk(agent, sessionId, reply);
  endTurn(agent);
  await running;
  return lastReply(controller).id;
}

const lastReply = (controller) => controller.snapshot().messages.filter((m) => m.role === "assistant").at(-1);
const file = (root, id) => JSON.parse(readFileSync(join(root, "conversations", `${id}.json`), "utf8"));
const index = (root) => JSON.parse(readFileSync(join(root, "conversations", INDEX_FILE), "utf8"));
const focused = { isFocused: () => true };
const unfocused = { isFocused: () => false };
const seen = (conversationId, messageIds) => ({ conversationId, messageIds });

/** A conversation with one finished, unread reply, panel closed. */
async function withUnreadReply(root, options = {}) {
  const ctx = setup(root, options);
  await ctx.controller.loadHistory();
  const { running } = await firstMessage(ctx.controller, ctx.agent, "What is 2+2?", "sess-1");
  chunk(ctx.agent, "sess-1", "It is 4.");
  endTurn(ctx.agent);
  await running;
  const snapshot = ctx.controller.snapshot();
  return { ...ctx, id: snapshot.conversation.id, replyId: lastReply(ctx.controller).id };
}

test("only a finished reply becomes unread; streaming text never does", async () => {
  const root = userData();
  const { agent, controller } = setup(root);
  try {
    await controller.loadHistory();
    const { running } = await firstMessage(controller, agent, "Explain", "sess-1");
    chunk(agent, "sess-1", "Partial answer");
    await waitFor(() => lastReply(controller)?.content === "Partial answer", "stream");
    const streaming = controller.snapshot();
    assert.equal(lastReply(controller).status, "streaming");
    assert.deepEqual(streaming.unread, { total: 0, conversations: [] }, "partial streaming is not unread");
    assert.deepEqual(streaming.conversation.unreadMessageIds, []);

    // A report naming the streaming reply is ignored: it is not unread, so nothing to clear or keep.
    controller.setPanelOpen(true);
    await dispatchIpc(controller, "mark-seen", seen(streaming.conversation.id, [lastReply(controller).id]), focused);
    controller.setPanelOpen(false);

    chunk(agent, "sess-1", " and the rest.");
    endTurn(agent);
    await running;
    const done = controller.snapshot();
    const reply = lastReply(controller);
    assert.equal(reply.status, "complete");
    assert.deepEqual(done.conversation.unreadMessageIds, [reply.id]);
    assert.equal(done.unread.total, 1);
    assert.deepEqual(done.unread.conversations, [{ id: done.conversation.id, title: "Explain", count: 1, current: true }]);
    assert.equal(done.history.items.find((item) => item.id === done.conversation.id).unread, 1);
  } finally {
    await controller.shutdown();
  }
});

test("cancelled, failed and interrupted replies are not unread responses", async () => {
  const root = userData();
  const { agent, controller } = setup(root);
  try {
    await controller.loadHistory();
    const { running: first } = await firstMessage(controller, agent, "Long task", "sess-1");
    chunk(agent, "sess-1", "Working on it");
    controller.cancel();
    endTurn(agent, "cancelled");
    await first;
    assert.equal(lastReply(controller).status, "cancelled");
    assert.equal(controller.snapshot().unread.total, 0);

    const count = countMethod(agent, "session/prompt");
    // Failures are expected here; handle them up front so a rejection is never left unobserved.
    const second = controller.sendPrompt("Try again").catch(() => {});
    await waitFor(() => countMethod(agent, "session/prompt") > count);
    chunk(agent, "sess-1", "Sorry");
    endTurn(agent, "refusal");
    await second;
    await waitFor(() => lastReply(controller).status === "error", "failed reply");
    assert.equal(controller.snapshot().unread.total, 0);

    const third = controller.sendPrompt("Once more").catch(() => {});
    await waitFor(() => countMethod(agent, "session/prompt") > count + 1);
    chunk(agent, "sess-1", "Half");
    await waitFor(() => lastReply(controller).content === "Half");
    await controller.shutdown();
    await third;
    assert.equal(controller.snapshot().unread.total, 0, "quitting mid-reply leaves it interrupted, not unread");
  } finally {
    await controller.shutdown();
  }
});

test("an empty completion is not unread, and a repeated completion adds nothing", async () => {
  const root = userData();
  const { agent, controller } = setup(root);
  try {
    await controller.loadHistory();
    const { running } = await firstMessage(controller, agent, "Say nothing", "sess-1");
    endTurn(agent);
    await running;
    assert.equal(controller.snapshot().unread.total, 0, "no text and no steps: nothing to read");

    const replyId = await turn(controller, agent, "sess-1", "Now say hi", "Hi.");
    assert.deepEqual(controller.snapshot().conversation.unreadMessageIds, [replyId]);
    // The same session event again (nothing streaming) and many republished snapshots change nothing.
    controller.runtime.onEvent({ type: "run_completed", stopReason: "end_turn" });
    for (let i = 0; i < 5; i += 1) controller.publish();
    assert.deepEqual(controller.snapshot().conversation.unreadMessageIds, [replyId]);
    assert.equal(controller.snapshot().unread.total, 1);
  } finally {
    await controller.shutdown();
  }
});

test("several finished replies in one conversation are each unread, in order (queued turns)", async () => {
  const root = userData();
  const { agent, controller } = setup(root);
  try {
    await controller.loadHistory();
    const { running: first } = await firstMessage(controller, agent, "one", "sess-1");
    const second = controller.sendPrompt("two");
    await waitFor(() => controller.snapshot().queued === 1, "queued");
    chunk(agent, "sess-1", "Reply one.");
    endTurn(agent);
    await waitFor(() => countMethod(agent, "session/prompt") === 2, "queued prompt sent");
    chunk(agent, "sess-1", "Reply two.");
    endTurn(agent);
    await Promise.all([first, second]);
    const replies = controller.snapshot().messages.filter((m) => m.role === "assistant");
    assert.deepEqual(controller.snapshot().conversation.unreadMessageIds, replies.map((m) => m.id));
    assert.equal(controller.snapshot().unread.total, 2);
    assert.equal(controller.snapshot().unread.conversations.length, 1, "one conversation, two replies");
  } finally {
    await controller.shutdown();
  }
});

test("an expired or disabled desktop preview never clears unread state", async () => {
  const root = userData();
  const { controller, id, replyId } = await withUnreadReply(root, { previewMs: 5 });
  try {
    await waitFor(() => controller.snapshot().speechPreview === null, "preview expired");
    assert.deepEqual(controller.snapshot().conversation.unreadMessageIds, [replyId], "the marker outlives the preview");
    await controller.updateSettings({ desktopPreviews: false });
    assert.equal(controller.snapshot().unread.total, 1, "turning previews off hides no unread reply");
    assert.equal(controller.snapshot().unread.conversations[0].id, id);
  } finally {
    await controller.shutdown();
  }
});

test("with previews turned off, a finished reply still becomes unread", async () => {
  const root = userData();
  const { agent, controller } = setup(root, { desktopPreviews: false });
  try {
    await controller.loadHistory();
    const { running } = await firstMessage(controller, agent, "Hi", "sess-1");
    chunk(agent, "sess-1", "Hello.");
    endTurn(agent);
    await running;
    const snapshot = controller.snapshot();
    assert.equal(snapshot.speechPreview, null);
    assert.equal(snapshot.unread.total, 1);
  } finally {
    await controller.shutdown();
  }
});

test("a background, unfocused or closed window never marks a reply read", async () => {
  const root = userData();
  const { controller, id, replyId } = await withUnreadReply(root);
  try {
    // Panel closed (window may exist, hidden): ignored even if main thought it focused.
    await dispatchIpc(controller, "mark-seen", seen(id, [replyId]), focused);
    assert.equal(controller.snapshot().unread.total, 1, "closed panel");
    // Panel open in the background: main reports it unfocused.
    controller.setPanelOpen(true);
    await dispatchIpc(controller, "mark-seen", seen(id, [replyId]), unfocused);
    assert.equal(controller.snapshot().unread.total, 1, "panel open but another app has focus");
    // No focus check wired at all fails closed.
    await dispatchIpc(controller, "mark-seen", seen(id, [replyId]));
    await dispatchIpc(controller, "mark-seen", seen(id, [replyId]), { isFocused: () => "yes" });
    assert.equal(controller.snapshot().unread.total, 1, "missing or odd focus check");
    // The Quick Bubble cannot report while it is closed, even focused.
    controller.setPanelOpen(false);
    await dispatchIpc(controller, "quick-mark-seen", seen(id, [replyId]), focused);
    assert.equal(controller.snapshot().unread.total, 1, "closed bubble");
    // The pet window's preview bubble is not a reading surface: a preview showing marks nothing.
    assert.deepEqual(controller.snapshot().conversation.unreadMessageIds, [replyId]);
  } finally {
    await controller.shutdown();
  }
});

test("a focused panel showing the conversation marks the reply read and saves it", async () => {
  const root = userData();
  const { controller, store, id, replyId } = await withUnreadReply(root);
  try {
    await store.flush();
    assert.deepEqual(file(root, id).unreadMessageIds, [replyId], "unread is saved locally");
    assert.equal(index(root).conversations.find((item) => item.id === id).unreadCount, 1, "the index caches the count");
    const before = controller.snapshot().history.items[0].updatedAt;

    controller.setPanelOpen(true);
    const after = await dispatchIpc(controller, "mark-seen", seen(id, [replyId]), focused);
    assert.equal(after.unread.total, 0);
    assert.deepEqual(after.conversation.unreadMessageIds, []);
    assert.equal(after.history.items[0].unread, 0);
    assert.equal(after.history.items[0].updatedAt, before, "reading does not reorder History");
    await store.flush();
    assert.equal("unreadMessageIds" in file(root, id), false, "read is saved too");
    assert.equal("unreadCount" in index(root).conversations.find((item) => item.id === id), false);

    // Repeating the report (a repeated snapshot or effect) is a no-op.
    const again = await dispatchIpc(controller, "mark-seen", seen(id, [replyId]), focused);
    assert.equal(again.unread.total, 0);
  } finally {
    await controller.shutdown();
  }
});

test("the Quick Bubble marks a reply read only while it is open on a focused pet window", async () => {
  const root = userData();
  const { controller, id, replyId } = await withUnreadReply(root);
  try {
    controller.setQuickBubbleOpen(true);
    await dispatchIpc(controller, "quick-mark-seen", seen(id, [replyId]), unfocused);
    assert.equal(controller.snapshot().unread.total, 1, "bubble open but the pet window lost focus");
    const read = await dispatchIpc(controller, "quick-mark-seen", seen(id, [replyId]), focused);
    assert.equal(read.unread.total, 0);
  } finally {
    await controller.shutdown();
  }
});

test("a reply that finishes after it was read stays read; only the new one is unread", async () => {
  const root = userData();
  const { agent, controller, store, id, replyId } = await withUnreadReply(root);
  try {
    controller.setPanelOpen(true);
    await dispatchIpc(controller, "mark-seen", seen(id, [replyId]), focused);
    controller.setPanelOpen(false);
    const next = await turn(controller, agent, "sess-1", "And 3+3?", "It is 6.");
    assert.deepEqual(controller.snapshot().conversation.unreadMessageIds, [next], "the first reply did not come back");
    await store.flush();
    assert.deepEqual(file(root, id).unreadMessageIds, [next]);
  } finally {
    await controller.shutdown();
  }
});

test("a report for another conversation, or after switching, changes nothing", async () => {
  const root = userData();
  const { agent, controller, store, id: firstId, replyId: firstReply } = await withUnreadReply(root);
  try {
    // A second conversation with its own unread reply (General chat has one writer: end the first).
    await endThenNew(controller);
    const { running } = await firstMessage(controller, agent, "Second topic", "sess-2", 2);
    chunk(agent, "sess-2", "Second answer.");
    endTurn(agent);
    await running;
    // Ended-conversation writes are batched; flush so History select reads the unread copy (Windows CI).
    await store.flush();
    const secondId = controller.snapshot().conversation.id;
    const secondReply = lastReply(controller).id;
    const both = controller.snapshot().unread;
    assert.equal(both.total, 2);
    assert.deepEqual(both.conversations.map((row) => [row.id, row.current]), [[secondId, true], [firstId, false]], "newest first");

    // The panel shows the second conversation. A late report for the first is ignored.
    controller.setPanelOpen(true);
    await dispatchIpc(controller, "mark-seen", seen(firstId, [firstReply]), focused);
    assert.equal(controller.snapshot().unread.total, 2);
    // A report naming a reply of the other conversation under this conversation's id clears nothing.
    await dispatchIpc(controller, "mark-seen", seen(secondId, [firstReply]), focused);
    assert.equal(controller.snapshot().unread.total, 2);

    // Selecting the first conversation in History does not read it…
    await controller.selectConversation(firstId);
    assert.equal(controller.snapshot().unread.total, 2, "opening a conversation is not reading it");
    assert.deepEqual(controller.snapshot().viewing.unreadMessageIds, [firstReply]);
    // …and while it is shown, the active conversation's reply cannot be read from the panel.
    await dispatchIpc(controller, "mark-seen", seen(secondId, [secondReply]), focused);
    assert.equal(controller.snapshot().unread.total, 2);
    // Seeing the saved reply reads exactly that one.
    const read = await dispatchIpc(controller, "mark-seen", seen(firstId, [firstReply]), focused);
    assert.deepEqual(read.unread.conversations.map((row) => row.id), [secondId]);
    assert.deepEqual(read.viewing.unreadMessageIds, []);
    assert.equal("unreadMessageIds" in file(root, firstId), false);
  } finally {
    await controller.shutdown();
  }
});

test("unread replies survive restart, without restoring any Cursor session", async () => {
  const root = userData();
  const first = await withUnreadReply(root);
  await first.controller.shutdown();

  const agent = createFakeAgent();
  const second = setup(root, { agent });
  try {
    const loaded = await second.controller.loadHistory();
    assert.equal(agent.spawnCount, 0, "unread state never starts Cursor");
    assert.equal(loaded.sessions.length, 0);
    assert.equal(loaded.conversation.live, false);
    assert.deepEqual(loaded.unread, { total: 1, conversations: [{ id: first.id, title: "What is 2+2?", count: 1, current: false }] });
    assert.equal(loaded.history.items[0].unread, 1);
    assert.equal(loaded.viewing.id, first.id, "the last selection is restored for reading");
    assert.deepEqual(loaded.viewing.unreadMessageIds, [first.replyId], "restoring the selection is not reading it");

    // Opened in a focused panel, it is read; that also survives the next restart.
    second.controller.setPanelOpen(true);
    await dispatchIpc(second.controller, "mark-seen", seen(first.id, [first.replyId]), focused);
    assert.equal(second.controller.snapshot().unread.total, 0);
  } finally {
    await second.controller.shutdown();
  }
  const third = setup(root);
  try {
    assert.equal((await third.controller.loadHistory()).unread.total, 0);
  } finally {
    await third.controller.shutdown();
  }
});

test("Mark as read and Mark all as read are explicit, persisted fallbacks", async () => {
  const root = userData();
  const { agent, controller, id: firstId } = await withUnreadReply(root);
  try {
    await endThenNew(controller); // General chat has one writer
    const { running } = await firstMessage(controller, agent, "Another", "sess-2", 2);
    chunk(agent, "sess-2", "Answer.");
    endTurn(agent);
    await running;
    const currentId = controller.snapshot().conversation.id;
    assert.equal(controller.snapshot().unread.total, 2);

    // Panel closed and unfocused: explicit acknowledgement does not need either.
    const one = await dispatchIpc(controller, "mark-conversation-read", { id: firstId });
    assert.deepEqual(one.unread.conversations.map((row) => row.id), [currentId]);
    assert.equal("unreadMessageIds" in file(root, firstId), false);
    await assert.rejects(() => dispatchIpc(controller, "mark-conversation-read", { id: "not-an-id" }), /invalid/);
    await assert.rejects(() => dispatchIpc(controller, "mark-all-read", { everything: true }), /does not accept input/);

    // Mark all clears the active conversation too, and saves it.
    const all = await dispatchIpc(controller, "mark-all-read", undefined);
    assert.equal(all.unread.total, 0);
    await controller.store.flush();
    assert.equal("unreadMessageIds" in file(root, currentId), false);
  } finally {
    await controller.shutdown();
  }
});

test("Open unread reply opens the panel on the newest unread conversation and reads nothing", async () => {
  const root = userData();
  const first = await withUnreadReply(root);
  await first.controller.shutdown();
  const { controller } = setup(root);
  try {
    await controller.loadHistory();
    await controller.selectConversation(null);
    assert.equal(controller.snapshot().viewing, null);
    const opened = await dispatchIpc(controller, "open-unread", undefined);
    assert.equal(opened.panelOpen, true);
    assert.equal(opened.viewing?.id, first.id, "the panel shows the conversation with the unread reply");
    assert.equal(opened.unread.total, 1, "opening is not reading");
    await assert.rejects(() => dispatchIpc(controller, "open-unread", { id: first.id }), /does not accept input/);
  } finally {
    await controller.shutdown();
  }
});

test("removing a conversation removes its unread replies from the marker", async () => {
  const root = userData();
  const { controller, id } = await withUnreadReply(root);
  try {
    assert.equal((await endThenNew(controller)).unread.total, 1); // a live conversation cannot be removed
    await controller.deleteConversation(id);
    assert.equal(controller.snapshot().unread.total, 0);
  } finally {
    await controller.shutdown();
  }
});

test("seen reports carry only a conversation id and reply UUIDs", () => {
  const id = randomUUID();
  const reply = randomUUID();
  assert.deepEqual(validateSeen({ conversationId: id, messageIds: [reply, reply] }), { conversationId: id, messageIds: [reply] });
  assert.throws(() => validateSeen(undefined), /object/);
  assert.throws(() => validateSeen({ conversationId: id }), /only accepts/);
  assert.throws(() => validateSeen({ conversationId: id, messageIds: [reply], focused: true }), /only accepts/, "the renderer cannot claim focus");
  assert.throws(() => validateSeen({ conversationId: "../x", messageIds: [reply] }), /Conversation id/);
  assert.throws(() => validateSeen({ conversationId: id, messageIds: [] }), /1 to 50/);
  assert.throws(() => validateSeen({ conversationId: id, messageIds: Array.from({ length: 51 }, () => randomUUID()) }), /1 to 50/);
  assert.throws(() => validateSeen({ conversationId: id, messageIds: ["message-1"] }), /reply id/);
  for (const action of ["mark-seen", "quick-mark-seen", "mark-conversation-read", "mark-all-read", "open-unread"]) {
    assert.equal(knownIpcActions().includes(action), true, action);
  }
});

// ---- Stored format ----

const GENERAL_CWD = resolve("/data/deskpet/general-chat");

function storedRecord(overrides = {}) {
  return {
    version: 1,
    id: randomUUID(),
    title: "Stored",
    titleSource: "auto",
    provider: "cursor",
    providerSessionId: "sess-1",
    context: { kind: "general", cwd: GENERAL_CWD, label: "General chat" },
    createdAt: 1_000,
    updatedAt: 2_000,
    status: "ended",
    messages: [
      { id: "u1", role: "user", createdAt: 1_000, content: "Q", status: "complete" },
      { id: "a1", role: "assistant", createdAt: 1_001, content: "A", status: "complete" },
      { id: "a2", role: "assistant", createdAt: 1_002, content: "partial", status: "interrupted" },
      { id: "a3", role: "assistant", createdAt: 1_003, content: "B", status: "complete" },
    ],
    ...overrides,
  };
}

test("a file without unread state (older DeskPet) has nothing unread and is written unchanged", () => {
  const record = normalizeConversation(storedRecord());
  assert.equal("unreadMessageIds" in record, false);
  assert.equal("unreadCount" in summarize(record), false);
});

test("stored unread ids keep only finished replies the transcript really has", () => {
  const record = normalizeConversation(storedRecord({ unreadMessageIds: ["a3", "u1", "a2", "missing", "a1", "a1", 7, null] }));
  assert.deepEqual(record.unreadMessageIds, ["a1", "a3"], "transcript order, no user rows, no interrupted reply, no unknown ids");
  assert.equal(summarize(record).unreadCount, 2);
  const many = Array.from({ length: MAX_UNREAD + 5 }, (_, i) => ({ id: `r${i}`, role: "assistant", createdAt: i, content: "x", status: "complete" }));
  const capped = unreadIdsIn(many.map((m) => m.id), many);
  assert.equal(capped.length, MAX_UNREAD);
  assert.equal(capped.at(-1), `r${MAX_UNREAD + 4}`, "the newest are kept");
});

test("markRead on a saved conversation uses the newest waiting copy and never revives read replies", async () => {
  const directory = join(userData(), "conversations");
  const store = new ConversationStore({ directory, delayMs: 60_000 });
  await store.load();
  const record = storedRecord({ unreadMessageIds: ["a1", "a3"] });
  await store.save(record, { immediate: true });
  assert.equal(store.summary(record.id).unreadCount, 2);

  // A later save is waiting (batched) when the reply is read: the read applies on top of it.
  void store.save({ ...record, updatedAt: 3_000, messages: [...record.messages, { id: "u2", role: "user", createdAt: 1_004, content: "More", status: "complete" }] });
  const summary = await store.markRead(record.id, ["a1"]);
  assert.equal(summary.unreadCount, 1);
  const onDisk = JSON.parse(readFileSync(join(directory, `${record.id}.json`), "utf8"));
  assert.deepEqual(onDisk.unreadMessageIds, ["a3"]);
  assert.equal(onDisk.messages.length, 5, "the waiting transcript was not lost");

  // Reading again is a no-op; marking everything clears the field.
  assert.equal((await store.markRead(record.id, ["a1"])).unreadCount, 1);
  assert.equal("unreadCount" in (await store.markRead(record.id, null)), false);
  await store.flush();
  const cleared = JSON.parse(readFileSync(join(directory, `${record.id}.json`), "utf8"));
  assert.equal("unreadMessageIds" in cleared, false);

  // A fresh store (restart) agrees with the file.
  const reopened = new ConversationStore({ directory });
  await reopened.load();
  assert.equal("unreadCount" in reopened.summary(record.id), false);
  await store.close();
  await reopened.close();
});

test("a damaged index is rebuilt with each conversation's unread count from its file", async () => {
  const directory = join(userData(), "conversations");
  mkdirSync(directory, { recursive: true });
  const record = storedRecord({ unreadMessageIds: ["a3"] });
  writeFileSync(join(directory, `${record.id}.json`), JSON.stringify(record));
  writeFileSync(join(directory, INDEX_FILE), "{ not json");
  const store = new ConversationStore({ directory });
  const loaded = await store.load();
  assert.equal(loaded.status, "recovered");
  assert.equal(store.summary(record.id).unreadCount, 1);
  await store.close();
});

test("a failed write leaves the reply unread and says so", async () => {
  const directory = join(userData(), "conversations");
  const store = new ConversationStore({ directory, delayMs: 60_000 });
  await store.load();
  const record = storedRecord({ unreadMessageIds: ["a1"] });
  await store.save(record, { immediate: true });
  const errors = [];
  store.onWriteError = (error) => errors.push(error);
  const restore = failWrites(store);
  await assert.rejects(() => store.markRead(record.id, null), shownOnlyAs(READ_NOT_SAVED));
  assert.equal(store.summary(record.id).unreadCount, 1);
  assert.equal(errors.length, 1);
  restore();
  await store.close();
});

// ---- Read confirmation, index cache and focus edge cases ----

test("a read that cannot be saved stays unread, and explicit Mark as read reports the failure", async () => {
  const root = userData();
  const { controller, store, id, replyId } = await withUnreadReply(root);
  try {
    await store.flush();
    const restore = failWrites(store);
    controller.setPanelOpen(true);
    const passive = await dispatchIpc(controller, "mark-seen", seen(id, [replyId]), focused);
    assert.equal(passive.unread.total, 1, "not reported as read while only memory has it");
    assert.deepEqual(passive.conversation.unreadMessageIds, [replyId]);
    assert.equal(passive.storageNotice, SAVE_FAILED, "the usual save notice says why");
    await assert.rejects(() => dispatchIpc(controller, IpcAction.MARK_CONVERSATION_READ, { id }), shownOnlyAs(READ_NOT_SAVED));
    await assert.rejects(() => dispatchIpc(controller, "mark-all-read", undefined), /could not mark every reply/);
    assert.equal(controller.snapshot().unread.total, 1);
    assert.deepEqual(file(root, id).unreadMessageIds, [replyId], "the file still says unread");

    // The disk recovers: reading works and is saved, and a restart agrees.
    restore();
    const read = await dispatchIpc(controller, "mark-conversation-read", { id });
    assert.equal(read.unread.total, 0);
    assert.equal(read.storageNotice, null);
    assert.equal("unreadMessageIds" in file(root, id), false);
  } finally {
    await controller.shutdown();
  }
  const reopened = setup(root);
  try {
    assert.equal((await reopened.controller.loadHistory()).unread.total, 0);
  } finally {
    await reopened.controller.shutdown();
  }
});

test("a save made while a read is being confirmed cannot write the reply back as unread", async () => {
  const root = userData();
  const { controller, store, id, replyId } = await withUnreadReply(root);
  try {
    await store.flush();
    // Hold the next conversation-file write until the test lets it go.
    const real = store.fs;
    let release;
    const gate = new Promise((resolveGate) => { release = resolveGate; });
    let held = false;
    store.fs = {
      ...real,
      writeFile: async (target, ...rest) => {
        if (!held && String(target).includes(id)) {
          held = true;
          await gate;
        }
        return real.writeFile(target, ...rest);
      },
    };
    controller.setPanelOpen(true);
    const reading = dispatchIpc(controller, "mark-seen", seen(id, [replyId]), focused);
    await waitFor(() => held, "write in progress");
    assert.equal(controller.snapshot().unread.total, 1, "unread until the disk confirms");
    // Another save of the conversation arrives meanwhile (any later event would do this).
    controller.runtime.persist(true);
    release();
    const done = await reading;
    store.fs = real;
    assert.equal(done.unread.total, 0);
    await store.flush();
    assert.equal("unreadMessageIds" in file(root, id), false, "the later copy also says read");
  } finally {
    await controller.shutdown();
  }
});

test("a stale unread count left by a failed index write is repaired, at startup and by Mark as read", async () => {
  const directory = join(userData(), "conversations");
  const record = storedRecord({ unreadMessageIds: ["a3"] });
  const first = new ConversationStore({ directory, delayMs: 60_000 });
  await first.load();
  await first.save(record, { immediate: true });
  // The conversation file is written as read, but the index write fails, and DeskPet quits
  // before the delayed retry: the index on disk still says one unread reply.
  const restore = failWrites(first, (target) => target.includes(INDEX_FILE));
  await first.markRead(record.id, null);
  restore();
  assert.equal(JSON.parse(readFileSync(join(directory, INDEX_FILE), "utf8")).conversations[0].unreadCount, 1, "stale cache on disk");
  assert.equal("unreadMessageIds" in JSON.parse(readFileSync(join(directory, `${record.id}.json`), "utf8")), false);

  // Startup checks the cached count against the file.
  const second = new ConversationStore({ directory });
  await second.load();
  assert.equal("unreadCount" in second.summary(record.id), false, "no phantom marker after restart");
  await second.close();
  assert.equal("unreadCount" in JSON.parse(readFileSync(join(directory, INDEX_FILE), "utf8")).conversations[0], false, "and the index is rewritten");

  // Mark as read on a cache the file does not support repairs it instead of doing nothing.
  const third = new ConversationStore({ directory });
  await third.load();
  third.summaries.set(record.id, { ...third.summary(record.id), unreadCount: 2 });
  const repaired = await third.markRead(record.id, null);
  assert.equal("unreadCount" in repaired, false);
  assert.equal("unreadCount" in JSON.parse(readFileSync(join(directory, INDEX_FILE), "utf8")).conversations[0], false);
  await third.close();
});

/**
 * A page as the renderer wires it: a reporter that sends through IPC, and a check that reports
 * what the conversation on screen still has unread. `settle` waits until nothing is in flight.
 */
function fakePage(controller, deps = focused) {
  let inFlight = 0;
  let sends = 0;
  const reporter = createSeenReporter({
    send: (conversationId, ids) => {
      sends += 1;
      inFlight += 1;
      return dispatchIpc(controller, "mark-seen", seen(conversationId, ids), deps).finally(() => { inFlight -= 1; });
    },
  });
  const check = () => {
    const snapshot = controller.snapshot();
    const shown = snapshot.viewing ?? snapshot.conversation;
    const ids = shown.unreadMessageIds ?? [];
    if (snapshot.panelOpen && ids.length > 0) reporter.report(shown.id, ids);
  };
  return {
    reporter,
    check,
    get sends() { return sends; },
    settle: () => waitFor(() => inFlight === 0, "reports answered"),
  };
}

test("a reply still unread after a failed save is retried by later checks, boundedly, without a publish loop", async () => {
  const root = userData();
  const { controller, store, id } = await withUnreadReply(root);
  try {
    await store.flush();
    controller.setPanelOpen(true);
    const page = fakePage(controller);
    let publishes = 0;
    controller.subscribe(() => {
      publishes += 1;
      page.check(); // the page re-checks on every snapshot, as the panel does
    });
    const restore = failWrites(store);
    page.check();
    await page.settle();
    const afterFirst = publishes;
    assert.equal(controller.snapshot().unread.total, 1);
    assert.equal(controller.snapshot().storageNotice, SAVE_FAILED);

    // More checks (scrolls, re-renders) retry, but a disk that keeps failing gets a bounded
    // number of attempts and never triggers a publish of its own.
    for (let scroll = 0; scroll < 10; scroll += 1) {
      page.check();
      await page.settle();
    }
    assert.equal(page.sends, MAX_REPORTS, "bounded retries per stretch of attention");
    assert.equal(publishes, afterFirst, "a repeated failure publishes nothing, so it cannot loop");
    assert.equal(controller.snapshot().unread.total, 1);

    // The disk recovers and the panel regains focus: the reply is read and saved.
    restore();
    page.reporter.reset();
    page.check();
    await page.settle();
    assert.equal(controller.snapshot().unread.total, 0);
    assert.equal("unreadMessageIds" in file(root, id), false);
  } finally {
    await controller.shutdown();
  }
});

test("a report that went stale after a switch does not block reading that reply later", async () => {
  const root = userData();
  const { agent, controller, store, id: firstId, replyId: firstReply } = await withUnreadReply(root);
  try {
    await endThenNew(controller); // General chat has one writer
    const { running } = await firstMessage(controller, agent, "Second", "sess-2", 2);
    chunk(agent, "sess-2", "Second answer.");
    endTurn(agent);
    await running;
    await store.flush();
    const page = fakePage(controller);
    controller.setPanelOpen(true);
    await controller.selectConversation(firstId);
    // The page measured the first conversation's reply, but the person switched before main
    // handled it: the controller declines it as stale.
    await controller.selectConversation(null);
    page.reporter.report(firstId, [firstReply]);
    await page.settle();
    assert.equal(controller.snapshot().unread.conversations.some((row) => row.id === firstId), true);
    // Back to the first conversation in the same stretch of focus: it is read now.
    await controller.selectConversation(firstId);
    page.check();
    await page.settle();
    assert.equal(controller.snapshot().unread.conversations.some((row) => row.id === firstId), false);
  } finally {
    await controller.shutdown();
  }
});

test("New conversation during a read that then fails to save keeps the reply unread everywhere", async () => {
  const root = userData();
  const { controller, store, id, replyId } = await withUnreadReply(root);
  try {
    await store.flush();
    const hold = holdWrite(store, id);
    controller.setPanelOpen(true);
    const reading = dispatchIpc(controller, "mark-seen", seen(id, [replyId]), focused);
    await waitFor(() => hold.held, "read being confirmed");
    // The person starts a new conversation while that save is still on its way to the disk.
    await controller.newConversation();
    hold.release(HeldOutcome.FAIL);
    await reading;
    await store.flush();
    const snapshot = controller.snapshot();
    assert.deepEqual(snapshot.unread.conversations.map((row) => [row.id, row.count]), [[id, 1]], "History still shows it unread");
    assert.equal(snapshot.history.items.find((item) => item.id === id).unread, 1);
    assert.deepEqual(file(root, id).unreadMessageIds, [replyId], "the file was never read");
    assert.equal(index(root).conversations.find((item) => item.id === id).unreadCount, 1, "the index does not claim a read");
  } finally {
    await controller.shutdown();
  }
  // Quit while the disk was still failing: the marker comes back, because the read never landed.
  const reopened = setup(root);
  try {
    const loaded = await reopened.controller.loadHistory();
    assert.equal(loaded.unread.total, 1);
  } finally {
    await reopened.controller.shutdown();
  }
});

test("New conversation during a read that then saves applies the read to the ended conversation", async () => {
  const root = userData();
  const { controller, store, id, replyId } = await withUnreadReply(root);
  try {
    await store.flush();
    const hold = holdWrite(store, id);
    controller.setPanelOpen(true);
    const reading = dispatchIpc(controller, "mark-seen", seen(id, [replyId]), focused);
    await waitFor(() => hold.held, "read being confirmed");
    await controller.newConversation();
    hold.release(HeldOutcome.OK);
    await reading;
    await store.flush();
    hold.heal();
    assert.equal(controller.snapshot().unread.total, 0);
    assert.equal("unreadMessageIds" in file(root, id), false);
    assert.equal("unreadCount" in index(root).conversations.find((item) => item.id === id), false);
  } finally {
    await controller.shutdown();
  }
});

test("the index never claims a read its conversation file does not have", async () => {
  const directory = join(userData(), "conversations");
  const store = new ConversationStore({ directory, delayMs: 60_000 });
  await store.load();
  const record = storedRecord({ unreadMessageIds: ["a3"] });
  await store.save(record, { immediate: true });
  // A newer copy says read, but writing the conversation file fails while the index write works.
  const restore = failWrites(store, (target) => target.includes(record.id));
  await store.save({ ...record, unreadMessageIds: [] }, { immediate: true });
  restore();
  assert.equal(JSON.parse(readFileSync(join(directory, INDEX_FILE), "utf8")).conversations[0].unreadCount, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(directory, `${record.id}.json`), "utf8")).unreadMessageIds, ["a3"]);
  // DeskPet stops here (no close). After a restart the reply is still unread, as on disk.
  const reopened = new ConversationStore({ directory });
  await reopened.load();
  assert.equal(reopened.summary(record.id).unreadCount, 1);
  await reopened.close();
});

test("overlapping writes leave the index with the newest file's unread count (Windows CI)", async () => {
  // A batched write of an older copy is still in progress when the finished reply's copy (with
  // an unread id) arrives. The older write's index must not be the last word.
  const directory = join(userData(), "conversations");
  const store = new ConversationStore({ directory, delayMs: 60_000 });
  await store.load();
  const record = storedRecord();
  await store.save(record, { immediate: true });
  const hold = holdWrite(store, record.id);
  void store.save({ ...record, updatedAt: 2_500 });
  const older = store.flush(); // the older copy's write is now held mid-way
  await waitFor(() => hold.held, "older write in progress");
  void store.save({ ...record, updatedAt: 3_000, unreadMessageIds: ["a3"] });
  const newer = store.flush();
  hold.release(HeldOutcome.OK);
  await Promise.all([older, newer]);
  hold.heal();
  assert.deepEqual(JSON.parse(readFileSync(join(directory, `${record.id}.json`), "utf8")).unreadMessageIds, ["a3"]);
  assert.equal(JSON.parse(readFileSync(join(directory, INDEX_FILE), "utf8")).conversations[0].unreadCount, 1);
  await store.close();
});

test("Mark as read during an in-flight read waits for it and reports a save that failed", async () => {
  const root = userData();
  const { controller, store, id, replyId } = await withUnreadReply(root);
  try {
    await store.flush();
    const hold = holdWrite(store, id);
    controller.setPanelOpen(true);
    const passive = dispatchIpc(controller, "mark-seen", seen(id, [replyId]), focused);
    await waitFor(() => hold.held, "passive read being confirmed");
    let settled = false;
    const explicit = dispatchIpc(controller, "mark-conversation-read", { id }).finally(() => { settled = true; });
    const all = dispatchIpc(controller, "mark-all-read", undefined).catch((error) => error);
    for (let tick = 0; tick < 20; tick += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false, "no success is reported while the reply's save is still on its way");
    hold.release(HeldOutcome.FAIL); // the passive save fails, and so does the explicit retry
    await passive;
    await assert.rejects(explicit, shownOnlyAs(READ_NOT_SAVED));
    assert.match(String((await all)?.message), /could not mark every reply/);
    assert.equal(controller.snapshot().unread.total, 1);
    assert.deepEqual(file(root, id).unreadMessageIds, [replyId]);
    hold.heal();
  } finally {
    await controller.shutdown();
  }
});

test("Mark as read during an in-flight read reports success only once that read lands", async () => {
  const root = userData();
  const { controller, store, id, replyId } = await withUnreadReply(root);
  try {
    await store.flush();
    const hold = holdWrite(store, id);
    controller.setPanelOpen(true);
    const passive = dispatchIpc(controller, "mark-seen", seen(id, [replyId]), focused);
    await waitFor(() => hold.held, "passive read being confirmed");
    const explicit = dispatchIpc(controller, "mark-conversation-read", { id });
    hold.release(HeldOutcome.OK);
    await passive;
    const done = await explicit;
    hold.heal();
    assert.equal(done.unread.total, 0);
    assert.equal("unreadMessageIds" in file(root, id), false);
  } finally {
    await controller.shutdown();
  }
});

test("Mark as read that waits through a New conversation reports the background conversation's real outcome", async () => {
  const root = userData();
  const { controller, store, id, replyId } = await withUnreadReply(root);
  try {
    await store.flush();
    const hold = holdWrite(store, id);
    controller.setPanelOpen(true);
    const passive = dispatchIpc(controller, "mark-seen", seen(id, [replyId]), focused);
    await waitFor(() => hold.held, "passive read being confirmed");
    const explicit = dispatchIpc(controller, "mark-conversation-read", { id });
    await controller.newConversation(); // the person moves on before the save fails; it keeps its session
    hold.release(HeldOutcome.FAIL);
    await passive;
    await assert.rejects(explicit, shownOnlyAs(READ_NOT_SAVED), "not reported as done");
    assert.deepEqual(controller.snapshot().unread.conversations.map((row) => [row.id, row.count]), [[id, 1]]);
    assert.deepEqual(file(root, id).unreadMessageIds, [replyId]);
    // Once the disk recovers, the same action on the background conversation works.
    hold.heal();
    const read = await dispatchIpc(controller, "mark-conversation-read", { id });
    assert.equal(read.unread.total, 0);
    assert.equal("unreadMessageIds" in file(root, id), false);
  } finally {
    await controller.shutdown();
  }
});

test("Mark as read on a background live conversation whose save fails shows DeskPet's message, never the OS's", async () => {
  const root = userData();
  const { controller, store, id, replyId } = await withUnreadReply(root);
  try {
    await controller.newConversation(); // the conversation keeps its Cursor session in the background
    await store.flush();
    assert.notEqual(controller.snapshot().conversation.id, id);
    assert.equal(controller.manager.runtimes.get(id)?.retired, false, "still a live runtime");
    const restore = failWrites(store, (target) => target.includes(id));
    await assert.rejects(() => dispatchIpc(controller, IpcAction.MARK_CONVERSATION_READ, { id }), shownOnlyAs(READ_NOT_SAVED));
    const after = controller.snapshot();
    assert.equal(after.storageNotice, SAVE_FAILED, "the store's save notice still fires");
    assert.deepEqual(after.unread.conversations.map((row) => [row.id, row.count]), [[id, 1]], "still unread on screen");
    assert.deepEqual(file(root, id).unreadMessageIds, [replyId], "still unread on disk");
    // Once the disk recovers, the same action on the background conversation works.
    restore();
    const read = await dispatchIpc(controller, IpcAction.MARK_CONVERSATION_READ, { id });
    assert.equal(read.unread.total, 0);
    assert.equal("unreadMessageIds" in file(root, id), false);
  } finally {
    await controller.shutdown();
  }
});

test("the store and the runtime name the read-not-saved message instead of repeating it", () => {
  for (const file of ["conversation-edits.mjs", "runtime-reads.mjs"]) {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    assert.equal(source.includes(READ_NOT_SAVED), false, `${file} repeats the message as a literal`);
    assert.match(source, /import \{[^}]*\bREAD_NOT_SAVED\b[^}]*\} from "\.\/controller-messages\.mjs";/, `${file} imports the name`);
  }
});

test("an unread reply whose index write failed before quitting is found at startup", async () => {
  const directory = join(userData(), "conversations");
  const first = new ConversationStore({ directory, delayMs: 60_000 });
  await first.load();
  const record = storedRecord();
  await first.save(record, { immediate: true }); // file and index agree: nothing unread
  // A reply becomes unread: its conversation file is written, the index write fails, DeskPet stops.
  const restore = failWrites(first, (target) => target.includes(INDEX_FILE));
  await first.save({ ...record, updatedAt: 3_000, unreadMessageIds: ["a3"] }, { immediate: true });
  restore();
  assert.deepEqual(JSON.parse(readFileSync(join(directory, `${record.id}.json`), "utf8")).unreadMessageIds, ["a3"]);
  assert.equal("unreadCount" in JSON.parse(readFileSync(join(directory, INDEX_FILE), "utf8")).conversations[0], false, "stale index");

  const second = new ConversationStore({ directory });
  await second.load();
  assert.equal(second.summary(record.id).unreadCount, 1, "the marker and History badge come back");
  await second.close();
  assert.equal(JSON.parse(readFileSync(join(directory, INDEX_FILE), "utf8")).conversations[0].unreadCount, 1, "and the index is repaired");
});

test("a whitespace-only reply is not unread, now or from a stored file", async () => {
  const root = userData();
  const { agent, controller } = setup(root);
  try {
    await controller.loadHistory();
    const { running } = await firstMessage(controller, agent, "Say nothing visible", "sess-1");
    chunk(agent, "sess-1", "\n\n  \n");
    endTurn(agent);
    await running;
    assert.equal(lastReply(controller).status, "complete");
    assert.equal(controller.snapshot().unread.total, 0, "nothing to see, so nothing that could ever be marked seen");
  } finally {
    await controller.shutdown();
  }
  const record = normalizeConversation(storedRecord({
    messages: [
      { id: "u1", role: "user", createdAt: 1_000, content: "Q", status: "complete" },
      { id: "a1", role: "assistant", createdAt: 1_001, content: " \n\t", status: "complete" },
      { id: "a2", role: "assistant", createdAt: 1_002, content: "Real", status: "complete" },
    ],
    unreadMessageIds: ["a1", "a2"],
  }));
  assert.deepEqual(record.unreadMessageIds, ["a2"]);
});

test("quitting while a read is being saved keeps the outcome that really happened", async () => {
  for (const [outcome, expected] of [[HeldOutcome.OK, 0], [HeldOutcome.FAIL, 1]]) {
    const root = userData();
    const { controller, store, id, replyId } = await withUnreadReply(root);
    await store.flush();
    const hold = holdWrite(store, id);
    controller.setPanelOpen(true);
    const passive = dispatchIpc(controller, "mark-seen", seen(id, [replyId]), focused);
    await waitFor(() => hold.held, "read being confirmed");
    const quitting = controller.shutdown(); // Quit while that save is on its way
    hold.release(outcome);
    await passive;
    await quitting;
    hold.heal();
    const reopened = setup(root);
    try {
      const loaded = await reopened.controller.loadHistory();
      assert.equal(loaded.unread.total, expected, outcome === HeldOutcome.OK ? "a read that landed is not undone by the last copy" : "a read that failed stays unread");
    } finally {
      await reopened.controller.shutdown();
    }
  }
});

test("two Mark as read actions waiting on the same failed read both report the real outcome", async () => {
  const root = userData();
  const { controller, store, id, replyId } = await withUnreadReply(root);
  try {
    await store.flush();
    const hold = holdWrite(store, id);
    controller.setPanelOpen(true);
    const passive = dispatchIpc(controller, "mark-seen", seen(id, [replyId]), focused);
    await waitFor(() => hold.held, "passive read being confirmed");
    // The panel's Mark as read and the tray's Mark all wait on that same confirmation.
    const one = dispatchIpc(controller, "mark-conversation-read", { id }).then(() => "ok", (error) => error.message);
    const all = controller.markAllRead().then(() => "ok", (error) => error.message);
    hold.release(HeldOutcome.FAIL); // the confirmation fails, and so does every retry
    await passive;
    const outcomes = await Promise.all([one, all]);
    assert.ok(outcomes.every((outcome) => outcome !== "ok"), `neither claims success: ${outcomes.join(" | ")}`);
    assert.equal(controller.snapshot().unread.total, 1);
    // Once the disk recovers, both kinds of action succeed.
    hold.heal();
    const results = await Promise.all([
      dispatchIpc(controller, "mark-conversation-read", { id }).then(() => "ok"),
      controller.markAllRead().then(() => "ok"),
    ]);
    assert.deepEqual(results, ["ok", "ok"]);
    assert.equal(controller.snapshot().unread.total, 0);
  } finally {
    await controller.shutdown();
  }
});
