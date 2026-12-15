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
