import assert from "node:assert/strict";
import { test } from "node:test";
import { EventStream, ProviderEvent } from "./adapter-events.mjs";
import { Method, onAgentMessage } from "./adapter-protocol.mjs";

test("an iterator reads what is buffered, waits for more, and ends once the stream is closed", async () => {
  const stream = new EventStream();
  stream.emit({ type: ProviderEvent.RUN_STARTED });
  const seen = [];
  const reading = (async () => {
    for await (const event of stream.iterate()) seen.push(event.type);
  })();
  await new Promise((resolveTick) => setImmediate(resolveTick));
  stream.emit({ type: ProviderEvent.RUN_COMPLETED });
  stream.close();
  await reading;
  assert.deepEqual(seen, [ProviderEvent.RUN_STARTED, ProviderEvent.RUN_COMPLETED]);
});

test("a throwing listener does not stop the others", () => {
  const stream = new EventStream();
  const seen = [];
  stream.subscribe(() => {
    throw new Error("listener failed");
  });
  const unsubscribe = stream.subscribe((event) => seen.push(event.type));
  stream.emit({ type: ProviderEvent.RUN_STARTED });
  unsubscribe();
  stream.emit({ type: ProviderEvent.RUN_COMPLETED });
  assert.deepEqual(seen, [ProviderEvent.RUN_STARTED]);
});

function fakeAdapter() {
  const sent = [];
  return {
    sent,
    busy: false,
    sessionId: "",
    connection: {
      noteActivity: () => false,
      respond: (id, result) => sent.push({ id, result }),
      respondError: (id, code) => sent.push({ id, code }),
    },
    emit: () => assert.fail("nothing to emit"),
  };
}

test("Cursor's interactive extensions are refused, its notifications ignored, and anything else is not found", () => {
  const adapter = fakeAdapter();
  onAgentMessage(adapter, { id: 1, method: Method.ASK_QUESTION });
  onAgentMessage(adapter, { id: 2, method: Method.CREATE_PLAN });
  onAgentMessage(adapter, { method: "cursor/update_todos" });
  onAgentMessage(adapter, { id: 3, method: "fs/read_text_file" });
  assert.deepEqual(adapter.sent.map((answer) => answer.result?.outcome?.outcome ?? answer.code), ["skipped", "rejected", -32601]);
});
