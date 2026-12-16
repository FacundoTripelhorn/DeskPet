import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DeskPetController, NOT_ON_SCREEN } from "./controller.mjs";
import { CURSOR_INSTALL_GUIDE_URL, INSTALL_GUIDE_FAILED, IpcAction, dispatchIpc, knownIpcActions } from "./ipc.mjs";

function controller() {
  return new DeskPetController({
    resolveLaunch: () => {
      throw new Error("Cursor CLI `agent` was not found on PATH.");
    },
    spawnImpl: () => {
      throw new Error("spawn is not part of IPC validation");
    },
    generalChatDirectory: join(mkdtempSync(join(tmpdir(), "deskpet-ipc-userdata-")), "general-chat"),
  });
}

test("IPC rejects unknown actions and renderer-supplied paths", async () => {
  const app = controller();
  let chose = false;
  await assert.rejects(() => dispatchIpc(app, "exec", { command: "calc.exe" }), /Unknown IPC action/);
  await assert.rejects(() => dispatchIpc(app, "send-prompt", { text: "hi", shell: "cmd" }), /only accepts/);
  await assert.rejects(
    () => dispatchIpc(app, "pick-directory", { directory: "C:\\Windows" }, {
      chooseDirectory: async () => {
        chose = true;
        return "C:\\Windows";
      },
    }),
    /does not accept input/,
  );
  assert.equal(chose, false);
  assert.equal(app.snapshot().projectDirectory, null);
});

test("IPC prompt validation happens before the controller sends", async () => {
  const app = controller();
  app.setPanelOpen(true);
  const conversationId = app.snapshot().conversation.id;
  await assert.rejects(() => dispatchIpc(app, "send-prompt", { conversationId, text: "" }), /empty/);
  await assert.rejects(() => dispatchIpc(app, "send-prompt", { conversationId, text: "bad\u0000" }), /invalid/);
  await assert.rejects(() => dispatchIpc(app, "send-prompt", { conversationId, text: 12 }), /string/);
  await assert.rejects(() => dispatchIpc(app, "send-prompt", null), /object/);
  await assert.rejects(
    () => dispatchIpc(app, "send-prompt", { conversationId, text: "  " }),
    (error) => error.unsent === true && /empty/.test(error.message),
  );
  await assert.rejects(
    () => dispatchIpc(app, "send-prompt", { conversationId, text: "hello" }),
    (error) => error.unsent === true && /not found on PATH/.test(error.message),
  );
  const after = app.snapshot();
  assert.equal(after.messages.length, 0);
  assert.equal(after.sessions.length, 0);
  assert.equal(after.setup, null);
});

test("IPC has no separate create-session action and conversation actions take no input", async () => {
  const app = controller();
  assert.equal(knownIpcActions().includes("create-session"), false);
  await assert.rejects(() => dispatchIpc(app, "create-session", undefined), /Unknown IPC action/);
  await assert.rejects(() => dispatchIpc(app, "new-conversation", { cwd: "/" }), /does not accept input/);
  await assert.rejects(() => dispatchIpc(app, "use-general-chat", { directory: "/" }), /does not accept input/);
  const directory = mkdtempSync(join(tmpdir(), "deskpet-ipc-context-"));
  await dispatchIpc(app, "pick-directory", undefined, { chooseDirectory: async () => directory });
  assert.equal(app.snapshot().context.kind, "project");
  const general = await dispatchIpc(app, "use-general-chat", undefined);
  assert.equal(general.projectDirectory, null);
  assert.deepEqual(general.context, { kind: "general", label: "General chat" });
  const fresh = await dispatchIpc(app, "new-conversation", undefined);
  assert.equal(fresh.sessions.length, 0);
});

test("IPC movement and panel flags reject malformed input", async () => {
  const app = controller();
  await assert.rejects(() => dispatchIpc(app, "move-pet", { x: 1, y: 2, exec: "nope" }), /only accepts x and y/);
  await assert.rejects(() => dispatchIpc(app, "move-pet", { x: Number.NaN, y: 0 }), /finite/);
  assert.equal(app.snapshot().petPosition, null);
  const moved = await dispatchIpc(app, "move-pet", { x: 12.6, y: 8 });
  assert.deepEqual(moved.petPosition, { x: 13, y: 8 });
  await assert.rejects(() => dispatchIpc(app, "set-panel-open", { open: "yes" }), /boolean/);
  assert.equal(app.snapshot().panelOpen, false);
  const opened = await dispatchIpc(app, "set-panel-open", { open: true });
  assert.equal(opened.panelOpen, true);
  const closed = await dispatchIpc(app, "set-panel-open", { open: false });
  assert.equal(closed.panelOpen, false);
  assert.equal(app.snapshot().sessions.length, 0);
  await assert.rejects(() => dispatchIpc(app, IpcAction.UPDATE_SETTINGS, { desktopPreviews: "no" }), /invalid value/);
  await assert.rejects(() => dispatchIpc(app, IpcAction.UPDATE_SETTINGS, { desktopPreviews: false, leak: true }), /unknown setting/);
  const hidden = await dispatchIpc(app, IpcAction.UPDATE_SETTINGS, { desktopPreviews: false });
  assert.equal(hidden.settings.desktopPreviews, false);
  const shown = await dispatchIpc(app, IpcAction.UPDATE_SETTINGS, { desktopPreviews: true });
  assert.equal(shown.settings.desktopPreviews, true);
});

