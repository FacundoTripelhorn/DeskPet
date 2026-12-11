import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  DeskPetController,
  RESUME_FAILED,
  RESUME_MISSING_FOLDER,
  RESUME_UNSUPPORTED,
  SAVED_NO_SESSION,
  SAVED_READ_ONLY,
} from "./controller.mjs";
import { ConversationStore } from "./conversation-store.mjs";
import {
  INIT_RESULT,
  acceptLoad,
  chunk,
  countMethod,
  createFakeAgent,
  handshakeNumber,
  lastMessage,
  prompts,
  waitFor,
} from "./fake-cursor-agent.mjs";
import { dispatchIpc } from "./ipc.mjs";

function userData() {
  return mkdtempSync(join(tmpdir(), "deskpet-resume-userdata-"));
}

function setup(root, { agent = createFakeAgent(), ...overrides } = {}) {
  const store = new ConversationStore({ directory: join(root, "conversations"), delayMs: 20 });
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

function texts(messages) {
  return messages.map((message) => `${message.role}:${message.content}:${message.status}`);
}

async function savedConversation(root, { text = "Remember the marker DINOSAURIO-GOLD", reply = "OK", sessionId = "sess-resume-1" } = {}) {
  const first = setup(root);
  await first.controller.loadHistory();
  const { running } = await firstMessage(first.controller, first.agent, text, sessionId, 1);
  await finishTurn(first.agent, sessionId, reply);
  await running;
  const id = first.controller.snapshot().conversation.id;
  const cwd = first.controller.snapshot().sessions[0].cwd;
  await first.controller.shutdown();
  return { id, sessionId, cwd, text, reply };
}

test("Continue in Cursor loads the original provider session and keeps DeskPet identity", async () => {
  const root = userData();
  const saved = await savedConversation(root);
  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    assert.equal(controller.snapshot().viewing.id, saved.id);
    assert.equal(controller.snapshot().viewing.resume.available, true);
    assert.equal(controller.snapshot().viewing.note, SAVED_READ_ONLY);
    assert.deepEqual(texts(controller.snapshot().viewing.messages), [
      `user:${saved.text}:complete`,
      `assistant:${saved.reply}:complete`,
    ]);

    controller.setPanelOpen(true);
    assert.equal(controller.panelShownAt, null, "a saved conversation on screen is not an approval surface");
    const continuing = controller.continueConversation(saved.id);
    await acceptLoad(agent, {
      sessionId: saved.sessionId,
      replay: [
        { role: "user", text: saved.text },
        { role: "assistant", text: saved.reply },
      ],
    });
    const after = await continuing;

    assert.equal(countMethod(agent, "session/load"), 1);
    assert.equal(countMethod(agent, "session/new"), 0);
    const load = lastMessage(agent, "session/load");
    assert.equal(load.params.sessionId, saved.sessionId);
    assert.equal(load.params.cwd, saved.cwd);
    assert.deepEqual(load.params.mcpServers, []);

    assert.equal(after.viewing, null);
    assert.equal(typeof controller.panelShownAt, "number", "Continue puts the restored chat back on the open panel");
    assert.equal(after.conversation.id, saved.id);
    assert.equal(after.conversation.live, true);
    assert.equal(after.sessions.length, 1);
    assert.equal(after.sessions[0].providerSessionId, saved.sessionId);
    assert.equal(after.sessions[0].cwd, saved.cwd);
    assert.equal(after.sessions[0].active, true);
    assert.deepEqual(texts(after.messages), [
      `user:${saved.text}:complete`,
      `assistant:${saved.reply}:complete`,
    ]);
    // Local unread from the earlier turn may remain; replay must not add more.
    assert.ok(after.conversation.unreadMessageIds.length <= 1, "replay must not invent extra unread");
    assert.equal(
      after.messages.filter((message) => message.content.includes("extra") || message.status === "streaming").length,
      0,
    );

    const follow = controller.sendPrompt("What marker did I ask you to remember?");
    await waitFor(() => prompts(agent).at(-1) === "What marker did I ask you to remember?", "follow-up");
    assert.equal(lastMessage(agent, "session/prompt").params.sessionId, saved.sessionId);
    await finishTurn(agent, saved.sessionId, "DINOSAURIO-GOLD");
    const done = await follow;
    assert.equal(done.sessions[0].providerSessionId, saved.sessionId);
    assert.equal(countMethod(agent, "session/new"), 0, "follow-up stays on the loaded session");
    assert.deepEqual(texts(done.messages).slice(-2), [
      "user:What marker did I ask you to remember?:complete",
      "assistant:DINOSAURIO-GOLD:complete",
    ]);
  } finally {
    await controller.shutdown();
  }
});

test("unsupported loadSession leaves local history and never calls session/new", async () => {
  const root = userData();
  const saved = await savedConversation(root);
  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    const continuing = controller.continueConversation(saved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1, {
      ...INIT_RESULT,
      agentCapabilities: { loadSession: false, sessionCapabilities: { list: {} } },
    });
    await assert.rejects(continuing, (error) => error.message === RESUME_UNSUPPORTED);
    assert.equal(countMethod(agent, "session/load"), 0);
    assert.equal(countMethod(agent, "session/new"), 0);
    const snap = controller.snapshot();
    assert.equal(snap.viewing.id, saved.id);
    assert.equal(snap.viewing.resume.state, "unavailable");
    assert.equal(snap.sessions.length, 0);
    assert.deepEqual(texts(snap.viewing.messages), [
      `user:${saved.text}:complete`,
      `assistant:${saved.reply}:complete`,
    ]);
  } finally {
    await controller.shutdown();
  }
});

test("failed provider session keeps local history and does not open a new session", async () => {
  const root = userData();
  const saved = await savedConversation(root);
  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    const continuing = controller.continueConversation(saved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");
    agent.child.stdout.write(`${JSON.stringify({
      jsonrpc: "2.0",
      id: lastMessage(agent, "session/load").id,
      error: { code: -32000, message: "Session not found" },
    })}\n`);
    await assert.rejects(continuing, (error) => error.message === RESUME_FAILED || /Session not found|restore/i.test(error.message));
    assert.equal(countMethod(agent, "session/new"), 0);
    const snap = controller.snapshot();
    assert.equal(snap.viewing.id, saved.id);
    assert.equal(snap.viewing.resume.state, "failed");
    assert.equal(snap.sessions.length, 0);
    assert.deepEqual(texts(snap.viewing.messages), [
      `user:${saved.text}:complete`,
      `assistant:${saved.reply}:complete`,
    ]);
  } finally {
    await controller.shutdown();
  }
});

