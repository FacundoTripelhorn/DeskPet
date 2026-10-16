import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  DEFAULT_TITLE,
  cleanTitle,
  isConversationId,
  migrateConversation,
  normalizeConversation,
  reviveConversation,
  titleFromText,
} from "./conversation-record.mjs";

test("titles come from the first user message, deterministically and cleanly cut", () => {
  assert.equal(titleFromText("Plan the week"), "Plan the week");
  assert.equal(titleFromText("  Fix\n\nthe   build \t now "), "Fix the build now");
  const long = "Please help me refactor the payment module so that retries are idempotent and logged";
  const title = titleFromText(long);
  assert.equal(title, titleFromText(long));
  assert.ok(title.length <= 61);
  assert.ok(title.endsWith("…"));
  assert.equal(title.includes("idempo"), false, "cut at a word boundary");
  assert.equal(titleFromText("x".repeat(200)), `${"x".repeat(60)}…`);
  assert.equal(titleFromText("   "), DEFAULT_TITLE);
  assert.equal(titleFromText("Use Bearer abc.def.ghi please"), "Use Bearer [REDACTED] please");
});

test("a user title is one bounded line and never empty", () => {
  assert.equal(cleanTitle("  Weekly\nplan  "), "Weekly plan");
  assert.equal(cleanTitle(""), null);
  assert.equal(cleanTitle("   "), null);
  assert.equal(cleanTitle(42), null);
  assert.ok(cleanTitle("word ".repeat(40)).length <= 80);
});

test("conversation ids are UUIDs only", () => {
  assert.equal(isConversationId(randomUUID()), true);
  for (const bad of ["", "../index", "index", `${randomUUID()}/x`, null, 7]) assert.equal(isConversationId(bad), false);
});

test("an unknown message status never becomes a finished turn", () => {
  const record = normalizeConversation({
    version: 1,
    id: randomUUID(),
    provider: "cursor",
    title: "x",
    createdAt: 10,
    updatedAt: 5,
    status: "connected",
    context: { kind: "weird", cwd: "relative/path" },
    messages: [
      { role: "assistant", content: "half", status: "done?" },
      { role: "user", content: "hi", status: "sent?" },
      { role: "system", content: "nope", status: "complete" },
      { role: "user", content: 5, status: "complete" },
    ],
  });
  assert.deepEqual(record.messages.map((message) => [message.role, message.status]), [["assistant", "interrupted"], ["user", "unsent"]]);
  assert.equal(record.status, "ended");
  assert.equal(record.updatedAt, 10);
  assert.deepEqual(record.context, { kind: "general", cwd: null, label: "General chat" });
  assert.equal(record.providerSessionId, null);
});

test("only version 1 files are read; a newer version is not migrated down", () => {
  const base = { version: 1, id: randomUUID(), provider: "cursor", messages: [] };
  assert.equal(migrateConversation(base), base);
  assert.equal(migrateConversation({ ...base, version: 2 }), null);
  assert.equal(normalizeConversation({ ...base, version: 0 }), null);
  assert.equal(normalizeConversation({ ...base, provider: "claude" }), null);
});

test("reviving a finished conversation changes nothing", () => {
  const record = normalizeConversation({
    version: 1,
    id: randomUUID(),
    provider: "cursor",
    status: "ended",
    messages: [{ id: "1", role: "user", content: "hi", status: "complete" }],
  });
  const revived = reviveConversation(record);
  assert.equal(revived.changed, false);
  assert.equal(revived.record, record);
});
