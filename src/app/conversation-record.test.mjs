import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  DEFAULT_TITLE,
  cleanTitle,
  isConversationId,
  mergeTranscript,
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

test("normalizeConversation keeps a long transcript in order", () => {
  const messages = Array.from({ length: 210 }, (_, index) => ({
    id: `m${index + 1}`,
    role: index % 2 ? "assistant" : "user",
    createdAt: index,
    content: `message ${index + 1}`,
    status: "complete",
  }));
  const record = normalizeConversation({
    version: 1,
    id: randomUUID(),
    provider: "cursor",
    title: "Long",
    createdAt: 1,
    status: "ended",
    messages,
  });
  assert.equal(record.messages.length, 210);
  assert.equal(record.messages[0].id, "m1");
  assert.equal(record.messages[119].content, "message 120");
  assert.equal(record.messages.at(-1).id, "m210");
});

test("mergeTranscript appends new ids and never drops earlier messages", () => {
  const previous = {
    id: "11111111-1111-4111-8111-111111111111",
    messages: [
      { id: "m1", role: "user", content: "one", status: "complete" },
      { id: "m2", role: "assistant", content: "two", status: "streaming" },
    ],
  };
  const incoming = {
    id: previous.id,
    title: "Kept",
    status: "active",
    messages: [
      { id: "m2", role: "assistant", content: "two plus", status: "complete" },
      { id: "m3", role: "user", content: "three", status: "complete" },
    ],
  };
  const merged = mergeTranscript(previous, incoming);
  assert.deepEqual(merged.messages.map((message) => [message.id, message.status, message.content]), [
    ["m1", "complete", "one"],
    ["m2", "complete", "two plus"],
    ["m3", "complete", "three"],
  ]);
  assert.equal(merged.title, "Kept");
  assert.equal(mergeTranscript({ id: "other", messages: previous.messages }, incoming), incoming);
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


test("normalized assistant steps survive local History without raw command payloads", () => {
  const record = normalizeConversation({
    version: 1, id: randomUUID(), provider: "cursor", status: "ended",
    messages: [
      { id: "m1", role: "assistant", createdAt: 10, content: "Done", status: "complete",
        steps: [
          { id: "tool-1", title: "Read README.md", kind: "read", status: "completed", rawInput: { secret: "do-not-store" } },
          { id: "tool-2", title: "sk-123456789012345678901234", kind: "execute", status: "denied", command: "rm -rf /" },
          { id: "bad", title: "Unclear", status: "unknown", nested: { secret: "hidden" } },
        ],
      },
      { id: "m2", role: "user", createdAt: 11, content: "thanks", status: "complete", steps: [{ id: "no", title: "Never" }] },
    ],
  }, { redact: true });
  assert.deepEqual(record.messages[0].steps.map((s) => s.status), ["completed", "denied", "updated"]);
  assert.match(record.messages[0].steps[1].title, /REDACTED/);
  assert.equal(record.messages[1].steps, undefined);
  const serialized = JSON.stringify(record);
  assert.doesNotMatch(serialized, /do-not-store|rawInput|rm -rf|nested|hidden|command/);
});