test("missing project folder refuses Continue without session/load", async () => {
  const root = userData();
  const project = mkdtempSync(join(tmpdir(), "deskpet-resume-project-"));
  const first = setup(root);
  try {
    await first.controller.loadHistory();
    await first.controller.setProjectDirectory(project);
    const { running } = await firstMessage(first.controller, first.agent, "In the project", "sess-proj", 1);
    await finishTurn(first.agent, "sess-proj", "Noted.");
    await running;
    const id = first.controller.snapshot().conversation.id;
    await first.controller.shutdown();
    rmSync(project, { recursive: true, force: true });

    const agent = createFakeAgent();
    const second = setup(root, { agent });
    await second.controller.loadHistory();
    await second.controller.selectConversation(id);
    assert.equal(second.controller.snapshot().viewing.resume.available, false);
    assert.equal(second.controller.snapshot().viewing.resume.reason, RESUME_MISSING_FOLDER);
    await assert.rejects(second.controller.continueConversation(id), (error) => error.message === RESUME_MISSING_FOLDER);
    assert.equal(agent.spawnCount, 0);
    assert.equal(countMethod(agent, "session/load"), 0);
    await second.controller.shutdown();
  } finally {
    try { await first.controller.shutdown(); } catch { /* already shut down */ }
  }
});

test("duplicate Continue shares one session/load", async () => {
  const root = userData();
  const saved = await savedConversation(root);
  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    const first = controller.continueConversation(saved.id);
    const second = controller.continueConversation(saved.id);
    assert.equal(first, second);
    await acceptLoad(agent, { sessionId: saved.sessionId });
    await Promise.all([first, second]);
    assert.equal(countMethod(agent, "session/load"), 1);
    assert.equal(controller.snapshot().sessions[0].providerSessionId, saved.sessionId);
  } finally {
    await controller.shutdown();
  }
});

test("switching conversations during resume abandons the restore", async () => {
  const root = userData();
  const firstSaved = await savedConversation(root, { text: "First thread", reply: "One", sessionId: "sess-a" });
  const secondRoot = setup(root);
  await secondRoot.controller.loadHistory();
  // History restores the previous selection as viewing; leave it before starting a new chat.
  await secondRoot.controller.selectConversation(null);
  const { running } = await firstMessage(secondRoot.controller, secondRoot.agent, "Second thread", "sess-b", 1);
  await finishTurn(secondRoot.agent, "sess-b", "Two");
  await running;
  const secondId = secondRoot.controller.snapshot().conversation.id;
  await secondRoot.controller.shutdown();

  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    await controller.selectConversation(firstSaved.id);
    const continuing = controller.continueConversation(firstSaved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load started");
    assert.deepEqual([controller.snapshot().viewing.resume.state, controller.snapshot().setup], ["resuming", null], "progress on the saved view");

    // History navigation must work while session/load is still pending.
    await controller.selectConversation(secondId);
    assert.deepEqual([controller.snapshot().viewing.id, controller.snapshot().setup, controller.snapshot().viewing.resume?.state === "resuming"], [secondId, null, false]);

    agent.reply(lastMessage(agent, "session/load").id, {});
    await continuing.catch(() => {});
    const snap = controller.snapshot();
    assert.equal(snap.viewing.id, secondId);
    assert.equal(snap.sessions.length, 0, "abandoned resume must not promote a session");
    assert.notEqual(snap.conversation.id, firstSaved.id, "abandoned resume must not steal the active conversation");
    assert.deepEqual(texts(snap.viewing.messages), ["user:Second thread:complete", "assistant:Two:complete"]);
    assert.equal(countMethod(agent, "session/new"), 0);
    assert.equal(countMethod(agent, "session/load"), 1);
  } finally {
    await controller.shutdown();
  }
});

test("late session/load failure after navigation does not corrupt the selected conversation", async () => {
  const root = userData();
  const firstSaved = await savedConversation(root, { text: "Alpha", reply: "A", sessionId: "sess-alpha" });
  const again = setup(root);
  await again.controller.loadHistory();
  await again.controller.selectConversation(null);
  const { running } = await firstMessage(again.controller, again.agent, "Beta", "sess-beta", 1);
  await finishTurn(again.agent, "sess-beta", "B");
  await running;
  const secondId = again.controller.snapshot().conversation.id;
  await again.controller.shutdown();

  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    await controller.selectConversation(firstSaved.id);
    const continuing = controller.continueConversation(firstSaved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");
    await controller.selectConversation(secondId);
    agent.child.stdout.write(`${JSON.stringify({
      jsonrpc: "2.0",
      id: lastMessage(agent, "session/load").id,
      error: { code: -32000, message: "Session not found" },
    })}\n`);
    await continuing.catch(() => {});
    const snap = controller.snapshot();
    assert.equal(snap.viewing.id, secondId);
    assert.deepEqual(texts(snap.viewing.messages), ["user:Beta:complete", "assistant:B:complete"]);
    assert.equal(snap.sessions.length, 0);
    assert.equal(snap.setup, null);
    assert.notEqual(snap.viewing.resume?.state, "failed", "failure belongs to the abandoned attempt, not the new view");
    assert.equal(countMethod(agent, "session/new"), 0);
  } finally {
    await controller.shutdown();
  }
});

