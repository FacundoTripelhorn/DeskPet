import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CONVERSATION_VERSION } from "./conversation-record.mjs";
import { StoreErrorCode } from "./conversation-files.mjs";
import { HistoryStatus, readForMerge } from "./conversation-load.mjs";
import { ConversationStore } from "./conversation-store.mjs";
import { NOT_IN_HISTORY } from "./conversation-writes.mjs";

function tempDir() {
  return mkdtempSync(join(tmpdir(), "deskpet-store-parts-"));
}

test("a missing folder loads as an empty history", async () => {
  const store = new ConversationStore({ directory: join(tempDir(), "absent") });
  const result = await store.load();
  assert.equal(result.status, HistoryStatus.EMPTY);
  assert.deepEqual(result.conversations, []);
  assert.equal((await store.load()).status, HistoryStatus.OK);
});

test("a merge never reads over a file from a newer DeskPet or a file for another id", async () => {
  const directory = tempDir();
  const store = new ConversationStore({ directory });
  const newer = randomUUID();
  writeFileSync(join(directory, `${newer}.json`), JSON.stringify({ version: CONVERSATION_VERSION + 1, id: newer }));
  await assert.rejects(() => readForMerge(store, newer), { code: StoreErrorCode.NEWER });
  const misnamed = randomUUID();
  writeFileSync(join(directory, `${misnamed}.json`), JSON.stringify({ version: CONVERSATION_VERSION, id: randomUUID() }));
  await assert.rejects(() => readForMerge(store, misnamed), { code: StoreErrorCode.INVALID });
  assert.equal(await readForMerge(store, randomUUID()), null);
});

test("edits to a conversation that is not in History are refused before anything is queued", async () => {
  const store = new ConversationStore({ directory: tempDir() });
  const id = randomUUID();
  for (const edit of [() => store.rename(id, "x"), () => store.markRead(id), () => store.remove(id), () => store.rename("../escape", "x")]) {
    await assert.rejects(edit, { message: NOT_IN_HISTORY });
  }
});

function conversation(id, messages, unreadMessageIds) {
  return {
    version: CONVERSATION_VERSION, id, title: "Plan", titleSource: "auto", provider: "cursor", providerSessionId: null,
    context: { kind: "general", cwd: null, label: "General chat" }, createdAt: 1_000, updatedAt: 1_000 + messages.length,
    status: "ended", messages, unreadMessageIds,
  };
}

const reply = (id, at) => ({ id, role: "assistant", createdAt: at, content: `Reply ${id}`, status: "complete" });

test("a save that arrives while a waiting copy is marked read is kept, whenever it lands", async () => {
  for (let hops = 0; hops < 6; hops += 1) {
    const store = new ConversationStore({ directory: tempDir(), delayMs: 60_000 });
    await store.load();
    const id = randomUUID();
    const first = [{ id: "u1", role: "user", createdAt: 1_000, content: "Hi", status: "complete" }, reply("r1", 1_001)];
    await store.save(conversation(id, first, []), { immediate: true });
    void store.save(conversation(id, first, ["r1"]));
    const marked = store.markRead(id, null);
    let hop = Promise.resolve();
    for (let index = 0; index < hops; index += 1) hop = hop.then(() => {});
    await hop;
    void store.save(conversation(id, [...first, reply("r2", 1_002)], ["r1", "r2"]));
    await marked;
    await store.flush();
    const saved = await store.read(id);
    assert.deepEqual(saved?.messages.map((message) => message.id), ["u1", "r1", "r2"], `after ${hops} hops`);
  }
});
