import assert from "node:assert/strict";
import { existsSync, mkdtempSync, promises as fsPromises, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { DeskPetController, SAVE_FAILED, SAVED_READ_ONLY } from "./controller.mjs";
import { ConversationStore, INDEX_FILE } from "./conversation-store.mjs";
import {
  chunk,
  countMethod,
  createFakeAgent,
  handshakeNumber,
  lastMessage,
  prompts,
  waitFor,
} from "./fake-cursor-agent.mjs";
import { endShownSession, endThenNew } from "./concurrent-fixture.mjs";
import { dispatchIpc } from "./ipc.mjs";

function userData() {
  return mkdtempSync(join(tmpdir(), "deskpet-history-userdata-"));
}

function setup(root, { agent = createFakeAgent(), store: storeOptions = {}, ...overrides } = {}) {
  const store = new ConversationStore({ directory: join(root, "conversations"), delayMs: 20, ...storeOptions });
  const controller = new DeskPetController({
    timeoutMs: 1500,
    resolveLaunch: () => ({ command: "agent", args: ["acp"], note: "direct-binary" }),
    spawnImpl: () => agent.spawn(),
    generalChatDirectory: join(root, "general-chat"),
    conversationStore: store,
    ...overrides,
  });
  return { agent, store, controller };
}

/** Send the first message of a conversation and answer setup. Resolves once the prompt is in flight. */
async function firstMessage(controller, agent, text, sessionId, handshakes) {
  const running = controller.sendPrompt(text);
  await handshakeNumber(agent, handshakes);
  await waitFor(() => countMethod(agent, "session/new") >= handshakes, "session/new");
  agent.reply(lastMessage(agent, "session/new").id, { sessionId });
  await waitFor(() => prompts(agent).at(-1) === text, "prompt");
  return { running };
}

async function finishTurn(agent, sessionId, text) {
  if (text) chunk(agent, sessionId, text);
  agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
}

function conversationFile(root, id) {
  return JSON.parse(readFileSync(join(root, "conversations", `${id}.json`), "utf8"));
}

function texts(messages) {
  return messages.map((message) => `${message.role}:${message.content}:${message.status}`);
}

test("loading History publishes the state it leaves, so pages never depend on the initial request (Issue #35)", async () => {
  const root = userData();
  const { controller } = setup(root);
  const published = [];
  controller.subscribe((snapshot) => published.push(snapshot));
  const loaded = await controller.loadHistory();
  assert.ok(published.length > 0, "History published");
  assert.deepEqual(published.at(-1), loaded, "the last publish is the loaded state");
  assert.deepEqual(published.at(-1), controller.snapshot());
  await controller.shutdown();
});

test("a conversation survives a restart and is shown as saved, not connected", async () => {
  const root = userData();
  const first = setup(root);
  await first.controller.loadHistory();
  assert.deepEqual(first.controller.snapshot().history, { loaded: true, items: [] });
  const { running } = await firstMessage(first.controller, first.agent, "Plan the week\nwith three goals", "sess-1", 1);
  await finishTurn(first.agent, "sess-1", "Here is a plan.");
  await running;
  const id = first.controller.snapshot().conversation.id;
  assert.equal(first.controller.snapshot().history.items[0].live, true);
  await first.controller.shutdown();

  const saved = conversationFile(root, id);
  assert.equal(saved.version, 1);
  assert.equal(saved.provider, "cursor");
  assert.equal(saved.providerSessionId, "sess-1");
  assert.equal(saved.status, "ended");
  assert.equal(saved.title, "Plan the week with three goals");
  assert.deepEqual(saved.context, { kind: "general", cwd: realpathSync(join(root, "general-chat")), label: "General chat" });
  assert.deepEqual(texts(saved.messages), ["user:Plan the week\nwith three goals:complete", "assistant:Here is a plan.:complete"]);
  assert.ok(saved.messages[0].createdAt <= saved.messages[1].createdAt);

  const agent = createFakeAgent();
  const second = setup(root, { agent });
  const loaded = await second.controller.loadHistory();
  assert.equal(agent.spawnCount, 0, "loading History never starts Cursor");
  assert.equal(loaded.sessions.length, 0);
  assert.equal(loaded.conversation.live, false);
  assert.notEqual(loaded.conversation.id, id);
  assert.deepEqual(loaded.history.items.map((item) => [item.id, item.title, item.status, item.live, item.current]), [
    [id, "Plan the week with three goals", "ended", false, false],
  ]);
  assert.equal(loaded.viewing.id, id, "the previous selection is shown again");
  assert.equal(loaded.viewing.readOnly, true);
  assert.equal(loaded.viewing.note, SAVED_READ_ONLY);
  assert.deepEqual(loaded.viewing.context, { kind: "general", label: "General chat" });
  assert.deepEqual(texts(loaded.viewing.messages), texts(saved.messages));
  assert.equal(loaded.selectedConversationId, id);
  assert.equal(JSON.stringify(loaded.history).includes(root), false, "History items carry no paths");

  await assert.rejects(second.controller.sendPrompt("Continue please"), (error) => {
    // Saved History stays read-only until Continue restores the provider session.
    return error.unsent === true
      && /saved on this computer|saved locally|read-only|reconnects the same Cursor session/i.test(error.message);
  });
  assert.equal(agent.spawnCount, 0, "browsing History never silently creates or restores a Cursor session");
  assert.equal(countMethod(agent, "session/load"), 0);
  assert.equal(countMethod(agent, "session/new"), 0);
  const fresh = await second.controller.selectConversation(null);
  assert.equal(fresh.viewing, null);
  assert.equal(fresh.messages.length, 0);
  assert.equal(agent.spawnCount, 0);
  await second.controller.shutdown();
});

test("New conversation keeps the old one, gets a new id, and never reuses the provider session", async () => {
  const root = userData();
  const { agent, controller } = setup(root);
  const project = mkdtempSync(join(tmpdir(), "deskpet-history-project-"));
  try {
    await controller.loadHistory();
    const { running } = await firstMessage(controller, agent, "General question", "sess-1", 1);
    await finishTurn(agent, "sess-1", "General answer.");
    await running;
    const firstId = controller.snapshot().conversation.id;

    const fresh = await controller.newConversation();
    const draftId = fresh.conversation.id;
    assert.notEqual(draftId, firstId);
    assert.equal(fresh.messages.length, 0);
    assert.equal(fresh.sessions.length, 0);
    assert.equal(fresh.viewing, null);
    assert.deepEqual(fresh.history.items.map((item) => [item.id, item.status, item.current, item.live]), [[firstId, "active", false, true]]);
    await controller.newConversation();
    const repeated = await controller.newConversation();
    assert.equal(repeated.conversation.id, draftId, "an empty draft is reused");
    assert.equal(repeated.history.items.length, 1, "repeated clicks add no records");

    await controller.setProjectDirectory(project);
    const { running: second } = await firstMessage(controller, agent, "Project question", "sess-2", 2);
    await finishTurn(agent, "sess-2", "Project answer.");
    await second;
    const items = controller.snapshot().history.items;
    assert.deepEqual(items.map((item) => item.id), [draftId, firstId], "newest first");
    assert.deepEqual(items[0].context, { kind: "project", label: basename(project) });
    assert.equal(items[0].live, true);
    assert.equal(countMethod(agent, "session/new"), 2);
    assert.equal(countMethod(agent, "session/load"), 0);
    await controller.store.flush();
    assert.equal(conversationFile(root, firstId).providerSessionId, "sess-1");
    assert.equal(conversationFile(root, draftId).providerSessionId, "sess-2");
    assert.equal(conversationFile(root, draftId).context.cwd, project);
    assert.equal(conversationFile(root, draftId).context.kind, "project");
  } finally {
    await controller.shutdown();
  }
});

test("browsing History during a running turn does not interrupt it", async () => {
  const root = userData();
  const { agent, controller } = setup(root);
  try {
    await controller.loadHistory();
    const { running: first } = await firstMessage(controller, agent, "First topic", "sess-1", 1);
    await finishTurn(agent, "sess-1", "First reply.");
    await first;
    const oldId = controller.snapshot().conversation.id;
    await endThenNew(controller);
    await controller.store.flush();

    const { running } = await firstMessage(controller, agent, "Second topic", "sess-2", 2);
    running.catch(() => {});
    chunk(agent, "sess-2", "Part one");
    await waitFor(() => controller.snapshot().messages.some((message) => message.content === "Part one"), "stream");
    const adapter = controller.runtime.adapter;

    const viewing = await controller.selectConversation(oldId);
    assert.deepEqual(texts(viewing.viewing.messages), ["user:First topic:complete", "assistant:First reply.:complete"]);
    assert.equal(viewing.phase, "working");
    assert.equal(viewing.sessions[0].active, true);
    assert.deepEqual(viewing.history.items.map((item) => [item.title, item.live]), [["Second topic", true], ["First topic", false]]);
    await assert.rejects(controller.sendPrompt("Typed while browsing"), (error) => error.unsent === true);
    assert.equal(prompts(agent).length, 2);

    chunk(agent, "sess-2", " and two");
    await finishTurn(agent, "sess-2");
    const done = await running;
    assert.equal(done.viewing.id, oldId, "the saved conversation stays on screen");
    assert.equal(countMethod(agent, "session/cancel"), 0);
    assert.equal(controller.runtime.adapter, adapter);
    assert.equal(agent.child.exited, false);
    const back = await controller.selectConversation(null);
    assert.equal(back.viewing, null);
    assert.deepEqual(texts(back.messages), ["user:Second topic:complete", "assistant:Part one and two:complete"]);
    assert.equal(back.sessions[0].active, true);
  } finally {
    await controller.shutdown();
  }
});

test("a crash mid-reply is recovered as interrupted and nothing is sent again", async () => {
  const root = userData();
  let crashed = false;
  const fs = {
    ...fsPromises,
    writeFile: (...args) => (crashed ? Promise.resolve() : fsPromises.writeFile(...args)),
    rename: (...args) => (crashed ? Promise.resolve() : fsPromises.rename(...args)),
  };
  const first = setup(root, { store: { fs } });
  try {
    await first.controller.loadHistory();
    const { running } = await firstMessage(first.controller, first.agent, "Long job", "sess-1", 1);
    running.catch(() => {});
    const queued = await first.controller.sendPrompt("Then this");
    assert.equal(queued.queued, 1);
    assert.deepEqual(queued.messages.map((message) => message.status), ["complete", "streaming", "queued"]);
    chunk(first.agent, "sess-1", "Partial answer");
    await waitFor(() => first.controller.snapshot().messages.some((message) => message.content === "Partial answer"), "stream");
    await first.store.flush();
    crashed = true;

    const agent = createFakeAgent();
    const second = setup(root, { agent });
    const loaded = await second.controller.loadHistory();
    assert.equal(loaded.history.items[0].status, "interrupted");
    assert.equal(loaded.history.items[0].live, false);
    assert.deepEqual(texts(loaded.viewing.messages), [
      "user:Long job:complete",
      "assistant:Partial answer:interrupted",
      "user:Then this:unsent",
    ]);
    const id = loaded.history.items[0].id;
    const onDisk = conversationFile(root, id);
    assert.equal(onDisk.status, "interrupted");
    assert.equal(onDisk.messages.some((message) => message.role === "assistant" && message.status === "complete"), false);
    assert.equal(agent.spawnCount, 0, "no prompt is resent after restart");
    await second.controller.selectConversation(null);
    assert.equal(agent.spawnCount, 0);
    await second.controller.shutdown();
  } finally {
    await first.controller.shutdown();
  }
});

test("quitting mid-reply flushes the partial reply as interrupted", async () => {
  const root = userData();
  const { agent, controller, store } = setup(root, { store: { delayMs: 60_000 } });
  await controller.loadHistory();
  const { running } = await firstMessage(controller, agent, "Write a long essay", "sess-1", 1);
  const ended = running.catch(() => {});
  chunk(agent, "sess-1", "The first paragraph");
  await waitFor(() => controller.snapshot().messages.some((message) => message.content === "The first paragraph"), "stream");
  const id = controller.snapshot().conversation.id;
  await controller.shutdown();
  await ended;
  assert.equal(store.closed, true);
  const saved = conversationFile(root, id);
  assert.equal(saved.status, "interrupted");
  assert.deepEqual(texts(saved.messages), ["user:Write a long essay:complete", "assistant:The first paragraph:interrupted"]);
  const index = JSON.parse(readFileSync(join(root, "conversations", INDEX_FILE), "utf8"));
  assert.equal(index.selectedId, id);
  assert.equal(index.conversations[0].status, "interrupted");
});

test("streaming is batched and a completed reply is flushed right away", async () => {
  const root = userData();
  const armed = [];
  let renames = 0;
  const fs = {
    ...fsPromises,
    rename: async (from, to) => {
      if (/[0-9a-f-]{36}\.json$/.test(to)) renames += 1;
      return fsPromises.rename(from, to);
    },
  };
  const { agent, controller } = setup(root, {
    store: {
      fs,
      setTimer: (fn) => {
        const timer = { fn };
        armed.push(timer);
        return timer;
      },
      clearTimer: () => {},
    },
  });
  try {
    await controller.loadHistory();
    const { running } = await firstMessage(controller, agent, "Stream please", "sess-1", 1);
    await controller.store.flush();
    const afterUser = renames;
    assert.ok(afterUser >= 1, "the sent message is saved right away");
    for (let index = 0; index < 50; index += 1) chunk(agent, "sess-1", `w${index} `);
    await waitFor(() => controller.snapshot().messages.at(-1).content.includes("w49"), "50 deltas");
    await new Promise((resolveLater) => setTimeout(resolveLater, 20));
    assert.equal(renames, afterUser, "no write per streamed token");
    assert.ok(armed.length <= 2, "one batch timer at a time");
    await finishTurn(agent, "sess-1");
    await running;
    await controller.store.chain;
    assert.equal(renames, afterUser + 1, "completion writes once");
    const saved = conversationFile(root, controller.snapshot().conversation.id);
    assert.equal(saved.messages[1].status, "complete");
    assert.ok(saved.messages[1].content.startsWith("w0 w1"));
    assert.ok(saved.messages[1].content.includes("w49"));
  } finally {
    await controller.shutdown();
  }
});

test("a failed write shows a notice and does not stop the Cursor session", async () => {
  const root = userData();
  let failing = true;
  const fs = {
    ...fsPromises,
    writeFile: async (...args) => {
      if (failing) {
        const error = new Error("disk full");
        error.code = "ENOSPC";
        throw error;
      }
      return fsPromises.writeFile(...args);
    },
  };
  const { agent, controller } = setup(root, { store: { fs } });
  try {
    await controller.loadHistory();
    const { running } = await firstMessage(controller, agent, "Hello", "sess-1", 1);
    await finishTurn(agent, "sess-1", "Hi.");
    await running;
    await controller.store.chain;
    const failed = controller.snapshot();
    assert.equal(failed.storageNotice, SAVE_FAILED);
    assert.equal(failed.sessions[0].active, true);
    assert.deepEqual(texts(failed.messages), ["user:Hello:complete", "assistant:Hi.:complete"]);
    assert.equal(failed.history.items.length, 1);

    failing = false;
    const followUp = controller.sendPrompt("Still there?");
    await waitFor(() => prompts(agent).length === 2, "follow-up");
    await finishTurn(agent, "sess-1", "Yes.");
    await followUp;
    await controller.store.chain;
    const recovered = controller.snapshot();
    assert.equal(recovered.storageNotice, null);
    assert.equal(conversationFile(root, recovered.conversation.id).messages.length, 4);
  } finally {
    await controller.shutdown();
  }
});

test("a Cursor disconnect mid-turn saves the conversation as interrupted", async () => {
  const root = userData();
  const { agent, controller } = setup(root);
  try {
    await controller.loadHistory();
    const { running } = await firstMessage(controller, agent, "Do the thing", "sess-1", 1);
    const ended = running.catch(() => {});
    await controller.sendPrompt("And then this");
    chunk(agent, "sess-1", "Started");
    await waitFor(() => controller.snapshot().messages.some((message) => message.content === "Started"), "stream");
    agent.exit(1, null);
    await ended;
    await waitFor(() => controller.snapshot().phase === "disconnected", "disconnect");
    await controller.store.flush();
    const snapshot = controller.snapshot();
    assert.equal(snapshot.conversation.status, "interrupted");
    assert.equal(snapshot.history.items[0].live, false);
    const saved = conversationFile(root, snapshot.conversation.id);
    assert.equal(saved.status, "interrupted");
    assert.deepEqual(saved.messages.map((message) => message.status), ["complete", "error", "unsent"]);
  } finally {
    await controller.shutdown();
  }
});

test("a queued prompt discarded by cancel is saved as not sent", async () => {
  const root = userData();
  const { agent, controller } = setup(root);
  try {
    await controller.loadHistory();
    const { running } = await firstMessage(controller, agent, "Long task", "sess-1", 1);
    await controller.sendPrompt("Queued follow-up");
    controller.cancel();
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "cancelled" });
    await running;
    await controller.store.flush();
    const snapshot = controller.snapshot();
    assert.deepEqual(snapshot.messages.map((message) => `${message.role}:${message.status}`), ["user:complete", "assistant:cancelled", "user:unsent"]);
    const saved = conversationFile(root, snapshot.conversation.id);
    assert.deepEqual(saved.messages.map((message) => message.status), ["complete", "cancelled", "unsent"]);
    assert.equal(saved.status, "active", "the session is still open");
    assert.deepEqual(prompts(agent), ["Long task"]);
  } finally {
    await controller.shutdown();
  }
});

