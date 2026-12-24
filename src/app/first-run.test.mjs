import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DIAGNOSTIC, DeskPetController } from "./controller.mjs";
import { FIRST_RUN_FILE, FirstRunStore } from "./first-run-store.mjs";
import { createFakeAgent, countMethod, INIT_RESULT, lastMessage, prompts, waitFor } from "./fake-cursor-agent.mjs";
import { dispatchIpc } from "./ipc.mjs";
import { composerState, restoreDraft } from "../renderer/composer.mjs";
import { connectionNotice, panelStatus, sendOutcome, visibleError } from "../renderer/connection.mjs";
import { welcomeVisible } from "../renderer/first-run-help.mjs";

const TERMINAL_INIT = { ...INIT_RESULT, authMethods: [{ id: "cursor_login", name: "Cursor Login", type: "terminal" }] };

function userData() {
  return mkdtempSync(join(tmpdir(), "deskpet-first-run-app-"));
}

function make(agent, { dir = userData(), overrides = {} } = {}) {
  const file = join(dir, FIRST_RUN_FILE);
  const controller = new DeskPetController({
    timeoutMs: 1500,
    resolveLaunch: () => ({ command: "agent", args: ["acp"], note: "direct-binary" }),
    spawnImpl: () => agent.spawn(),
    generalChatDirectory: join(dir, "general-chat"),
    firstRunStore: new FirstRunStore({ file }),
    ...overrides,
  });
  return { controller, file, dir };
}