test("IPC movement goes through the main-process placement hook", async () => {
  const app = controller();
  const requested = [];
  const placePet = (position) => {
    requested.push(position);
    return { x: Math.min(position.x, 1000), y: position.y };
  };
  const moved = await dispatchIpc(app, "move-pet", { x: 5000.4, y: 20 }, { placePet });
  assert.deepEqual(requested, [{ x: 5000, y: 20 }]);
  assert.deepEqual(moved.petPosition, { x: 1000, y: 20 });
  await assert.rejects(
    () => dispatchIpc(app, "move-pet", { x: 1, y: 2 }, { placePet: () => ({ x: Number.NaN, y: 0 }) }),
    /finite/,
  );
  assert.deepEqual(app.snapshot().petPosition, { x: 1000, y: 20 });
});

test("directory selection uses the dialog result and checks that it is a folder", async () => {
  const app = controller();
  const directory = mkdtempSync(join(tmpdir(), "deskpet-ipc-"));
  const file = join(directory, "file.txt");
  writeFileSync(file, "x");
  await assert.rejects(
    () => dispatchIpc(app, "pick-directory", undefined, { chooseDirectory: async () => file }),
    /not a directory/,
  );
  assert.equal(app.snapshot().projectDirectory, null);
  const picked = await dispatchIpc(app, "pick-directory", undefined, { chooseDirectory: async () => directory });
  assert.equal(picked.projectDirectory, directory);
  const unchanged = await dispatchIpc(app, "pick-directory", null, { chooseDirectory: async () => null });
  assert.equal(unchanged.projectDirectory, directory);
});

test("quit through IPC shuts down without accepting extra input", async () => {
  const app = controller();
  await assert.rejects(() => dispatchIpc(app, "quit", { force: true }), /does not accept input/);
  const snapshot = await dispatchIpc(app, "quit", undefined);
  assert.equal(snapshot.phase, "idle");
  await assert.rejects(app.createSession(), /shutting down/);
});

test("History actions name conversations by id only and never accept paths", async () => {
  const app = controller();
  const actions = knownIpcActions();
  for (const action of ["list-conversations", "select-conversation", "continue-conversation", "rename-conversation", "delete-conversation", "new-conversation"]) {
    assert.equal(actions.includes(action), true);
  }
  // continue-conversation is the only restore action; it takes a DeskPet id, never a path or provider session.
  assert.equal(actions.some((action) => /^(load|resume|export|file|path)/.test(action) || /export|file|path/.test(action)), false);
  const listed = await dispatchIpc(app, "list-conversations", undefined);
  assert.deepEqual(listed.history, { loaded: true, items: [] });
  assert.equal(listed.viewing, null);
  await assert.rejects(() => dispatchIpc(app, "select-conversation", { id: "C:\\Users\\me\\secrets.json" }), /id is invalid/);
  await assert.rejects(() => dispatchIpc(app, "delete-conversation", { id: "11111111-1111-4111-8111-111111111111", cwd: "/" }), /only accepts id/);
  await assert.rejects(() => dispatchIpc(app, "delete-conversation", { id: "11111111-1111-4111-8111-111111111111" }), /no longer in History/);
  await assert.rejects(() => dispatchIpc(app, "rename-conversation", { id: "11111111-1111-4111-8111-111111111111", title: "x" }), /no longer in History/);
  const back = await dispatchIpc(app, "select-conversation", { id: null });
  assert.equal(back.viewing, null);
});

test("snapshot and cancel actions do not accept a payload", async () => {
  const app = controller();
  await assert.rejects(() => dispatchIpc(app, "get-snapshot", { transcript: "fake" }), /does not accept input/);
  await assert.rejects(() => dispatchIpc(app, "cancel", { sessionId: "other" }), /only accepts conversationId/);
  await assert.rejects(() => dispatchIpc(app, "refresh-status", { token: "secret" }), /does not accept input/);
  const snapshot = await dispatchIpc(app, "get-snapshot", undefined);
  assert.equal(snapshot.cli.available, false);
});

