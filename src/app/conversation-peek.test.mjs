import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { promises as fsPromises, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CONVERSATION_VERSION } from "./conversation-record.mjs";
import { peekUnread, writtenSince } from "./conversation-peek.mjs";

/**
 * A saved conversation with one finished reply, unread or not.
 * @param {string} id
 * @param {{ unread: boolean }} options
 */
function savedConversation(id, { unread }) {
  const reply = { id: "reply-1", role: "assistant", content: "Done.", status: "complete", createdAt: 2 };
  return {
    version: CONVERSATION_VERSION,
    id,
    provider: "cursor",
    createdAt: 1,
    updatedAt: 2,
    messages: [{ id: "ask-1", role: "user", content: "Fix it", status: "complete", createdAt: 1 }, reply],
    ...(unread ? { unreadMessageIds: [reply.id] } : {}),
  };
}

/**
 * Write `value` as JSON to a fresh file and return its path.
 * @param {unknown} value
 * @returns {string}
 */
function fileWith(value) {
  const file = join(mkdtempSync(join(tmpdir(), "deskpet-peek-")), "saved.json");
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
}

test("peekUnread counts the unread replies of a usable file and answers null for anything else", async () => {
  const id = randomUUID();
  assert.equal(await peekUnread(fsPromises, fileWith(savedConversation(id, { unread: true })), id), 1);
  assert.equal(await peekUnread(fsPromises, fileWith(savedConversation(id, { unread: false })), id), 0);
  assert.equal(await peekUnread(fsPromises, fileWith(savedConversation(id, { unread: true })), randomUUID()), null, "another conversation's file");
  assert.equal(await peekUnread(fsPromises, fileWith({ ...savedConversation(id, { unread: true }), version: CONVERSATION_VERSION + 1 }), id), null, "a newer format");
  assert.equal(await peekUnread(fsPromises, fileWith("{ not json"), id), null, "not JSON");
  assert.equal(await peekUnread(fsPromises, join(mkdtempSync(join(tmpdir(), "deskpet-peek-")), "gone.json"), id), null, "missing");
});

test("writtenSince is true only for a file changed at or after a known index time", async () => {
  const file = fileWith(savedConversation(randomUUID(), { unread: false }));
  const { mtimeMs } = await fsPromises.stat(file);
  assert.equal(await writtenSince(fsPromises, file, mtimeMs), true);
  assert.equal(await writtenSince(fsPromises, file, mtimeMs - 1000), true);
  assert.equal(await writtenSince(fsPromises, file, mtimeMs + 1000), false);
  assert.equal(await writtenSince(fsPromises, file, null), false, "an unknown index time");
  assert.equal(await writtenSince(fsPromises, `${file}.missing`, mtimeMs), false, "an unknown file time");
});