test("rename, remove, and read-only selection go through narrow, validated IPC", async () => {
  const root = userData();
  const { agent, controller } = setup(root);
  let oldId;
  let currentId;
  try {
    const empty = await dispatchIpc(controller, "list-conversations", undefined);
    assert.deepEqual(empty.history, { loaded: true, items: [] });
    const { running: first } = await firstMessage(controller, agent, "Old topic", "sess-1", 1);
    await finishTurn(agent, "sess-1", "Old reply.");
    await first;
    oldId = controller.snapshot().conversation.id;
    await endShownSession(controller).then(() => dispatchIpc(controller, "new-conversation", undefined));
    const { running: second } = await firstMessage(controller, agent, "Current topic", "sess-2", 2);
    await finishTurn(agent, "sess-2", "Current reply.");
    await second;
    currentId = controller.snapshot().conversation.id;

    await assert.rejects(dispatchIpc(controller, "list-conversations", { all: true }), /does not accept input/);
    await assert.rejects(dispatchIpc(controller, "select-conversation", { id: "../index" }), /id is invalid/);
    await assert.rejects(dispatchIpc(controller, "select-conversation", { id: oldId, path: "/etc" }), /only accepts id/);
    await assert.rejects(dispatchIpc(controller, "select-conversation", undefined), /must be an object/);
    await assert.rejects(dispatchIpc(controller, "select-conversation", { id: "11111111-1111-4111-8111-111111111111" }), /no longer in History/);
    await assert.rejects(dispatchIpc(controller, "rename-conversation", { id: oldId, title: "   " }), /empty/);
    await assert.rejects(dispatchIpc(controller, "rename-conversation", { id: oldId, title: "x".repeat(501) }), /invalid/);
    await assert.rejects(dispatchIpc(controller, "rename-conversation", { id: oldId, title: 3 }), /string/);
    await assert.rejects(dispatchIpc(controller, "rename-conversation", { id: oldId }), /only accepts id and title/);
    await assert.rejects(dispatchIpc(controller, "delete-conversation", { id: null }), /id is invalid/);

    const viewed = await dispatchIpc(controller, "select-conversation", { id: oldId });
    assert.equal(viewed.viewing.id, oldId);
    assert.equal(viewed.selectedConversationId, oldId);
    const renamed = await dispatchIpc(controller, "rename-conversation", { id: oldId, title: "  Weekly\n plan " });
    assert.equal(renamed.viewing.title, "Weekly plan");
    assert.equal(renamed.history.items.find((item) => item.id === oldId).title, "Weekly plan");
    await dispatchIpc(controller, "rename-conversation", { id: currentId, title: "Current, renamed" });
    assert.equal(controller.snapshot().conversation.title, "Current, renamed");

    await assert.rejects(dispatchIpc(controller, "delete-conversation", { id: currentId }), /current conversation/);
    const general = realpathSync(join(root, "general-chat"));
    const removed = await dispatchIpc(controller, "delete-conversation", { id: oldId });
    assert.equal(removed.viewing, null);
    assert.deepEqual(removed.history.items.map((item) => item.id), [currentId]);
    assert.equal(removed.sessions[0].active, true, "removing History does not touch the live session");
    assert.equal(existsSync(join(root, "conversations", `${oldId}.json`)), false);
    assert.equal(existsSync(general), true, "the working folder is untouched");
    assert.equal(countMethod(agent, "session/cancel"), 0);
  } finally {
    await controller.shutdown();
  }

  const reopened = setup(root);
  const loaded = await reopened.controller.loadHistory();
  assert.deepEqual(loaded.history.items.map((item) => [item.id, item.title]), [[currentId, "Current, renamed"]]);
  assert.equal(reopened.agent.spawnCount, 0);
  await reopened.controller.shutdown();
});

