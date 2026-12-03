import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ContextKind } from "./context-kind.mjs";
import { contextLabel, ensureGeneralChatDirectory, generalChatDirectory, startContext } from "./general-chat.mjs";

test("the general-chat folder lives under userData", () => {
  const userData = mkdtempSync(join(tmpdir(), "deskpet-user-data-"));
  assert.equal(generalChatDirectory(userData), join(userData, "general-chat"));
  assert.equal(generalChatDirectory(`${userData}/./x/..`), join(userData, "general-chat"));
  assert.throws(() => generalChatDirectory("relative/path"), /absolute/);
  assert.throws(() => generalChatDirectory(""), /unavailable/);
  assert.throws(() => generalChatDirectory(null), /unavailable/);
});

test("the general-chat folder is created when needed and returned as a canonical path", () => {
  const userData = mkdtempSync(join(tmpdir(), "deskpet-user-data-"));
  const target = generalChatDirectory(userData);
  assert.equal(existsSync(target), false);
  const created = ensureGeneralChatDirectory(target);
  assert.equal(created, realpathSync(target));
  assert.equal(existsSync(target), true);
  assert.equal(ensureGeneralChatDirectory(target), created);
});

test("an unusable general-chat path is refused instead of falling back elsewhere", () => {
  const userData = mkdtempSync(join(tmpdir(), "deskpet-user-data-"));
  const file = join(userData, "general-chat");
  writeFileSync(file, "x");
  assert.throws(() => ensureGeneralChatDirectory(file), /could not create|not accessible/);
  assert.throws(() => ensureGeneralChatDirectory(null), /not configured/);
  assert.throws(() => ensureGeneralChatDirectory("general-chat"), /not configured/);
});

test("the context label is General chat or the folder name, never the full path", () => {
  assert.equal(contextLabel(null), "General chat");
  assert.equal(contextLabel(join(tmpdir(), "projects", "DeskPet")), "DeskPet");
});

test("a start uses the context the conversation recorded, once it has a folder", () => {
  const recorded = { kind: ContextKind.PROJECT, cwd: "/work/alpha", label: "alpha" };
  assert.deepEqual(startContext(recorded, "/work/alpha", "/work/beta"), { kind: ContextKind.PROJECT, cwd: "/work/alpha", label: "alpha" });
  // Anything but a project reads as General chat, whatever is picked now.
  const general = { kind: "unknown", cwd: "/data/general-chat", label: "General chat" };
  assert.equal(startContext(general, "/data/general-chat", "/work/beta").kind, ContextKind.GENERAL);
});

test("without a recorded folder, a start uses the project picked now, or General chat", () => {
  assert.deepEqual(startContext(null, "/work/beta", "/work/beta"), { kind: ContextKind.PROJECT, cwd: "/work/beta", label: "beta" });
  assert.deepEqual(startContext({ label: "Draft" }, "/work/beta", "/work/beta"), { kind: ContextKind.PROJECT, cwd: "/work/beta", label: "beta" });
  assert.deepEqual(startContext(undefined, "/data/general-chat", null), { kind: ContextKind.GENERAL, cwd: "/data/general-chat", label: "General chat" });
});