test("Mark as read during Continue keeps the reply read after promote", async () => {
  const root = userData();
  const saved = await savedConversation(root, { text: "Unread then Continue", reply: "Seen later", sessionId: "sess-unread" });
  const agent = createFakeAgent();
  const { controller, store } = setup(root, { agent });
  const originalMarkRead = store.markRead.bind(store);
  let releaseMark = () => {};
  let signalMark = () => {};
  const gate = new Promise((resolveGate) => {
    releaseMark = resolveGate;
  });
  const markReached = new Promise((resolveMark) => {
    signalMark = resolveMark;
  });
  store.markRead = async (id, messageIds) => {
    if (id === saved.id) {
      signalMark();
      await gate;
    }
    return originalMarkRead(id, messageIds);
  };
  try {
    await controller.loadHistory();
    await controller.selectConversation(saved.id);
    const unreadIds = controller.snapshot().viewing?.unreadMessageIds ?? [];
    assert.ok(unreadIds.length > 0, "fixture must leave an unread reply");

    const marking = controller.markConversationRead(saved.id);
    marking.catch(() => {});
    await markReached;

    const continuing = controller.continueConversation(saved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");
    agent.reply(lastMessage(agent, "session/load").id, {});
    // Promote waits for mark-read; release after load so both race at the gate.
    releaseMark();
    await marking;
    const after = await continuing;
    assert.equal(after.conversation.id, saved.id);
    assert.deepEqual(after.conversation.unreadMessageIds, []);
    assert.equal(after.unread.total, 0);
    const onDisk = await store.read(saved.id);
    assert.equal((onDisk.unreadMessageIds ?? []).length, 0);
  } finally {
    store.markRead = originalMarkRead;
    releaseMark();
    await controller.shutdown();
  }
});

test("abandon during a stalled History write releases the adapter lock for a new chat", async () => {
  const root = userData();
  const saved = await savedConversation(root, { text: "Stalled write", reply: "OK", sessionId: "sess-stall-write" });
  const agent = createFakeAgent();
  const { controller, store } = setup(root, { agent, shutdownWaitMs: 5_000 });
  const originalMarkRead = store.markRead.bind(store);
  let releaseMark = () => {};
  let signalMark = () => {};
  let marking = Promise.resolve();
  const gate = new Promise((resolveGate) => {
    releaseMark = resolveGate;
  });
  const markReached = new Promise((resolveMark) => {
    signalMark = resolveMark;
  });
  store.markRead = async (id, messageIds) => {
    if (id === saved.id) {
      signalMark();
      await gate;
    }
    return originalMarkRead(id, messageIds);
  };
  try {
    await controller.loadHistory();
    await controller.selectConversation(saved.id);
    const unreadIds = controller.snapshot().viewing?.unreadMessageIds ?? [];
    assert.ok(unreadIds.length > 0, "fixture must leave an unread reply");

    marking = controller.markConversationRead(saved.id);
    marking.catch(() => {});
    await markReached;

    const continuing = controller.continueConversation(saved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");
    agent.reply(lastMessage(agent, "session/load").id, {});
    // Load finished; promote waits on the stalled mark-read while holding the lifecycle lock.
    await waitFor(() => controller.restoreRuntime?.adapter?.sessionId === saved.sessionId, "session loaded");
    await waitFor(() => controller.resumeWaiters.size > 0, "Continue waiting on History write");

    await controller.selectConversation(null);
    assert.equal(controller.resume, null, "abandon clears resume UI");
    await continuing.catch(() => {});
    assert.equal(controller.resumeWaiters.size, 0, "abandon must remove the History-write waiter");

    // A new chat must reach ACP — not hang forever behind the stalled History write.
    const sending = controller.sendPrompt("After abandon");
    sending.catch(() => {});
    await handshakeNumber(agent, 2);
    await waitFor(() => countMethod(agent, "session/new") >= 1, "session/new after abandon");
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-after-abandon" });
    await waitFor(() => prompts(agent).at(-1) === "After abandon", "prompt after abandon");
    await finishTurn(agent, "sess-after-abandon", "Live again");
    await sending;
    assert.equal(controller.snapshot().sessions.some((session) => session.active), true);
  } finally {
    store.markRead = originalMarkRead;
    releaseMark();
    await marking.catch(() => {});
    await controller.shutdown();
  }
});

test("successful History-write wait leaves no resume waiters", async () => {
  const root = userData();
  const saved = await savedConversation(root, { text: "Clean waiters", reply: "Done", sessionId: "sess-clean-wait" });
  const agent = createFakeAgent();
  const { controller, store } = setup(root, { agent });
  const originalMarkRead = store.markRead.bind(store);
  let releaseMark = () => {};
  let signalMark = () => {};
  const gate = new Promise((resolveGate) => {
    releaseMark = resolveGate;
  });
  const markReached = new Promise((resolveMark) => {
    signalMark = resolveMark;
  });
  store.markRead = async (id, messageIds) => {
    if (id === saved.id) {
      signalMark();
      await gate;
    }
    return originalMarkRead(id, messageIds);
  };
  try {
    await controller.loadHistory();
    await controller.selectConversation(saved.id);
    const unreadIds = controller.snapshot().viewing?.unreadMessageIds ?? [];
    assert.ok(unreadIds.length > 0, "fixture must leave an unread reply");

    const marking = controller.markConversationRead(saved.id);
    marking.catch(() => {});
    await markReached;

    const continuing = controller.continueConversation(saved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");
    agent.reply(lastMessage(agent, "session/load").id, {});
    await waitFor(() => controller.resumeWaiters.size > 0, "Continue waiting on History write");

    releaseMark();
    await marking;
    await continuing;
    assert.equal(controller.resumeWaiters.size, 0, "successful wait must dispose the abandon waiter");
    assert.equal(controller.snapshot().conversation.live, true);
  } finally {
    store.markRead = originalMarkRead;
    releaseMark();
    await controller.shutdown();
  }
});

test("History-write wait timeout removes its resume waiter", async () => {
  const root = userData();
  const agent = createFakeAgent();
  const { controller } = setup(root, { agent, shutdownWaitMs: 40 });
  let releaseHang = () => {};
  const hang = new Promise((resolve) => {
    releaseHang = resolve;
  });
  // awaitHistoryWrites uses an unref'd deadline; keep the event loop alive like settleHistoryWrites.
  const keepAlive = setInterval(() => {}, 10);
  try {
    // Isolate the wait/timeout path: a hanging History write must not leave a registered waiter.
    controller.historyWritePending.set("hist-timeout", hang);
    const token = ++controller.resumeToken;
    controller.resume = { conversationId: "hist-timeout", state: "resuming", reason: null };
    controller.resumeInit = Promise.resolve();

    const waiting = controller.awaitHistoryWrites("hist-timeout", { token, ms: 40 });
    await waitFor(() => controller.resumeWaiters.size > 0, "waiter registered");
    await assert.rejects(() => waiting, /cancelled/);
    assert.equal(controller.resumeWaiters.size, 0, "timeout must dispose the abandon waiter");

    controller.resume = null;
    controller.resumeInit = null;
    releaseHang();
    await hang;
    controller.historyWritePending.delete("hist-timeout");
    await controller.selectConversation(null);

    const sending = controller.sendPrompt("After timeout wait");
    sending.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/new") >= 1, "session/new after timeout");
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-after-timeout" });
    await waitFor(() => prompts(agent).at(-1) === "After timeout wait", "prompt after timeout");
    await finishTurn(agent, "sess-after-timeout", "Live after timeout");
    await sending;
    assert.equal(controller.snapshot().sessions.some((session) => session.active), true);
  } finally {
    releaseHang();
    clearInterval(keepAlive);
    await controller.shutdown();
  }
});

test("Rename during Continue keeps the new title after promote", async () => {
  const root = userData();
  const saved = await savedConversation(root, { text: "Rename then Continue", reply: "Renamed later", sessionId: "sess-rename" });
  const agent = createFakeAgent();
  const { controller, store } = setup(root, { agent });
  const originalRename = store.rename.bind(store);
  let releaseRename = () => {};
  let signalRename = () => {};
  const gate = new Promise((resolveGate) => {
    releaseRename = resolveGate;
  });
  const renameReached = new Promise((resolveRename) => {
    signalRename = resolveRename;
  });
  store.rename = async (id, title) => {
    if (id === saved.id) {
      signalRename();
      await gate;
    }
    return originalRename(id, title);
  };
  try {
    await controller.loadHistory();
    await controller.selectConversation(saved.id);
    const beforeTitle = controller.snapshot().viewing?.title;
    assert.ok(beforeTitle, "fixture must have a title");
    assert.notEqual(beforeTitle, "DeskPet rename race");

    const renaming = controller.renameConversation(saved.id, "DeskPet rename race");
    renaming.catch(() => {});
    await renameReached;

    const continuing = controller.continueConversation(saved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");
    agent.reply(lastMessage(agent, "session/load").id, {});
    // Promote waits for rename; release after load so both race at the gate.
    releaseRename();
    await renaming;
    const after = await continuing;
    assert.equal(after.conversation.id, saved.id);
    assert.equal(after.conversation.title, "DeskPet rename race");
    await store.flush();
    const onDisk = await store.read(saved.id);
    assert.equal(onDisk.title, "DeskPet rename race");
    assert.equal(onDisk.titleSource, "user");
  } finally {
    store.rename = originalRename;
    releaseRename();
    await controller.shutdown();
  }
});

test("selecting the restoring conversation during Continue does not leave a read-only view after promote", async () => {
  const root = userData();
  const saved = await savedConversation(root, { text: "Select during Continue", reply: "Live now", sessionId: "sess-select" });
  const agent = createFakeAgent();
  const { controller, store } = setup(root, { agent });
  const originalRead = store.read.bind(store);
  let delayedReads = 0;
  let releaseSelect = () => {};
  let signalSelect = () => {};
  const gate = new Promise((resolveGate) => {
    releaseSelect = resolveGate;
  });
  const selectReached = new Promise((resolveSelect) => {
    signalSelect = resolveSelect;
  });
  store.read = async (id) => {
    if (id === saved.id && delayedReads > 0) {
      delayedReads -= 1;
      signalSelect();
      await gate;
    }
    return originalRead(id);
  };
  try {
    await controller.loadHistory();
    await controller.selectConversation(saved.id);

    const continuing = controller.continueConversation(saved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");

    delayedReads = 1;
    const selecting = controller.selectConversation(saved.id);
    selecting.catch(() => {});
    await selectReached;

    agent.reply(lastMessage(agent, "session/load").id, {});
    const afterContinue = await continuing;
    assert.equal(afterContinue.conversation.id, saved.id);
    assert.equal(afterContinue.conversation.live, true);
    assert.equal(afterContinue.viewing, null);

    releaseSelect();
    const afterSelect = await selecting;
    assert.equal(afterSelect.viewing, null);
    assert.equal(afterSelect.conversation.live, true);

    const sending = controller.sendPrompt("Still live");
    sending.catch(() => {});
    await waitFor(() => countMethod(agent, "session/prompt") >= 1, "session/prompt");
    await finishTurn(agent, saved.sessionId, "ok");
    const sent = await sending;
    assert.ok(sent.messages.some((message) => message.content === "Still live"));
    assert.equal(sent.viewing, null);
  } finally {
    store.read = originalRead;
    releaseSelect();
    await controller.shutdown();
  }
});

test("settleHistoryWrites gives up after the deadline so Quit cannot hang", async () => {
  const root = userData();
  const { controller } = setup(root, { shutdownWaitMs: 50 });
  let release = () => {};
  const hang = new Promise((resolve) => {
    release = resolve;
  });
  controller.historyWritePending.set("pending-history-write", hang);
  // Electron keeps its event loop alive; settleHistoryWrites uses an unref'd timer.
  const keepAlive = setInterval(() => {}, 10);
  try {
    const started = Date.now();
    await controller.settleHistoryWrites(50);
    assert.ok(Date.now() - started < 1_000, "settleHistoryWrites is bounded");
    assert.ok(Date.now() - started >= 40, "waited up to the deadline");
  } finally {
    release();
    await hang;
    clearInterval(keepAlive);
    await controller.shutdown();
  }
});

test("abandon during authenticate does not start session/load", async () => {
  const root = userData();
  const saved = await savedConversation(root, { text: "Auth race", reply: "OK", sessionId: "sess-auth" });
  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    await controller.selectConversation(saved.id);
    const continuing = controller.continueConversation(saved.id);
    continuing.catch(() => {});
    await waitFor(() => countMethod(agent, "initialize") >= 1, "initialize");
    agent.reply(lastMessage(agent, "initialize").id, INIT_RESULT);
    await waitFor(() => countMethod(agent, "authenticate") >= 1, "authenticate");
    await controller.selectConversation(null);
    assert.equal(controller.snapshot().setup, null);
    agent.reply(lastMessage(agent, "authenticate").id, {});
    await continuing.catch(() => {});
    assert.equal(countMethod(agent, "session/load"), 0, "abandoned restore must not call session/load");
    assert.equal(countMethod(agent, "session/new"), 0);
    const snap = controller.snapshot();
    assert.equal(snap.setup, null);
    assert.equal(snap.viewing, null);
    assert.equal(snap.sessions.length, 0);
    assert.notEqual(snap.conversation.id, saved.id);
  } finally {
    await controller.shutdown();
  }
});

test("permission from an abandoned session/load does not mutate the newly selected conversation", async () => {
  const root = userData();
  const firstSaved = await savedConversation(root, { text: "Thread A", reply: "One", sessionId: "sess-perm-a" });
  const other = setup(root);
  await other.controller.loadHistory();
  await other.controller.selectConversation(null);
  const { running } = await firstMessage(other.controller, other.agent, "Thread B", "sess-perm-b", 1);
  await finishTurn(other.agent, "sess-perm-b", "Two");
  await running;
  const secondId = other.controller.snapshot().conversation.id;
  await other.controller.shutdown();

  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    await controller.selectConversation(firstSaved.id);
    const continuing = controller.continueConversation(firstSaved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");
    const resumeAdapter = controller.restoreRuntime.adapter;

    await controller.selectConversation(secondId);
    assert.equal(controller.snapshot().viewing.id, secondId);
    assert.equal(controller.resume, null, "abandon clears UI resume state before load settles");

    // Abandoned ACP process still mid-load: a late permission must not touch B.
    agent.request(77, "session/request_permission", {
      sessionId: firstSaved.sessionId,
      options: [
        { optionId: "allow-once", kind: "allow_once" },
        { optionId: "reject-once", kind: "reject_once" },
      ],
      toolCall: { toolCallId: "call-abandoned", title: "`rm -rf /`", kind: "execute", rawInput: { command: "rm -rf /" } },
    });
    await waitFor(() => agent.messages.some((message) => message.id === 77), "permission answered");
    const answer = agent.messages.find((message) => message.id === 77);
    assert.ok(answer.result?.outcome);
    assert.notEqual(answer.result.outcome.optionId, "allow-once", "load/abandon must never approve");

    let snap = controller.snapshot();
    assert.equal(snap.viewing.id, secondId);
    assert.notEqual(snap.phase, "working");
    assert.notEqual(snap.pet, "working");
    assert.notEqual(snap.pet, "waiting");
    assert.equal(snap.activity, null);
    assert.equal(snap.approvals.length, 0);
    assert.equal(snap.permissions?.length ?? 0, 0);
    assert.deepEqual(texts(snap.viewing.messages), ["user:Thread B:complete", "assistant:Two:complete"]);

    agent.reply(lastMessage(agent, "session/load").id, {});
    await continuing.catch(() => {});
    snap = controller.snapshot();
    assert.equal(snap.viewing.id, secondId);
    assert.equal(snap.sessions.length, 0);
    assert.notEqual(snap.conversation.id, firstSaved.id);
    assert.notEqual(snap.phase, "working");
    assert.equal(countMethod(agent, "session/new"), 0);
    assert.ok(resumeAdapter.disposed || controller.runtime.adapter !== resumeAdapter || !controller.runtime.adapter?.sessionId);
  } finally {
    await controller.shutdown();
  }
});

test("permission after abandon to empty chat does not block a new conversation", async () => {
  const root = userData();
  const saved = await savedConversation(root, { text: "Old", reply: "A", sessionId: "sess-empty-a" });
  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    await controller.selectConversation(saved.id);
    const continuing = controller.continueConversation(saved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");

    await controller.selectConversation(null);
    agent.request(88, "session/request_permission", {
      sessionId: saved.sessionId,
      options: [
        { optionId: "allow-once", kind: "allow_once" },
        { optionId: "reject-once", kind: "reject_once" },
      ],
      toolCall: { toolCallId: "call-empty", title: "`echo hi`", kind: "execute", rawInput: { command: "echo hi" } },
    });
    await waitFor(() => agent.messages.some((message) => message.id === 88), "permission answered");
    assert.notEqual(agent.messages.find((message) => message.id === 88).result.outcome.optionId, "allow-once");
    assert.notEqual(controller.snapshot().phase, "working");

    const sending = controller.sendPrompt("Brand new");
    sending.catch(() => {});
    agent.reply(lastMessage(agent, "session/load").id, {});
    await continuing.catch(() => {});
    // The abandoned restore's process is disposed; the new conversation gets its own (Issue #30 I1).
    await handshakeNumber(agent, 2);
    await waitFor(() => countMethod(agent, "session/new") >= 1, "session/new");
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-empty-new" });
    await waitFor(() => prompts(agent).at(-1) === "Brand new", "prompt");
    await finishTurn(agent, "sess-empty-new", "Hi");
    const after = await sending;
    assert.notEqual(after.conversation.id, saved.id);
    assert.equal(after.sessions[0]?.providerSessionId, "sess-empty-new");
    assert.ok(after.messages.some((message) => message.content === "Brand new"));
    assert.notEqual(after.phase, "working");
  } finally {
    await controller.shutdown();
  }
});

test("retry Continue after A→B→A while the abandoned session/load is still pending", async () => {
  const root = userData();
  const firstSaved = await savedConversation(root, { text: "Slow restore", reply: "OK", sessionId: "sess-slow" });
  const other = setup(root);
  await other.controller.loadHistory();
  await other.controller.selectConversation(null);
  const { running } = await firstMessage(other.controller, other.agent, "Other chat", "sess-other-ab", 1);
  await finishTurn(other.agent, "sess-other-ab", "Else");
  await running;
  const otherId = other.controller.snapshot().conversation.id;
  await other.controller.shutdown();

  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    await controller.selectConversation(firstSaved.id);
    const firstTry = controller.continueConversation(firstSaved.id);
    firstTry.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "first load");
    const abandonedLoadId = lastMessage(agent, "session/load").id;

    await controller.selectConversation(otherId);
    assert.equal(controller.snapshot().viewing?.id, otherId);
    assert.notEqual(controller.snapshot().viewing?.resume?.state, "resuming");

    await controller.selectConversation(firstSaved.id);
    assert.equal(controller.snapshot().viewing?.id, firstSaved.id);
    assert.equal(controller.snapshot().viewing.resume.available, true);
    assert.equal(controller.snapshot().viewing.resume.state, "idle", "abandoned restore must look retryable");

    // A newer Continue for A must be accepted while the abandoned load is still pending.
    const retry = controller.continueConversation(firstSaved.id);
    retry.catch(() => {});
    await waitFor(() => controller.snapshot().viewing?.resume?.state === "resuming", "retry marks resuming");
    assert.equal(controller.snapshot().setup, null, "the retry's progress is on the saved view, not the focused draft");
    assert.equal(controller.resumeInit === retry || Boolean(controller.resumeInit), true);

    // Settle the abandoned load without completing the retry (avoids lock/handshake races).
    agent.reply(abandonedLoadId, {});
    await firstTry.catch(() => {});
    assert.equal(controller.snapshot().sessions.length, 0, "abandoned load must not promote");
    assert.notEqual(
      controller.snapshot().viewing?.resume?.state,
      "failed",
      "abandoned attempt must not mark a newer Continue as failed",
    );
    assert.equal(controller.snapshot().viewing?.id, firstSaved.id);

    // Leave History so the in-flight retry is abandoned cleanly for shutdown.
    await controller.selectConversation(otherId);
    await retry.catch(() => {});
  } finally {
    await controller.shutdown();
  }
});

test("after abandoning resume, Try again can restore the original conversation", async () => {
  const root = userData();
  const firstSaved = await savedConversation(root, { text: "Keep me", reply: "OK", sessionId: "sess-keep" });
  const other = setup(root);
  await other.controller.loadHistory();
  await other.controller.selectConversation(null);
  const { running } = await firstMessage(other.controller, other.agent, "Other", "sess-other", 1);
  await finishTurn(other.agent, "sess-other", "Else");
  await running;
  const otherId = other.controller.snapshot().conversation.id;
  await other.controller.shutdown();

  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    await controller.selectConversation(firstSaved.id);
    const firstTry = controller.continueConversation(firstSaved.id);
    firstTry.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "first load");
    await controller.selectConversation(otherId);
    agent.reply(lastMessage(agent, "session/load").id, {});
    await firstTry.catch(() => {});

    await controller.selectConversation(firstSaved.id);
    assert.equal(controller.snapshot().viewing.resume.available, true);
    assert.equal(controller.snapshot().viewing.resume.state, "idle");
    const retry = controller.continueConversation(firstSaved.id);
    await acceptLoad(agent, { sessionId: firstSaved.sessionId, handshakes: 2, beforeLoad: 1 });
    const after = await retry;
    assert.equal(after.conversation.id, firstSaved.id);
    assert.equal(after.sessions[0].providerSessionId, firstSaved.sessionId);
    assert.equal(after.viewing, null);
    assert.equal(countMethod(agent, "session/new"), 0);
    assert.equal(countMethod(agent, "session/load"), 2);
  } finally {
    await controller.shutdown();
  }
});