test("a fresh General chat is never blocked by History", async () => {
  const root = userData();
  const first = setup(root);
  await first.controller.loadHistory();
  const { running } = await firstMessage(first.controller, first.agent, "Earlier", "sess-1", 1);
  await finishTurn(first.agent, "sess-1", "Reply.");
  await running;
  await first.controller.shutdown();

  const second = setup(root);
  const loaded = await second.controller.loadHistory();
  assert.ok(loaded.viewing);
  const fresh = await second.controller.newConversation();
  assert.equal(fresh.viewing, null);
  assert.deepEqual(fresh.context, { kind: "general", label: "General chat" });
  const { running: next } = await firstMessage(second.controller, second.agent, "New topic", "sess-9", 1);
  await finishTurn(second.agent, "sess-9", "Fresh.");
  await next;
  const items = second.controller.snapshot().history.items;
  assert.deepEqual(items.map((item) => [item.title, item.live]), [["New topic", true], ["Earlier", false]]);
  await second.controller.shutdown();
});

test("typing before History finishes loading keeps the new conversation on screen", async () => {
  const root = userData();
  const first = setup(root);
  await first.controller.loadHistory();
  const { running } = await firstMessage(first.controller, first.agent, "Earlier", "sess-1", 1);
  await finishTurn(first.agent, "sess-1", "Reply.");
  await running;
  await first.controller.shutdown();

  const second = setup(root);
  const sending = second.controller.sendPrompt("Right away");
  const loaded = await second.controller.loadHistory();
  assert.equal(loaded.viewing, null);
  assert.equal(loaded.history.items.length, 1);
  await handshakeNumber(second.agent, 1);
  await waitFor(() => countMethod(second.agent, "session/new") === 1, "session/new");
  second.agent.reply(lastMessage(second.agent, "session/new").id, { sessionId: "sess-2" });
  await waitFor(() => prompts(second.agent).length === 1, "prompt");
  await finishTurn(second.agent, "sess-2", "Done.");
  await sending;
  assert.deepEqual(prompts(second.agent), ["Right away"]);
  await second.controller.shutdown();
});

