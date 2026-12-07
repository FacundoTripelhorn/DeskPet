import assert from "node:assert/strict";
import { basename } from "node:path";
import test from "node:test";
import { directory, finish, handshake, liveRow, shippedController } from "./concurrent-fixture.mjs";
import { createFakeAgent, waitFor } from "./fake-cursor-agent.mjs";
import { dispatchIpc } from "./ipc.mjs";

/*
 * A start that fails while it is on screen again, after another folder was chosen for a new
 * draft: its own folder comes back, so an immediate retry never runs in the other project.
 */

test("a start that fails after focus went back to it retries at once in its own folder", async () => {
  const agent = createFakeAgent();
  const controller = shippedController(agent);
  try {
    const folderA = directory("failed-focus-a");
    await controller.switchContext(folderA);
    controller.setPanelOpen(true);
    const idA = controller.snapshot().conversation.id;
    const sending = dispatchIpc(controller, "send-prompt", { conversationId: idA, text: "Start A" });
    await waitFor(() => agent.spawnCount === 1, "spawn A");
    await dispatchIpc(controller, "new-conversation");
    await controller.switchContext(directory("failed-focus-b"));
    // Back on A before its start fails: no failed-start entry exists yet to restore its folder.
    await dispatchIpc(controller, "select-conversation", { id: idA });
    const child = agent.children[0];
    await handshake(child);
    await waitFor(() => child.count("session/new") > 0, "session/new");
    child.fail(child.last("session/new").id, { code: -32603, message: "session/new failed" });
    await assert.rejects(sending, (error) => error.unsent === true);
    await waitFor(() => controller.manager.used === 0, "slot freed");

    // Still on A, without selecting it again: it shows and retries in A's folder.
    const shown = controller.snapshot();
    assert.equal(shown.conversation.id, idA);
    assert.equal(shown.context.label, basename(folderA));
    assert.equal(liveRow(shown, idA)?.status, "start-failed");
    const retry = dispatchIpc(controller, "send-prompt", { conversationId: idA, text: "Start A again" });
    await waitFor(() => agent.spawnCount === 2, "a fresh process for A");
    const next = agent.children[1];
    assert.equal(next.cwd, child.cwd);
    await handshake(next);
    await waitFor(() => next.count("session/new") > 0, "session/new again");
    next.reply(next.last("session/new").id, { sessionId: "sess-a" });
    await waitFor(() => next.count("session/prompt") > 0, "A's message reaches Cursor");
    finish(next);
    await retry;
  } finally {
    await controller.shutdown();
  }
});