function respond(agent, id, body) {
  agent.child.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...body })}\n`);
}

/** Answers initialize (and authenticate) for the nth attempt. */
async function handshakeOnce(agent, { init = 1, auth = init, initResult = INIT_RESULT, authError = null, initError = null } = {}) {
  await waitFor(() => countMethod(agent, "initialize") >= init, "initialize");
  if (initError) return respond(agent, lastMessage(agent, "initialize").id, { error: initError });
  agent.reply(lastMessage(agent, "initialize").id, initResult);
  if (initResult === TERMINAL_INIT) return undefined;
  await waitFor(() => countMethod(agent, "authenticate") >= auth, "authenticate");
  if (authError) return respond(agent, lastMessage(agent, "authenticate").id, { error: authError });
  agent.reply(lastMessage(agent, "authenticate").id, {});
  return undefined;
}

async function finishTurn(agent, sessionId = "sess-1") {
  await waitFor(() => countMethod(agent, "session/new") >= 1, "session/new");
  agent.reply(lastMessage(agent, "session/new").id, { sessionId });
  await waitFor(() => countMethod(agent, "session/prompt") >= 1, "session/prompt");
  agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
}

/** The same `{ ok, error, unsent }` result the main process hands the renderer. */
async function ipcSend(controller, text) {
  try {
    if (!controller.snapshot().panelOpen) controller.setPanelOpen(true);
    const conversationId = controller.snapshot().conversation.id;
    await dispatchIpc(controller, "send-prompt", { conversationId, text });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error), unsent: error?.unsent === true };
  }
}

/** The panel's draft handling, driven by the real controller, IPC and renderer rules. */
function panelComposer(controller) {
  const state = { text: "", error: null };
  return {
    state,
    send() {
      const outgoing = state.text;
      if (!composerState(controller.snapshot(), outgoing).canSend) return Promise.resolve(null);
      state.text = "";
      state.error = null;
      return ipcSend(controller, outgoing).then((result) => {
        const outcome = sendOutcome(result);
        if (outcome.restore) state.text = restoreDraft(state.text, outgoing);
        if (outcome.error) state.error = outcome.error;
        return outcome;
      });
    },
  };
}

const userMessages = (snapshot) => snapshot.messages.filter((message) => message.role === "user").map((message) => message.content);

test("opening the panel starts nothing and shows the optional help only on a first run", async () => {
  const agent = createFakeAgent();
  const { controller } = make(agent);
  try {
    assert.equal(controller.snapshot().firstRun.helpDismissed, true, "hidden until the stored preference says otherwise");
    await controller.loadFirstRun();
    await dispatchIpc(controller, "set-panel-open", { open: true });
    const opened = await dispatchIpc(controller, "get-snapshot", undefined);
    assert.equal(opened.firstRun.helpDismissed, false);
    assert.equal(agent.spawnCount, 0);
    assert.equal(agent.messages.length, 0);
    assert.equal(opened.sessions.length, 0);
    assert.equal(opened.setup, null);
    assert.equal(opened.auth.checked, false);
    assert.equal(connectionNotice(opened), null, "no diagnostics before a check or a message");
    assert.equal(welcomeVisible(opened), true);
    assert.equal(composerState(opened, "hello").canSend, true, "help never blocks the composer");
  } finally {
    await controller.shutdown();
  }
});

test("the first message of a working Cursor needs no setup and retires the help", async () => {
  const agent = createFakeAgent();
  const { controller, file } = make(agent);
  try {
    await controller.loadFirstRun();
    const running = controller.sendPrompt("Hello");
    await waitFor(() => controller.snapshot().setup === "connecting", "connecting");
    assert.equal(welcomeVisible(controller.snapshot()), false, "help steps aside while connecting");
    assert.equal(panelStatus(controller.snapshot()).text, "Connecting to Cursor…");
    await handshakeOnce(agent);
    await finishTurn(agent);
    const done = await running;
    assert.deepEqual(prompts(agent), ["Hello"]);
    assert.equal(done.firstRun.helpDismissed, true);
    await waitFor(() => existsSync(file), "saved preference");
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { version: 1, helpDismissed: true });
    assert.equal(panelStatus(done).text, "Done");
    assert.equal(connectionNotice(done), null);
  } finally {
    await controller.shutdown();
  }
});

test("dismissing the help persists across a restart and leaves Instant Chat alone", async () => {
  const dir = userData();
  const first = createFakeAgent();
  const a = make(first, { dir });
  await a.controller.loadFirstRun();
  assert.equal(a.controller.snapshot().firstRun.helpDismissed, false);
  const dismissed = await dispatchIpc(a.controller, "dismiss-first-run-help", undefined);
  assert.equal(dismissed.firstRun.helpDismissed, true);
  assert.equal(first.spawnCount, 0, "dismissing never starts Cursor");
  assert.deepEqual(JSON.parse(readFileSync(a.file, "utf8")), { version: 1, helpDismissed: true });
  await a.controller.shutdown();

  const second = createFakeAgent();
  const b = make(second, { dir });
  try {
    const loaded = await b.controller.loadFirstRun();
    assert.equal(loaded.firstRun.helpDismissed, true);
    assert.equal(welcomeVisible(loaded), false);
    const running = b.controller.sendPrompt("Still instant");
    await handshakeOnce(second);
    await finishTurn(second);
    await running;
    assert.deepEqual(prompts(second), ["Still instant"]);
  } finally {
    await b.controller.shutdown();
  }
});

test("a message that fails to start does not retire the help or write a preference", async () => {
  const agent = createFakeAgent();
  const { controller, file } = make(agent, {
    overrides: { resolveLaunch: () => { throw new Error("Cursor CLI `agent` was not found on PATH."); } },
  });
  try {
    await controller.loadFirstRun();
    await assert.rejects(controller.sendPrompt("Hi"), (error) => error.unsent === true);
    assert.equal(controller.snapshot().firstRun.helpDismissed, false);
    assert.equal(existsSync(file), false);
  } finally {
    await controller.shutdown();
  }
});

test("a corrupt preference file shows the help again and never blocks startup", async () => {
  const dir = userData();
  const agent = createFakeAgent();
  const { controller, file } = make(agent, { dir });
  try {
    (await import("node:fs")).writeFileSync(file, "{broken");
    const loaded = await controller.loadFirstRun();
    assert.equal(loaded.firstRun.helpDismissed, false);
    assert.equal(composerState(loaded, "hello").canSend, true);
  } finally {
    await controller.shutdown();
  }
});

test("a missing CLI is explained without paths, spawns nothing, and keeps the draft", async () => {
  const agent = createFakeAgent();
  let installed = false;
  const { controller } = make(agent, {
    overrides: {
      resolveLaunch: () => {
        if (!installed) throw new Error("Cursor CLI `agent` was not found on PATH. Looked in C:\\Users\\private-name\\AppData\\Local\\cursor-agent");
        return { command: "agent", args: ["acp"], note: "direct-binary" };
      },
    },
  });
  try {
    const panel = panelComposer(controller);
    panel.state.text = "Please explain this repo";
    const outcome = await panel.send();
    assert.equal(outcome.restore, true);
    assert.equal(panel.state.text, "Please explain this repo");
    assert.equal(agent.spawnCount, 0);
    const blocked = controller.snapshot();
    const notice = connectionNotice(blocked);
    assert.equal(notice.kind, "cli-missing");
    assert.deepEqual(notice.actions, ["install-guide", "check"]);
    assert.equal(panelStatus(blocked).text, "Cursor not found");
    assert.equal(blocked.messages.length, 0);
    assert.equal(visibleError(blocked, panel.state.error, notice), null, "the notice is not repeated as a second error");
    assert.ok(!JSON.stringify(blocked).includes("private-name"), "no user name or path reaches the renderer");
    assert.equal(composerState(blocked, panel.state.text).canSend, true, "the composer stays usable");

    installed = true;
    const retry = panel.send();
    await handshakeOnce(agent);
    await finishTurn(agent);
    await retry;
    assert.deepEqual(prompts(agent), ["Please explain this repo"]);
    assert.deepEqual(userMessages(controller.snapshot()), ["Please explain this repo"]);
    assert.equal(connectionNotice(controller.snapshot()), null);
  } finally {
    await controller.shutdown();
  }
});

test("an incomplete CLI install and odd launcher errors show no local path", async () => {
  for (const message of [
    "Refusing to install software from C:\\Users\\private-name\\AppData\\Local\\bin",
    "spawn C:\\Users\\private-name\\AppData\\Local\\cursor-agent\\agent.cmd ENOENT",
    "could not run /home/private-name/.local/bin/agent",
  ]) {
    const controller = new DeskPetController({
      resolveLaunch: () => { throw new Error(message); },
      spawnImpl: () => { throw new Error("must not spawn"); },
      generalChatDirectory: join(userData(), "general-chat"),
    });
    const snapshot = controller.snapshot();
    assert.equal(snapshot.cli.available, false);
    assert.ok(!snapshot.cli.detail.includes("private-name"), snapshot.cli.detail);
    await controller.shutdown();
  }
});

test("authentication required keeps the message, explains the fix, and a retry sends once", async () => {
  const agent = createFakeAgent();
  const { controller } = make(agent);
  try {
    const panel = panelComposer(controller);
    panel.state.text = "Summarize the README";
    const first = panel.send();
    await handshakeOnce(agent, { authError: { message: "not logged in" } });
    const outcome = await first;
    assert.equal(outcome.restore, true);
    assert.equal(panel.state.text, "Summarize the README");

    const blocked = controller.snapshot();
    const notice = connectionNotice(blocked);
    assert.equal(notice.kind, "login-required");
    assert.deepEqual(notice.actions, ["copy-login", "check"]);
    assert.match(notice.body, /agent login/);
    assert.match(notice.reassurance, /never reads or stores/);
    assert.equal(panelStatus(blocked).text, "Authentication required");
    assert.equal(blocked.messages.length, 0);
    assert.equal(blocked.phase, "idle");
    assert.equal(countMethod(agent, "session/new"), 0);

    const retry = panel.send();
    await handshakeOnce(agent, { init: 2, auth: 2 });
    await finishTurn(agent);
    await retry;
    assert.deepEqual(prompts(agent), ["Summarize the README"]);
    assert.deepEqual(userMessages(controller.snapshot()), ["Summarize the README"]);
    assert.equal(panel.state.text, "");
    assert.equal(connectionNotice(controller.snapshot()), null);
  } finally {
    await controller.shutdown();
  }
});

test("a terminal login requirement survives Check again until you actually sign in", async () => {
  const agent = createFakeAgent();
  const { controller } = make(agent);
  try {
    const failed = controller.sendPrompt("Hi");
    await handshakeOnce(agent, { initResult: TERMINAL_INIT });
    await assert.rejects(failed, (error) => error.unsent === true);
    assert.equal(connectionNotice(controller.snapshot()).kind, "login-required");

    const stillOut = controller.refreshStatus();
    await handshakeOnce(agent, { init: 2, initResult: TERMINAL_INIT });
    const checked = await stillOut;
    assert.equal(checked.auth.reasonCode, "terminal-login-required");
    assert.equal(connectionNotice(checked).kind, "login-required");
    assert.equal(checked.errorKind, "status", "the check must not report a clean state");

    const signedIn = controller.refreshStatus();
    await handshakeOnce(agent, { init: 3, auth: 1 });
    const ok = await signedIn;
    assert.equal(ok.auth.authenticated, true);
    assert.equal(connectionNotice(ok), null);
    assert.equal(ok.error, null);
    assert.equal(agent.messages.some((m) => m.method === "session/new"), false, "a check never opens a conversation");
  } finally {
    await controller.shutdown();
  }
});

test("an ACP initialization failure is a connection problem, not a sign-in problem", async () => {
  const agent = createFakeAgent();
  const { controller } = make(agent);
  try {
    const panel = panelComposer(controller);
    panel.state.text = "Hello from a draft";
    const first = panel.send();
    await handshakeOnce(agent, { initError: { code: -32603, message: "initialize exploded" } });
    const outcome = await first;
    assert.equal(outcome.restore, true);
    assert.equal(panel.state.text, "Hello from a draft");

    const broken = controller.snapshot();
    assert.equal(broken.auth.reasonCode, "connection-failed");
    assert.equal(broken.phase, "idle");
    assert.equal(broken.errorKind, "status");
    assert.equal(broken.messages.length, 0);
    assert.equal(broken.setup, null);
    const notice = connectionNotice(broken);
    assert.equal(notice.kind, "connection-failed");
    assert.deepEqual(notice.actions, ["check"]);
    assert.equal(panelStatus(broken).text, "Connection failed");

    const retry = panel.send();
    await handshakeOnce(agent, { init: 2, auth: 1 });
    await finishTurn(agent);
    await retry;
    assert.deepEqual(prompts(agent), ["Hello from a draft"]);
    assert.deepEqual(userMessages(controller.snapshot()), ["Hello from a draft"]);
  } finally {
    await controller.shutdown();
  }
});

test("Cursor exiting during the handshake reads as a failed connection and the retry starts fresh", async () => {
  const agent = createFakeAgent();
  const { controller } = make(agent);
  try {
    const panel = panelComposer(controller);
    panel.state.text = "Are you there?";
    const first = panel.send();
    await waitFor(() => countMethod(agent, "initialize") === 1, "initialize");
    agent.exit(1);
    const outcome = await first;
    assert.equal(outcome.restore, true);
    assert.equal(panel.state.text, "Are you there?");

    const broken = controller.snapshot();
    assert.equal(broken.phase, "idle", "nothing was connected, so nothing is 'disconnected'");
    assert.equal(broken.pet, "attentive", "idle with the panel open: he sits and looks at you");
    assert.equal(connectionNotice(broken).kind, "connection-failed");
    assert.equal(panelStatus(broken).text, "Connection failed");
    assert.equal(broken.messages.length, 0);

    const retry = panel.send();
    await handshakeOnce(agent, { init: 2, auth: 1 });
    await finishTurn(agent);
    await retry;
    assert.equal(agent.spawnCount, 2);
    assert.deepEqual(prompts(agent), ["Are you there?"]);
    assert.deepEqual(userMessages(controller.snapshot()), ["Are you there?"]);
  } finally {
    await controller.shutdown();
  }
});

test("a connection diagnostic never carries a token, an email or a local path", async () => {
  const agent = createFakeAgent();
  const { controller } = make(agent);
  try {
    const failed = controller.sendPrompt("Hi");
    failed.catch(() => {});
    await handshakeOnce(agent, {
      initError: { message: "failed for me@example.com with Bearer abcdefghijklmnopqrstuvwxyz0123 at C:\\Users\\private-name\\x.js" },
    });
    await assert.rejects(failed);
    const text = JSON.stringify(controller.snapshot());
    for (const secret of ["me@example.com", "abcdefghijklmnopqrstuvwxyz0123", "private-name"]) {
      assert.ok(!text.includes(secret), `snapshot leaks ${secret}`);
    }
  } finally {
    await controller.shutdown();
  }
});

test("two first messages that both fail to start are neither lost nor duplicated", async () => {
  const agent = createFakeAgent();
  const { controller } = make(agent);
  try {
    const one = controller.sendPrompt("first");
    const two = controller.sendPrompt("second");
    const outcomes = Promise.allSettled([one, two]);
    await handshakeOnce(agent, { authError: { message: "not logged in" } });
    const [a, b] = await outcomes;
    assert.equal(a.status, "rejected");
    assert.equal(b.status, "rejected");
    assert.equal(a.reason.unsent, true);
    assert.equal(b.reason.unsent, true);
    const after = controller.snapshot();
    assert.equal(after.messages.length, 0, "nothing that never reached Cursor stays in the conversation");
    assert.equal(after.setup, null);
    assert.equal(countMethod(agent, "session/prompt"), 0);

    const retry = controller.sendPrompt("first\nsecond");
    await handshakeOnce(agent, { init: 2, auth: 2 });
    await finishTurn(agent);
    await retry;
    assert.deepEqual(prompts(agent), ["first\nsecond"]);
  } finally {
    await controller.shutdown();
  }
});

test("text typed while a send is failing is kept after the restored message", async () => {
  const agent = createFakeAgent();
  const { controller } = make(agent);
  try {
    const panel = panelComposer(controller);
    panel.state.text = "my long question";
    const sending = panel.send();
    await waitFor(() => controller.snapshot().setup === "connecting", "connecting");
    assert.equal(composerState(controller.snapshot(), "typed meanwhile").canSend, false, "a second send waits for setup");
    panel.state.text = "typed meanwhile";
    await handshakeOnce(agent, { authError: { message: "not logged in" } });
    await sending;
    assert.equal(panel.state.text, "my long question\ntyped meanwhile");

    const retry = panel.send();
    await handshakeOnce(agent, { init: 2, auth: 2 });
    await finishTurn(agent);
    await retry;
    assert.deepEqual(prompts(agent), ["my long question\ntyped meanwhile"]);
    assert.equal(userMessages(controller.snapshot()).length, 1);
  } finally {
    await controller.shutdown();
  }
});

test("a message Cursor accepted is not put back in the box when the turn then fails", async () => {
  const agent = createFakeAgent();
  const { controller } = make(agent);
  try {
    const panel = panelComposer(controller);
    panel.state.text = "run it";
    const sending = panel.send();
    await handshakeOnce(agent);
    await waitFor(() => countMethod(agent, "session/new") === 1, "session/new");
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1, "session/prompt");
    respond(agent, lastMessage(agent, "session/prompt").id, { error: { message: "turn exploded" } });
    await sending;
    assert.equal(panel.state.text, "", "no duplicate draft after a message that was accepted");
    assert.deepEqual(userMessages(controller.snapshot()), ["run it"]);
  } finally {
    await controller.shutdown();
  }
});

test("opening the panel, switching views and checking status never open a conversation", async () => {
  const agent = createFakeAgent();
  const { controller } = make(agent);
  try {
    await controller.loadFirstRun();
    await dispatchIpc(controller, "set-panel-open", { open: true });
    await dispatchIpc(controller, "list-conversations", undefined);
    const check = dispatchIpc(controller, "refresh-status", undefined);
    await handshakeOnce(agent);
    const snapshot = await check;
    assert.equal(countMethod(agent, "session/new"), 0);
    assert.equal(snapshot.sessions.length, 0);
    assert.equal(snapshot.firstRun.helpDismissed, false, "a status check is not a conversation");
  } finally {
    await controller.shutdown();
  }
});

test("Cursor exiting while it checks the login is a connection failure, not a sign-in problem", async () => {
  const agent = createFakeAgent();
  const { controller } = make(agent);
  try {
    const first = controller.sendPrompt("Hi");
    first.catch(() => {});
    await waitFor(() => countMethod(agent, "initialize") === 1, "initialize");
    agent.reply(lastMessage(agent, "initialize").id, INIT_RESULT);
    await waitFor(() => countMethod(agent, "authenticate") === 1, "authenticate");
    agent.exit(1);
    await assert.rejects(first, (error) => error.unsent === true);
    const broken = controller.snapshot();
    assert.equal(broken.auth.reasonCode, "connection-failed");
    assert.equal(connectionNotice(broken).kind, "connection-failed");
    assert.equal(broken.phase, "idle");
  } finally {
    await controller.shutdown();
  }
});

test("a login the agent refuses stays a sign-in problem and shows no local path", async () => {
  const agent = createFakeAgent();
  const { controller } = make(agent);
  try {
    const first = controller.sendPrompt("Hi");
    first.catch(() => {});
    await handshakeOnce(agent, { authError: { message: "bad C:\\Users\\private-name\\auth state" } });
    await assert.rejects(first, (error) => error.unsent === true);
    const blocked = controller.snapshot();
    assert.equal(blocked.auth.reasonCode, "not-authenticated");
    assert.equal(connectionNotice(blocked).kind, "login-required");
    assert.ok(!JSON.stringify(blocked).includes("private-name"), "the refusal text must not carry a path");
  } finally {
    await controller.shutdown();
  }
});

test("a session/new failure carrying a local path reaches neither the snapshot nor the unsent error", async () => {
  const agent = createFakeAgent();
  const { controller } = make(agent);
  try {
    const first = controller.sendPrompt("Hi");
    const caught = first.then(() => null, (error) => error);
    await handshakeOnce(agent);
    await waitFor(() => countMethod(agent, "session/new") === 1, "session/new");
    respond(agent, lastMessage(agent, "session/new").id, {
      error: { message: "cannot create C:\\Users\\Jane Doe\\My Documents" },
    });
    const error = await caught;
    assert.equal(error.unsent, true);
    const text = `${error.message} ${JSON.stringify(controller.snapshot())}`;
    for (const secret of ["Jane", "Doe", "My Documents", "Users"]) assert.ok(!text.includes(secret), `leaks ${secret}: ${text}`);
    assert.equal(error.message, "Could not start a Cursor conversation.", "a message that names a place is replaced by a fixed one");
    assert.equal(controller.snapshot().error, "Could not start a Cursor conversation.");
  } finally {
    await controller.shutdown();
  }
});

test("a failed turn and a login refusal hide a profile folder that has spaces", async () => {
  const agent = createFakeAgent();
  const { controller } = make(agent);
  try {
    const running = controller.sendPrompt("Hi");
    running.catch(() => {});
    await handshakeOnce(agent);
    await waitFor(() => countMethod(agent, "session/new") === 1, "session/new");
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1, "session/prompt");
    respond(agent, lastMessage(agent, "session/prompt").id, { error: { message: "turn died in C:\\Users\\Jane Doe" } });
    await running.catch(() => {});
    const text = JSON.stringify(controller.snapshot());
    assert.ok(!text.includes("Jane") && !text.includes("Doe"), text);
  } finally {
    await controller.shutdown();
  }
});

test("a launcher error with a long, spaced folder name is replaced whole", () => {
  const controller = new DeskPetController({
    resolveLaunch: () => { throw new Error("spawn C:\\Top\\My Very Long Folder Name Here\\secret\\agent.cmd ENOENT"); },
    spawnImpl: () => { throw new Error("must not spawn"); },
    generalChatDirectory: join(userData(), "general-chat"),
  });
  const detail = controller.snapshot().cli.detail;
  assert.equal(detail, "Cursor CLI could not be launched.");
  for (const word of ["Top", "Very", "Folder", "secret"]) assert.ok(!detail.includes(word));
});

test("Cursor exiting while the conversation starts is a connection failure, and the retry sends once", async () => {
  const agent = createFakeAgent();
  const { controller } = make(agent);
  try {
    const panel = panelComposer(controller);
    panel.state.text = "Start a session";
    const first = panel.send();
    await handshakeOnce(agent);
    await waitFor(() => countMethod(agent, "session/new") === 1, "session/new");
    agent.exit(1);
    const outcome = await first;
    assert.equal(outcome.restore, true);
    assert.equal(panel.state.text, "Start a session");

    const broken = controller.snapshot();
    assert.equal(broken.auth.reasonCode, "connection-failed");
    assert.equal(broken.errorKind, "status");
    assert.equal(broken.phase, "idle");
    assert.equal(broken.setup, null);
    assert.equal(broken.sessions.length, 0);
    assert.equal(broken.messages.length, 0);
    assert.equal(connectionNotice(broken).kind, "connection-failed");
    assert.equal(panelStatus(broken).text, "Connection failed");

    const retry = panel.send();
    await handshakeOnce(agent, { init: 2, auth: 2 });
    await waitFor(() => countMethod(agent, "session/new") === 2, "session/new again");
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-2" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1, "session/prompt");
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason: "end_turn" });
    await retry;
    assert.equal(agent.spawnCount, 2);
    assert.deepEqual(prompts(agent), ["Start a session"]);
    assert.deepEqual(userMessages(controller.snapshot()), ["Start a session"]);
    assert.equal(connectionNotice(controller.snapshot()), null);
  } finally {
    await controller.shutdown();
  }
});

test("Cursor not answering session/new in time is a connection failure", async () => {
  const agent = createFakeAgent();
  const { controller } = make(agent, { overrides: { timeoutMs: 300 } });
  try {
    const first = controller.sendPrompt("Hi");
    const caught = first.then(() => null, (error) => error);
    await handshakeOnce(agent);
    await waitFor(() => countMethod(agent, "session/new") === 1, "session/new");
    const error = await caught;
    assert.equal(error.unsent, true);
    const broken = controller.snapshot();
    assert.equal(broken.auth.reasonCode, "connection-failed");
    assert.equal(connectionNotice(broken).kind, "connection-failed");
    assert.equal(broken.phase, "idle");
  } finally {
    await controller.shutdown();
  }
});

test("the agent refusing session/new stays a run error, not a connection problem", async () => {
  const agent = createFakeAgent();
  const { controller } = make(agent);
  try {
    const first = controller.sendPrompt("Hi");
    const caught = first.then(() => null, (error) => error);
    await handshakeOnce(agent);
    await waitFor(() => countMethod(agent, "session/new") === 1, "session/new");
    respond(agent, lastMessage(agent, "session/new").id, { error: { message: "quota exceeded" } });
    const error = await caught;
    assert.equal(error.unsent, true);
    const after = controller.snapshot();
    assert.equal(after.errorKind, "run");
    assert.equal(after.auth.authenticated, true);
    assert.equal(connectionNotice(after), null);
    assert.equal(after.error, DIAGNOSTIC.sessionStart, "Cursor's own text is not forwarded");
  } finally {
    await controller.shutdown();
  }
});

const PRIVATE_SAMPLES = [
  "cannot open src/app/key.pem",
  "failed reading config/private.json",
  "failed at ./private/key.json",
  "failed at ../customer/project.json",
  "bad C:\\Users\\Jane Doe\\My Documents\\notes.txt",
  "share \\\\server\\Jane Doe\\x",
  "failed at file:///Users/alice/private/project.json",
  "see https://internal.example.com/team/alice?token=abc for alice@example.com",
];
const PRIVATE_WORDS = ["key.pem", "config/private", "private/key", "customer", "Jane", "alice", "internal.example", "token"];

function assertNoProviderText(label, ...values) {
  const text = values.map((value) => (typeof value === "string" ? value : JSON.stringify(value))).join(" ");
  for (const word of PRIVATE_WORDS) assert.ok(!text.includes(word), `${label} leaks "${word}": ${text}`);
}

test("no text from Cursor reaches the panel at any setup step, whatever it contains", async () => {
  for (const sample of PRIVATE_SAMPLES) {
    // initialize refused
    {
      const agent = createFakeAgent();
      const { controller } = make(agent);
      const error = controller.sendPrompt("Hi").then(() => null, (e) => e);
      await handshakeOnce(agent, { initError: { message: sample } });
      const failure = await error;
      assert.equal(failure.message, DIAGNOSTIC.unreachable);
      assertNoProviderText("initialize", failure.message, controller.snapshot());
      await controller.shutdown();
    }
    // login refused
    {
      const agent = createFakeAgent();
      const { controller } = make(agent);
      const error = controller.sendPrompt("Hi").then(() => null, (e) => e);
      await handshakeOnce(agent, { authError: { message: sample } });
      const failure = await error;
      assert.equal(failure.message, DIAGNOSTIC.notLoggedIn);
      assertNoProviderText("authenticate", failure.message, controller.snapshot());
      await controller.shutdown();
    }
    // session/new refused
    {
      const agent = createFakeAgent();
      const { controller } = make(agent);
      const error = controller.sendPrompt("Hi").then(() => null, (e) => e);
      await handshakeOnce(agent);
      await waitFor(() => countMethod(agent, "session/new") === 1, "session/new");
      respond(agent, lastMessage(agent, "session/new").id, { error: { message: sample } });
      const failure = await error;
      assert.equal(failure.message, DIAGNOSTIC.sessionStart);
      assertNoProviderText("session/new", failure.message, controller.snapshot());
      await controller.shutdown();
    }
  }
});

test("no text from Cursor or the OS reaches the panel when a turn, a check or the launcher fails", async () => {
  const sample = PRIVATE_SAMPLES.join(" | ");
  {
    const agent = createFakeAgent();
    const { controller } = make(agent);
    const running = controller.sendPrompt("Hi").then(() => null, (e) => e);
    await handshakeOnce(agent);
    await finishTurnWithError(agent, sample);
    const failure = await running;
    assert.equal(failure.message, DIAGNOSTIC.turnFailed);
    assertNoProviderText("turn", failure.message, controller.snapshot());
    await controller.shutdown();
  }
  {
    const controller = new DeskPetController({
      resolveLaunch: () => ({ command: "agent", args: ["acp"], note: "direct-binary" }),
      spawnImpl: () => { throw Object.assign(new Error(`spawn ${sample} ENOENT`), { code: "ENOENT" }); },
      generalChatDirectory: join(userData(), "general-chat"),
    });
    const checked = await controller.refreshStatus();
    assert.equal(checked.auth.reason, DIAGNOSTIC.cliCheck);
    assertNoProviderText("status check", checked);
    await controller.shutdown();
  }
  {
    const controller = new DeskPetController({
      resolveLaunch: () => { throw new Error(`cannot resolve ${sample}`); },
      spawnImpl: () => { throw new Error("must not spawn"); },
      generalChatDirectory: join(userData(), "general-chat"),
    });
    assert.equal(controller.snapshot().cli.detail, DIAGNOSTIC.cliLaunch);
    assertNoProviderText("launcher", controller.snapshot());
    await controller.shutdown();
  }
});

async function finishTurnWithError(agent, message) {
  await waitFor(() => countMethod(agent, "session/new") === 1, "session/new");
  agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
  await waitFor(() => countMethod(agent, "session/prompt") === 1, "session/prompt");
  respond(agent, lastMessage(agent, "session/prompt").id, { error: { message } });
}

test("the main-process log names the failure kind and a system code, never the message", async () => {
  const lines = [];
  const controller = new DeskPetController({
    resolveLaunch: () => ({ command: "agent", args: ["acp"], note: "direct-binary" }),
    spawnImpl: () => { throw Object.assign(new Error("spawn C:\\Users\\Jane Doe\\agent.cmd ENOENT"), { code: "ENOENT" }); },
    generalChatDirectory: join(userData(), "general-chat"),
    log: (line) => lines.push(line),
  });
  try {
    await controller.refreshStatus();
    assert.deepEqual(lines, ["Cursor status check: connection failed (ENOENT)."]);
  } finally {
    await controller.shutdown();
  }
});

test("a known stop reason is explained, and an unknown one is not echoed", async () => {
  for (const [stopReason, expected] of [
    ["max_tokens", "The reply reached Cursor's length limit."],
    ["refusal", "Cursor declined to continue this request."],
    ["constructor", DIAGNOSTIC.turnFailed],
    ["C:\\Users\\Jane Doe", DIAGNOSTIC.turnFailed],
  ]) {
    const agent = createFakeAgent();
    const { controller } = make(agent);
    const running = controller.sendPrompt("Hi").then(() => null, (e) => e);
    await handshakeOnce(agent);
    await waitFor(() => countMethod(agent, "session/new") === 1, "session/new");
    agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
    await waitFor(() => countMethod(agent, "session/prompt") === 1, "session/prompt");
    agent.reply(lastMessage(agent, "session/prompt").id, { stopReason });
    await running;
    assert.equal(controller.snapshot().error, expected, stopReason);
    await controller.shutdown();
  }
});

test("quitting right after the first conversation starts still saves the first-run preference", async () => {
  const dir = userData();
  const file = join(dir, FIRST_RUN_FILE);
  const { promises: realFs } = await import("node:fs");
  let releaseRename;
  const renameGate = new Promise((resolveGate) => { releaseRename = resolveGate; });
  const slowFs = { ...realFs, rename: async (from, to) => { await renameGate; return realFs.rename(from, to); } };
  slowFs.stat = realFs.stat; slowFs.readFile = realFs.readFile; slowFs.writeFile = realFs.writeFile; slowFs.mkdir = realFs.mkdir;
  const agent = createFakeAgent();
  const controller = new DeskPetController({
    timeoutMs: 1500,
    resolveLaunch: () => ({ command: "agent", args: ["acp"], note: "direct-binary" }),
    spawnImpl: () => agent.spawn(),
    generalChatDirectory: join(dir, "general-chat"),
    firstRunStore: new FirstRunStore({ file, fs: slowFs }),
  });
  await controller.loadFirstRun();
  const running = controller.sendPrompt("Hi").catch(() => {});
  await handshakeOnce(agent);
  await waitFor(() => countMethod(agent, "session/new") === 1, "session/new");
  agent.reply(lastMessage(agent, "session/new").id, { sessionId: "sess-1" });
  await waitFor(() => controller.snapshot().sessions.length === 1, "session open");
  assert.equal(existsSync(file), false, "the write is still waiting");

  let finished = false;
  const quitting = controller.shutdown().then(() => { finished = true; });
  await new Promise((resolveWait) => setTimeout(resolveWait, 30));
  assert.equal(finished, false, "shutdown waits for the pending preference write");
  releaseRename();
  await quitting;
  await running;
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { version: 1, helpDismissed: true });
});

test("a first-run write that never finishes cannot stop DeskPet from quitting", async () => {
  const hanging = { save: () => new Promise(() => {}), load: async () => ({ status: "missing", record: null }) };
  const agent = createFakeAgent();
  const controller = new DeskPetController({
    timeoutMs: 1500,
    resolveLaunch: () => ({ command: "agent", args: ["acp"], note: "direct-binary" }),
    spawnImpl: () => agent.spawn(),
    generalChatDirectory: join(userData(), "general-chat"),
    firstRunStore: hanging,
    shutdownWaitMs: 50,
  });
  await controller.loadFirstRun();
  void controller.dismissFirstRunHelp();
  // Electron keeps its event loop alive; the shutdown timer itself is unref'd.
  const keepAlive = setInterval(() => {}, 10);
  try {
    const started = Date.now();
    await controller.shutdown();
    assert.ok(Date.now() - started < 1_000, "shutdown is bounded");
  } finally {
    clearInterval(keepAlive);
  }
});