async function completeTurn(controller, agent, text, sessionId, promptCount) {
  const running = controller.sendPrompt(text);
  await waitFor(() => prompts(agent).length === promptCount, `prompt ${promptCount}`);
  await finishTurn(agent, sessionId, `Reply ${promptCount}`);
  await running;
}

test("a conversation longer than the live window keeps every message after restart and New conversation", async () => {
  const root = userData();
  const { agent, controller, store } = setup(root);
  let id;
  try {
    await controller.loadHistory();
    const { running } = await firstMessage(controller, agent, "Message 1", "sess-long", 1);
    await finishTurn(agent, "sess-long", "Reply 1");
    await running;
    for (let turn = 2; turn <= 61; turn += 1) {
      await completeTurn(controller, agent, `Message ${turn}`, "sess-long", turn);
    }
    id = controller.snapshot().conversation.id;
    const live = controller.snapshot();
    assert.equal(live.messages.length, 80, "the live panel keeps a recent window");
    assert.equal(live.history.items[0].messageCount, 122);
    await store.flush();
    const saved = conversationFile(root, id);
    assert.equal(saved.messages.length, 122);
    assert.deepEqual(saved.messages.slice(0, 4).map((message) => `${message.role}:${message.content}:${message.status}`), [
      "user:Message 1:complete",
      "assistant:Reply 1:complete",
      "user:Message 2:complete",
      "assistant:Reply 2:complete",
    ]);
    assert.equal(saved.messages[118].content, "Message 60");
    assert.equal(saved.messages[119].content, "Reply 60");
    assert.equal(saved.messages[120].content, "Message 61");
    assert.equal(saved.messages[121].content, "Reply 61");
    assert.equal(saved.messages.every((message, index) => index === 0 || message.createdAt >= saved.messages[index - 1].createdAt), true);

    await completeTurn(controller, agent, "Message 62", "sess-long", 62);
    await store.flush();
    const afterSend = conversationFile(root, id);
    assert.equal(afterSend.messages.length, 124);
    assert.equal(afterSend.messages[0].content, "Message 1");
    assert.equal(afterSend.messages[0].status, "complete");
    assert.equal(afterSend.messages.at(-2).content, "Message 62");
    assert.equal(afterSend.messages.at(-1).content, "Reply 62");

    const fresh = await endThenNew(controller);
    await store.flush();
    assert.equal(fresh.history.items.find((item) => item.id === id).messageCount, 124);
    const viewed = await controller.selectConversation(id);
    assert.equal(viewed.viewing.messages.length, 124);
    assert.equal(viewed.viewing.messages[0].content, "Message 1");
    assert.equal(viewed.viewing.messages[119].content, "Reply 60");
    assert.equal(conversationFile(root, id).messages.length, 124);
  } finally {
    await controller.shutdown();
  }

  const second = setup(root);
  const loaded = await second.controller.loadHistory();
  assert.equal(loaded.viewing.id, id);
  assert.equal(loaded.viewing.messages.length, 124);
  assert.equal(loaded.viewing.messages[0].content, "Message 1");
  assert.equal(loaded.viewing.messages[0].status, "complete");
  assert.equal(loaded.history.items.find((item) => item.id === id).messageCount, 124);
  await second.controller.selectConversation(null);
  const { running: next } = await firstMessage(second.controller, second.agent, "A new chat", "sess-next", 1);
  await finishTurn(second.agent, "sess-next", "New reply.");
  await next;
  assert.equal(conversationFile(root, id).messages.length, 124);
  assert.equal(conversationFile(root, id).messages[0].content, "Message 1");
  await second.controller.shutdown();
});