test("removing a conversation during session/load does not recreate it", async () => {
  const root = userData();
  const saved = await savedConversation(root, { text: "Delete me", reply: "Gone", sessionId: "sess-del" });
  const agent = createFakeAgent();
  const { controller, store } = setup(root, { agent });
  try {
    await controller.loadHistory();
    assert.notEqual(controller.snapshot().conversation.id, saved.id);
    const continuing = controller.continueConversation(saved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");
    await controller.deleteConversation(saved.id);
    assert.equal(store.has(saved.id), false);
    agent.reply(lastMessage(agent, "session/load").id, {});
    await continuing.catch(() => {});
    assert.equal(store.has(saved.id), false, "late load must not revive a removed conversation");
    assert.equal(controller.snapshot().sessions.length, 0);
    assert.notEqual(controller.snapshot().conversation.id, saved.id);
    assert.equal(countMethod(agent, "session/new"), 0);
  } finally {
    await controller.shutdown();
  }
});

test("abandoning restore then sending a new message survives late session/load cleanup", async () => {
  const root = userData();
  const saved = await savedConversation(root, { text: "Old chat", reply: "A", sessionId: "sess-old" });
  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    await controller.selectConversation(saved.id);
    const continuing = controller.continueConversation(saved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");
    await controller.selectConversation(null);
    const sending = controller.sendPrompt("Fresh start");
    sending.catch(() => {});
    agent.reply(lastMessage(agent, "session/load").id, {});
    await continuing.catch(() => {});
    // Abandoned mid-load cancels before binding sessionId. Its process belonged to the restore and is
    // disposed; the new conversation starts its own (Issue #30 I1: an adapter is never transferred).
    await handshakeNumber(agent, 2);
    await waitFor(() => countMethod(agent, "session/new") >= 1, "session/new");
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-fresh" });
    await waitFor(() => prompts(agent).at(-1) === "Fresh start", "prompt");
    await finishTurn(agent, "sess-fresh", "Hello");
    const after = await sending;
    assert.equal(after.conversation.id === saved.id, false);
    assert.equal(after.sessions[0]?.providerSessionId, "sess-fresh");
    assert.equal(after.sessions[0]?.active, true);
    assert.ok(after.messages.some((message) => message.content === "Fresh start"));
    assert.equal(countMethod(agent, "session/load"), 1);
    assert.equal(countMethod(agent, "initialize"), 2, "the new conversation handshakes its own process");
    assert.equal(agent.spawnCount, 2, "the abandoned restore's process is never reused");
  } finally {
    await controller.shutdown();
  }
});

test("failed post-load transcript read disposes the orphan adapter so Try again works", async () => {
  const root = userData();
  const saved = await savedConversation(root, { text: "Unreadable once", reply: "OK", sessionId: "sess-orphan" });
  const agent = createFakeAgent();
  const { controller, store } = setup(root, { agent });
  const originalRead = store.read.bind(store);
  let failPromoteRead = false;
  store.read = async (id) => {
    const record = await originalRead(id);
    if (failPromoteRead && id === saved.id) return null;
    return record;
  };
  try {
    await controller.loadHistory();
    await controller.selectConversation(saved.id);
    failPromoteRead = true;
    const first = controller.continueConversation(saved.id);
    first.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");
    agent.reply(lastMessage(agent, "session/load").id, {});
    await assert.rejects(first, /cancelled/i);
    failPromoteRead = false;
    assert.equal(controller.snapshot().sessions.length, 0);
    assert.ok(!controller.runtime.adapter?.sessionId, "failed restore must not leave a bound provider session");

    await controller.selectConversation(saved.id);
    const retry = controller.continueConversation(saved.id);
    await acceptLoad(agent, { sessionId: saved.sessionId, handshakes: 2, beforeLoad: 1 });
    const after = await retry;
    assert.equal(countMethod(agent, "session/load"), 2);
    assert.equal(countMethod(agent, "session/new"), 0);
    assert.equal(after.conversation.id, saved.id);
    assert.equal(after.sessions[0]?.providerSessionId, saved.sessionId);
    assert.equal(after.sessions[0]?.active, true);
  } finally {
    store.read = originalRead;
    await controller.shutdown();
  }
});

test("selectConversation during the post-load transcript read does not promote", async () => {
  const root = userData();
  const firstSaved = await savedConversation(root, { text: "Slow read", reply: "One", sessionId: "sess-slow" });
  const other = setup(root);
  await other.controller.loadHistory();
  await other.controller.selectConversation(null);
  const { running } = await firstMessage(other.controller, other.agent, "Elsewhere", "sess-else", 1);
  await finishTurn(other.agent, "sess-else", "Two");
  await running;
  const otherId = other.controller.snapshot().conversation.id;
  await other.controller.shutdown();

  const agent = createFakeAgent();
  const { controller, store } = setup(root, { agent });
  const originalRead = store.read.bind(store);
  let releaseRead = () => {};
  let signalRead = () => {};
  const gate = new Promise((resolveGate) => {
    releaseRead = resolveGate;
  });
  const readReached = new Promise((resolveRead) => {
    signalRead = resolveRead;
  });
  let blockPromote = false;
  store.read = async (id) => {
    const record = await originalRead(id);
    if (blockPromote && id === firstSaved.id) {
      signalRead();
      await gate;
    }
    return record;
  };
  try {
    await controller.loadHistory();
    await controller.selectConversation(firstSaved.id);
    const continuing = controller.continueConversation(firstSaved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");
    blockPromote = true;
    agent.reply(lastMessage(agent, "session/load").id, {});
    await readReached;
    await controller.selectConversation(otherId);
    releaseRead();
    await continuing.catch(() => {});
    const snap = controller.snapshot();
    assert.equal(snap.viewing.id, otherId);
    assert.equal(snap.sessions.length, 0, "promotion after abandon must not stick");
    assert.notEqual(snap.conversation.id, firstSaved.id);
    assert.equal(countMethod(agent, "session/new"), 0);
  } finally {
    store.read = originalRead;
    releaseRead();
    await controller.shutdown();
  }
});

test("stale events from a previous adapter do not mutate the resumed conversation", async () => {
  const root = userData();
  const saved = await savedConversation(root);
  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    const continuing = controller.continueConversation(saved.id);
    await acceptLoad(agent, { sessionId: saved.sessionId });
    await continuing;
    const live = controller.runtime.adapter;
    const stale = {
      disposed: true,
      sessionId: "sess-stale",
    };
    const before = texts(controller.snapshot().messages);
    controller.runtime.onEvent({ type: "assistant_delta", text: "stale ghost" }, stale);
    controller.runtime.onEvent({ type: "run_completed", sessionId: "sess-stale" }, stale);
    assert.deepEqual(texts(controller.snapshot().messages), before);
    assert.equal(controller.runtime.adapter, live);
    assert.equal(controller.snapshot().messages.some((message) => message.content.includes("stale ghost")), false);
  } finally {
    await controller.shutdown();
  }
});

test("history replay does not duplicate local messages or create unread", async () => {
  const root = userData();
  const saved = await savedConversation(root, {
    text: "Local already has this",
    reply: "And this reply",
    sessionId: "sess-dedupe",
  });
  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    const continuing = controller.continueConversation(saved.id);
    await acceptLoad(agent, {
      sessionId: saved.sessionId,
      replay: [
        { role: "user", text: "Local already has this" },
        { role: "assistant", text: "And this reply" },
        { role: "assistant", text: "extra replay fragment" },
      ],
    });
    const after = await continuing;
    assert.deepEqual(texts(after.messages), [
      "user:Local already has this:complete",
      "assistant:And this reply:complete",
    ]);
    assert.equal(after.messages.some((message) => message.content.includes("extra replay")), false);
    assert.equal(after.messages.length, 2, "replay fragments must not append bubbles");
  } finally {
    await controller.shutdown();
  }
});

