import assert from "node:assert/strict";
import test from "node:test";
import { reviveConversation } from "./conversation-transcript.mjs";
import { ConversationStatus, MessageStatus } from "./conversation-status.mjs";

const REPLY_ID = "reply";
const PROMPT_ID = "prompt";

/** @param {string} status @param {{ id: string, status: string }[]} messages */
function record(status, messages) {
  return /** @type {import("./conversation-record.mjs").Conversation} */ (/** @type {unknown} */ ({ status, messages }));
}

test("an active conversation saved mid-turn comes back interrupted, its reply interrupted and its prompt unsent", () => {
  const saved = record(ConversationStatus.ACTIVE, [
    { id: PROMPT_ID, status: MessageStatus.QUEUED },
    { id: REPLY_ID, status: MessageStatus.STREAMING },
  ]);
  const { record: revived, changed } = reviveConversation(saved);
  assert.equal(changed, true);
  assert.equal(revived.status, ConversationStatus.INTERRUPTED);
  assert.deepEqual(revived.messages.map((message) => message.status), [MessageStatus.UNSENT, MessageStatus.INTERRUPTED]);
});

test("an active conversation saved between turns comes back ended, and an ended one is left alone", () => {
  const idle = [{ id: REPLY_ID, status: MessageStatus.COMPLETE }];
  assert.equal(reviveConversation(record(ConversationStatus.ACTIVE, idle)).record.status, ConversationStatus.ENDED);
  const ended = record(ConversationStatus.ENDED, idle);
  assert.deepEqual(reviveConversation(ended), { record: ended, changed: false });
});
