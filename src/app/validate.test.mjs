import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { validateConversationRef, validateDirectory, validateMove, validateOpen, validatePrompt, validateRename } from "./validate.mjs";

test("prompt validation accepts text and rejects everything else", () => {
  assert.equal(validatePrompt({ text: "  hello  " }), "hello");
  assert.throws(() => validatePrompt(null), /object/);
  assert.throws(() => validatePrompt([]), /object/);
  assert.throws(() => validatePrompt({ text: "hi", cwd: "/tmp" }), /only accepts text/);
  assert.throws(() => validatePrompt({ command: "cmd" }), /only accepts text/);
  assert.throws(() => validatePrompt({ text: 1 }), /string/);
  assert.throws(() => validatePrompt({ text: "   " }), /empty/);
  assert.throws(() => validatePrompt({ text: "bad\u0000text" }), /invalid/);
  assert.throws(() => validatePrompt({ text: "x".repeat(32_001) }), /too long/);
});

test("pet movement validation accepts only finite coordinates", () => {
  assert.deepEqual(validateMove({ y: 10.2, x: 4.4 }), { x: 4, y: 10 });
  assert.throws(() => validateMove({ x: 1, y: 2, shell: "cmd" }), /only accepts x and y/);
  assert.throws(() => validateMove({ x: Number.NaN, y: 1 }), /finite/);
  assert.throws(() => validateMove({ x: Infinity, y: 1 }), /finite/);
  assert.throws(() => validateMove({ x: 100_001, y: 0 }), /out of range/);
  assert.throws(() => validateMove(null), /object/);
});

test("panel open validation accepts only a boolean", () => {
  assert.equal(validateOpen({ open: false }), false);
  assert.throws(() => validateOpen({ open: "yes" }), /boolean/);
  assert.throws(() => validateOpen({ open: true, quit: true }), /only accepts open/);
});

test("conversation refs are UUIDs only, and rename titles are cleaned", () => {
  const id = randomUUID();
  assert.equal(validateConversationRef({ id }), id);
  assert.equal(validateConversationRef({ id: null }, { allowNull: true }), null);
  assert.throws(() => validateConversationRef({ id: null }), /invalid/);
  assert.throws(() => validateConversationRef({ id: "C:\\\\Users\\\\me\\\\secrets.json" }), /invalid/);
  assert.throws(() => validateConversationRef({ id, path: "/tmp" }), /only accepts id/);
  assert.deepEqual(validateRename({ id, title: "  Weekly\nplan " }), { id, title: "Weekly plan" });
  assert.throws(() => validateRename({ id, title: "   " }), /empty/);
  assert.throws(() => validateRename({ id }), /only accepts id and title/);
});

test("directory validation accepts an existing absolute directory", () => {
  const directory = mkdtempSync(join(tmpdir(), "deskpet-"));
  assert.equal(validateDirectory(directory), directory);
  const file = join(directory, "note.txt");
  writeFileSync(file, "nope");
  assert.throws(() => validateDirectory(file), /not a directory/);
  assert.throws(() => validateDirectory("relative/project"), /absolute/);
  assert.throws(() => validateDirectory(`${directory}\u0000`), /invalid/);
  assert.throws(() => validateDirectory(join(directory, "missing")), /does not exist/);
});