test("remove-queued and context switching routes reject untrusted renderer payloads", async () => {
  const app = controller();
  const conversationId = "11111111-1111-4111-8111-111111111111";
  const messageId = "22222222-2222-4222-8222-222222222222";
  await assert.rejects(dispatchIpc(app, "remove-queued", { id: "bad" }), /only accepts/);
  await assert.rejects(dispatchIpc(app, "remove-queued", { conversationId, id: messageId, text: "unsafe" }), /only accepts/);
  app.setPanelOpen(true);
  const shown = app.snapshot().conversation.id;
  await assert.rejects(dispatchIpc(app, "remove-queued", { conversationId: shown, id: messageId }), /no longer waiting/);
  await assert.rejects(dispatchIpc(app, "switch-general-context", { cwd: "/" }), /does not accept input/);
  await assert.rejects(dispatchIpc(app, "switch-project-context", { cwd: "/tmp" }, { chooseDirectory: () => "/" }), /does not accept input/);
  const selected = await dispatchIpc(app, "switch-project-context", undefined, { chooseDirectory: async () => null });
  assert.equal(selected.context.kind, "general");
});

test("first-run help and install-guide routes take no input from the renderer", async () => {
  const app = controller();
  const actions = knownIpcActions();
  assert.ok(actions.includes("dismiss-first-run-help"));
  assert.ok(actions.includes("open-install-guide"));
  await assert.rejects(dispatchIpc(app, "dismiss-first-run-help", { helpDismissed: false }), /does not accept input/);
  await assert.rejects(dispatchIpc(app, "open-install-guide", { url: "https://example.com" }), /does not accept input/);
  await assert.rejects(dispatchIpc(app, "open-install-guide", "file:///C:/Windows/System32/calc.exe"), /does not accept input/);

  const opened = [];
  const snapshot = await dispatchIpc(app, "open-install-guide", undefined, {
    openInstallGuide: (...args) => {
      opened.push(args);
    },
  });
  assert.deepEqual(opened, [[]], "the main process opens its own fixed address, with no argument");
  assert.equal(snapshot.sessions.length, 0);
  await assert.rejects(dispatchIpc(app, "open-install-guide", undefined), /unavailable/);
  assert.deepEqual(opened, [[]]);
});

test("the fixed install-guide address is Cursor's official CLI page over https", () => {
  const url = new URL(CURSOR_INSTALL_GUIDE_URL);
  assert.equal(url.protocol, "https:");
  assert.equal(url.hostname, "cursor.com");
});

test("dismissing the help through IPC works without Cursor and refuses once DeskPet is shutting down", async () => {
  const app = controller();
  const dismissed = await dispatchIpc(app, "dismiss-first-run-help", undefined);
  assert.equal(dismissed.firstRun.helpDismissed, true);
  assert.equal(dismissed.sessions.length, 0);
  await app.shutdown();
  await assert.rejects(dispatchIpc(app, "dismiss-first-run-help", undefined), /shutting down/);
});

test("a successful install-guide call opens Cursor's fixed address and returns the snapshot", async () => {
  const app = controller();
  assert.equal(CURSOR_INSTALL_GUIDE_URL, "https://cursor.com/docs/cli/installation");
  const opened = [];
  // The main process wires this to shell.openExternal(CURSOR_INSTALL_GUIDE_URL); see first-run-layout.test.mjs.
  const snapshot = await dispatchIpc(app, "open-install-guide", undefined, {
    openInstallGuide: async (...args) => { opened.push(args.length ? args : CURSOR_INSTALL_GUIDE_URL); },
  });
  assert.deepEqual(opened, [CURSOR_INSTALL_GUIDE_URL]);
  assert.deepEqual(snapshot, app.snapshot());
  assert.equal(snapshot.sessions.length, 0);
});