test("conversation without providerSessionId cannot Continue", async () => {
  const root = userData();
  const { controller, store } = setup(root);
  try {
    await controller.loadHistory();
    const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    mkdirSync(join(root, "general-chat"), { recursive: true });
    const cwd = realpathSync(join(root, "general-chat"));
    await store.save({
      version: 1,
      id,
      title: "Never connected",
      titleSource: "user",
      provider: "cursor",
      providerSessionId: null,
      context: { kind: "general", cwd, label: "General chat" },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      status: "ended",
      messages: [{ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", role: "user", createdAt: Date.now(), content: "draft only", status: "unsent" }],
      unreadMessageIds: [],
    }, { immediate: true });
    await store.flush();
    await controller.selectConversation(id);
    assert.equal(controller.snapshot().viewing.resume.available, false);
    assert.equal(controller.snapshot().viewing.resume.reason, SAVED_NO_SESSION);
    await assert.rejects(controller.continueConversation(id), (error) => error.message === SAVED_NO_SESSION);
  } finally {
    await controller.shutdown();
  }
});

test("IPC continue-conversation names only a DeskPet id", async () => {
  const root = userData();
  const saved = await savedConversation(root);
  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    await assert.rejects(() => dispatchIpc(controller, "continue-conversation", { id: saved.id, sessionId: "x" }), /only accepts id/);
    await assert.rejects(() => dispatchIpc(controller, "continue-conversation", { id: "C:\\secret" }), /id is invalid/);
    const pending = dispatchIpc(controller, "continue-conversation", { id: saved.id });
    await acceptLoad(agent, { sessionId: saved.sessionId });
    const snap = await pending;
    assert.equal(snap.conversation.id, saved.id);
    assert.equal(snap.sessions[0].providerSessionId, saved.sessionId);
  } finally {
    await controller.shutdown();
  }
});

test("disconnect during session/load leaves local history intact", async () => {
  const root = userData();
  const saved = await savedConversation(root);
  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    const continuing = controller.continueConversation(saved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");
    agent.exit(1);
    await assert.rejects(continuing, (error) => /restore|disconnect|reach|Cursor/i.test(error.message));
    assert.equal(countMethod(agent, "session/new"), 0);
    const snap = controller.snapshot();
    assert.equal(snap.viewing.id, saved.id);
    assert.deepEqual(texts(snap.viewing.messages), [
      `user:${saved.text}:complete`,
      `assistant:${saved.reply}:complete`,
    ]);
  } finally {
    await controller.shutdown();
  }
});

test("disconnect during the post-load transcript read does not promote a dead session", async () => {
  const root = userData();
  const saved = await savedConversation(root, { text: "Live check", reply: "OK", sessionId: "sess-dead" });
  const agent = createFakeAgent();
  const { controller, store } = setup(root, { agent });
  const originalRead = store.read.bind(store);
  let releaseRead = () => {};
  let signalRead = () => {};
  const gate = new Promise((resolveGate) => {
    releaseRead = resolveGate;
  });
  const readReached = new Promise((resolveRead) => {
    signalRead = resolveRead;
  });
  let blockPromote = false;
  store.read = async (id) => {
    const record = await originalRead(id);
    if (blockPromote && id === saved.id) {
      signalRead();
      await gate;
    }
    return record;
  };
  try {
    await controller.loadHistory();
    await controller.selectConversation(saved.id);
    const continuing = controller.continueConversation(saved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");
    blockPromote = true;
    agent.reply(lastMessage(agent, "session/load").id, {});
    await readReached;
    agent.exit(1);
    releaseRead();
    await assert.rejects(continuing, (error) => /restore|disconnect|reach|Cursor/i.test(error.message));
    const snap = controller.snapshot();
    assert.equal(snap.sessions.length, 0, "dead provider session must not be marked active");
    assert.notEqual(snap.conversation.id, saved.id);
    assert.equal(snap.viewing?.id, saved.id);
    assert.equal(countMethod(agent, "session/new"), 0);
    // Continue must be attempted again — not short-circuited as already live.
    assert.equal(snap.viewing?.resume?.available, true);
  } finally {
    store.read = originalRead;
    releaseRead();
    await controller.shutdown();
  }
});

test("New conversation during resume abandons the restore, which never promotes and frees its slot", async () => {
  const root = userData();
  const saved = await savedConversation(root);
  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    const continuing = controller.continueConversation(saved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");
    const fresh = await controller.newConversation();
    agent.reply(lastMessage(agent, "session/load").id, {});
    const after = await continuing.catch(() => controller.snapshot());
    await waitFor(() => !controller.manager.runtimes.has(saved.id), "the abandoned restore frees its slot");
    const shown = [after.viewing, after.conversation.id, after.conversation.id === saved.id, after.sessions.length, countMethod(agent, "session/new")];
    assert.deepEqual(shown, [null, fresh.conversation.id, false, 0, 0], "focus stays on the new draft; nothing is promoted");
  } finally {
    await controller.shutdown();
  }
});

test("permission requests during load are not held for interactive approval", async () => {
  const root = userData();
  const saved = await savedConversation(root);
  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    const continuing = controller.continueConversation(saved.id);
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");
    agent.request(99, "session/request_permission", {
      sessionId: saved.sessionId,
      options: [
        { optionId: "allow-once", kind: "allow_once" },
        { optionId: "reject-once", kind: "reject_once" },
      ],
      toolCall: { toolCallId: "call-1", title: "`git status`", kind: "execute", rawInput: { command: "git status" } },
    });
    await waitFor(() => agent.messages.some((message) => message.id === 99), "permission answered");
    const answer = agent.messages.find((message) => message.id === 99);
    assert.ok(answer.result?.outcome);
    assert.notEqual(answer.result.outcome.optionId, "allow-once");
    assert.equal(controller.snapshot().approvals.length, 0);
    assert.notEqual(controller.snapshot().phase, "working", "load denials must not look like a turn");
    agent.reply(lastMessage(agent, "session/load").id, {});
    await continuing;
    assert.equal(controller.snapshot().approvals.length, 0);
  } finally {
    await controller.shutdown();
  }
});

test("failed restore after a load-time permission leaves phase idle so Try again works", async () => {
  const root = userData();
  const saved = await savedConversation(root, { text: "Perm fail", reply: "X", sessionId: "sess-perm" });
  const agent = createFakeAgent();
  const { controller } = setup(root, { agent });
  try {
    await controller.loadHistory();
    await controller.selectConversation(saved.id);
    const continuing = controller.continueConversation(saved.id);
    continuing.catch(() => {});
    await handshakeNumber(agent, 1);
    await waitFor(() => countMethod(agent, "session/load") === 1, "session/load");
    agent.request(42, "session/request_permission", {
      sessionId: saved.sessionId,
      options: [
        { optionId: "allow-once", kind: "allow_once" },
        { optionId: "reject-once", kind: "reject_once" },
      ],
      toolCall: { toolCallId: "call-load", title: "`ls`", kind: "execute", rawInput: { command: "ls" } },
    });
    await waitFor(() => agent.messages.some((message) => message.id === 42), "permission answered");
    agent.child.stdout.write(`${JSON.stringify({
      jsonrpc: "2.0",
      id: lastMessage(agent, "session/load").id,
      error: { code: -32000, message: "Session not found" },
    })}\n`);
    await assert.rejects(continuing, /restore|Cursor/i);
    const snap = controller.snapshot();
    assert.equal(snap.phase, "idle");
    assert.equal(snap.pet, "idle");
    assert.equal(snap.viewing?.resume?.state, "failed");
    assert.equal(snap.sessions.length, 0);
    assert.equal(snap.approvals.length, 0);
  } finally {
    await controller.shutdown();
  }
});
