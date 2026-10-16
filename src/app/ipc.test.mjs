import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DeskPetController } from "./controller.mjs";
import { dispatchIpc } from "./ipc.mjs";

function controller() {
  return new DeskPetController({
    resolveLaunch: () => {
      throw new Error("Cursor CLI `agent` was not found on PATH.");
    },
    spawnImpl: () => {
      throw new Error("spawn is not part of IPC validation");
    },
  });
}

test("IPC rejects unknown actions and renderer-supplied paths", async () => {
  const app = controller();
  let chose = false;
  await assert.rejects(() => dispatchIpc(app, "exec", { command: "calc.exe" }), /Unknown IPC action/);
  await assert.rejects(() => dispatchIpc(app, "send-prompt", { text: "hi", shell: "cmd" }), /only accepts text/);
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
  await assert.rejects(() => dispatchIpc(app, "send-prompt", { text: "" }), /empty/);
  await assert.rejects(() => dispatchIpc(app, "send-prompt", { text: "bad\u0000" }), /invalid/);
  await assert.rejects(() => dispatchIpc(app, "send-prompt", { text: 12 }), /string/);
  await assert.rejects(() => dispatchIpc(app, "send-prompt", null), /object/);
  await assert.rejects(() => dispatchIpc(app, "send-prompt", { text: "hello" }), /Create a Cursor session first/);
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
  await assert.rejects(() => dispatchIpc(app, "set-desktop-previews", { enabled: "no" }), /boolean/);
  await assert.rejects(() => dispatchIpc(app, "set-desktop-previews", { enabled: false, leak: true }), /only accepts enabled/);
  const hidden = await dispatchIpc(app, "set-desktop-previews", { enabled: false });
  assert.equal(hidden.desktopPreviews, false);
  const shown = await dispatchIpc(app, "set-desktop-previews", { enabled: true });
  assert.equal(shown.desktopPreviews, true);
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

test("snapshot and cancel actions do not accept a payload", async () => {
  const app = controller();
  await assert.rejects(() => dispatchIpc(app, "get-snapshot", { transcript: "fake" }), /does not accept input/);
  await assert.rejects(() => dispatchIpc(app, "cancel", { sessionId: "other" }), /does not accept input/);
  await assert.rejects(() => dispatchIpc(app, "refresh-status", { token: "secret" }), /does not accept input/);
  const snapshot = await dispatchIpc(app, "get-snapshot", undefined);
  assert.equal(snapshot.cli.available, false);
});