test("switching project after an idle Cursor turn saves the former conversation", async () => {
  const root = userData();
  const { agent, controller, store } = setup(root);
  const project = mkdtempSync(join(tmpdir(), "deskpet-switch-persist-"));
  try {
    await controller.loadHistory();
    const { running } = await firstMessage(controller, agent, "First context", "sess-1", 1);
    await finishTurn(agent, "sess-1", "Response.");
    await running;
    const oldId = controller.snapshot().conversation.id;
    const changed = await dispatchIpc(controller, "switch-project-context", undefined, { chooseDirectory: async () => project });
    assert.notEqual(changed.conversation.id, oldId);
    const former = changed.history.items.find((item) => item.id === oldId);
    assert.deepEqual([changed.context.kind, changed.sessions.length, former.live], ["project", 0, true], "the former one stays live");
    await store.flush();
    const previous = conversationFile(root, oldId);
    assert.equal(previous.status, "active");
    assert.deepEqual(texts(previous.messages), [
      "user:First context:complete",
      "assistant:Response.:complete",
    ]);
    assert.equal(previous.context.kind, "general");
    assert.equal(changed.history.items.some((item) => item.id === oldId), true);
    assert.equal(countMethod(agent, "session/load"), 0, "new context is a new session, never a fake resume");
  } finally {
    await controller.shutdown();
  }
});