test("an install-guide failure returns a fixed message and never the OS error text", async () => {
  const failures = [
    { error: Object.assign(new Error("cannot open C:\\Users\\Jane Doe\\browser.exe"), { code: "ENOENT" }), secret: ["Jane", "browser.exe", "Users"], code: "ENOENT" },
    { error: new Error("xdg-open failed: /home/alice/.local/bin/xdg-open exited 3"), secret: ["alice", ".local", "xdg-open"], code: null },
    { error: Object.assign(new Error("launch failed for me@example.com with token sk-abcdefghijklmnopqrstu"), { code: "token sk-abc" }), secret: ["me@example.com", "sk-abcdefghijklmnopqrstu", "token"], code: null },
    { error: new Error("No application is associated with this link"), secret: ["No application", "associated"], code: null },
    { error: "a thrown string C:\\Users\\Jane Doe", secret: ["Jane"], code: null, sync: true },
  ];
  const originalConsole = { error: console.error, info: console.info, warn: console.warn, log: console.log };
  const consoleLines = [];
  for (const name of Object.keys(originalConsole)) console[name] = (...args) => consoleLines.push(args.join(" "));
  try {
    for (const { error, secret, code, sync } of failures) {
      const app = controller();
      const logs = [];
      const result = await dispatchIpc(app, "open-install-guide", undefined, {
        openInstallGuide: sync ? () => { throw error; } : async () => { throw error; },
        log: (line) => logs.push(line),
      }).then(() => null, (thrown) => thrown);
      assert.ok(result instanceof Error);
      assert.equal(result.message, INSTALL_GUIDE_FAILED);
      assert.equal(result.cause, undefined, "the original error is not attached");
      assert.deepEqual(logs, [`Opening the install guide failed${code ? ` (${code})` : ""}.`]);
      const visible = `${result.message} ${String(result)} ${JSON.stringify(result)} ${logs.join(" ")} ${consoleLines.join(" ")}`;
      for (const word of secret) assert.ok(!visible.includes(word), `leaks "${word}": ${visible}`);
    }
  } finally {
    Object.assign(console, originalConsole);
  }
  assert.deepEqual(consoleLines, [], "dispatch writes nothing to the console itself");
});

test("a failing logger cannot change the install-guide result", async () => {
  const app = controller();
  await assert.rejects(
    dispatchIpc(app, "open-install-guide", undefined, {
      openInstallGuide: async () => { throw new Error("boom C:\\Users\\Jane Doe"); },
      log: () => { throw new Error("log broke"); },
    }),
    (error) => error.message === INSTALL_GUIDE_FAILED,
  );
});

const uuid = () => randomUUID();

test("T12 session-targeted IPC rejects malformed, stale and off-screen ids", async () => {
  const app = controller();
  app.setPanelOpen(true);
  const shown = app.snapshot().conversation.id;
  const other = uuid();
  const actions = knownIpcActions();
  assert.equal(actions.includes("end-session"), true);
  assert.equal(actions.includes("approval-presented"), true);

  await assert.rejects(() => dispatchIpc(app, "send-prompt", { text: "hi" }), /only accepts/);
  await assert.rejects(() => dispatchIpc(app, "send-prompt", { conversationId: shown, text: "hi", cwd: "C:\\" }), /only accepts/);
  await assert.rejects(() => dispatchIpc(app, "send-prompt", { conversationId: "not-a-uuid", text: "hi" }), /Conversation id/);
  await assert.rejects(
    () => dispatchIpc(app, "send-prompt", { conversationId: other, text: "hi" }),
    (error) => error.unsent === true && error.message === NOT_ON_SCREEN,
  );

  await assert.rejects(() => dispatchIpc(app, "cancel", undefined), /object/);
  await assert.rejects(() => dispatchIpc(app, "cancel", { conversationId: shown, force: true }), /only accepts/);
  await assert.rejects(() => dispatchIpc(app, "cancel", { conversationId: other }), (error) => error.message === NOT_ON_SCREEN);

  await assert.rejects(() => dispatchIpc(app, "end-session", { conversationId: shown, sessionId: uuid() }), /only accepts/);
  await assert.rejects(() => dispatchIpc(app, "end-session", { conversationId: shown, sessionId: uuid(), stopRunning: "yes" }), /boolean/);
  await assert.rejects(() => dispatchIpc(app, "end-session", { conversationId: shown, sessionId: "provider-session", stopRunning: false }), /Session id/);
  await assert.rejects(
    () => dispatchIpc(app, "end-session", { conversationId: other, sessionId: uuid(), stopRunning: true }),
    (error) => error.message === NOT_ON_SCREEN,
  );
  await assert.rejects(
    () => dispatchIpc(app, "end-session", { conversationId: shown, sessionId: uuid(), stopRunning: false, pid: 4 }),
    /only accepts/,
  );

  await assert.rejects(() => dispatchIpc(app, "approval-presented", { conversationId: shown, requestIds: [uuid()], at: 1 }), /only accepts/);
  await assert.rejects(() => dispatchIpc(app, "approval-presented", { conversationId: shown, requestIds: ["nope"] }), /Request id/);
  await assert.rejects(
    () => dispatchIpc(app, "approval-presented", { conversationId: shown, requestIds: Array.from({ length: 9 }, () => uuid()) }),
    /at most 8/,
  );
  const ignored = await dispatchIpc(app, "approval-presented", { conversationId: other, requestIds: [uuid()] });
  assert.equal(ignored.focusedConversationId, shown);
  assert.equal(app.presentedAt.size, 0);
  const empty = await dispatchIpc(app, "approval-presented", { conversationId: shown, requestIds: [] });
  assert.equal(empty.conversation.id, shown);
});
