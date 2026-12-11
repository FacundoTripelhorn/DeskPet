import assert from "node:assert/strict";
import test from "node:test";
import { activeNow, armEndSession, headerEndSession, historyRows } from "../renderer/active-now.mjs";
import { composerState } from "../renderer/composer.mjs";
import { beginTurn, controllerFor, directory, finish, liveRow, withStore } from "./concurrent-fixture.mjs";
import { NOT_ON_SCREEN } from "./controller.mjs";
import { createFakeAgent, waitFor } from "./fake-cursor-agent.mjs";
import { dispatchIpc } from "./ipc.mjs";
import { LiveStatus } from "./live-status.mjs";

/*
 * The panel header's End session…, the composer's New chat during a reply and History beside
 * Active now, against real runtimes and fake ACP children. The panel's own helpers read main's
 * snapshots, and what they send goes through `dispatchIpc` exactly as the panel sends it.
 */

test("End session from the header ends only the shown runtime instance, stopping the reply it named", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const a = await beginTurn(controller, agent, directory("header-a"), "Task A", "sess-a");
    const b = await beginTurn(controller, agent, directory("header-b"), "Task B", "sess-b");
    controller.setPanelOpen(true);

    // B is on screen: the header offers to end B, never A.
    let shown = controller.snapshot();
    assert.equal(headerEndSession(shown), b.id);
    const staleForB = armEndSession(headerEndSession(shown), shown);
    assert.deepEqual(staleForB, { conversationId: b.id, sessionId: shown.activeSessionId, stopRunning: true });

    // → A. A confirmation made for B no longer matches what is shown, and main refuses it.
    shown = await dispatchIpc(controller, "select-conversation", { id: a.id });
    assert.equal(headerEndSession(shown), a.id);
    await assert.rejects(dispatchIpc(controller, "end-session", staleForB), (error) => error.message === NOT_ON_SCREEN);
    assert.equal(b.child.count("session/cancel"), 0);

    // The header's confirmation for A: working, so it names the reply it stops.
    const confirm = armEndSession(headerEndSession(shown), shown);
    assert.deepEqual(confirm, { conversationId: a.id, sessionId: shown.activeSessionId, stopRunning: true });
    const ending = dispatchIpc(controller, "end-session", confirm);
    await waitFor(() => a.child.count("session/cancel") > 0, "A cancelled");
    a.child.reply(a.child.last("session/prompt").id, { stopReason: "cancelled" });
    shown = await ending;
    await waitFor(() => !controller.manager.runtimes.has(a.id), "A released");

    // A stays on screen, ended: nothing more to end there. B kept running, untouched.
    assert.equal(shown.conversation.id, a.id);
    assert.equal(headerEndSession(controller.snapshot()), null);
    assert.equal(liveRow(controller.snapshot(), b.id)?.status, LiveStatus.WORKING);
    assert.equal(b.child.count("session/cancel"), 0);
    assert.equal(b.child.exited, false);
    finish(b.child);
    await b.pending;
  } finally {
    await controller.shutdown();
  }
});

test("New chat during a reply only moves focus to a draft, and History lists the working one once", async () => {
  const agent = createFakeAgent();
  const { controller } = withStore(agent);
  try {
    await controller.loadHistory();
    const a = await beginTurn(controller, agent, directory("header-new"), "Task A", "sess-a");
    controller.setPanelOpen(true);
    let shown = controller.snapshot();
    assert.equal(composerState(shown, "").canStartNew, true, "New chat is enabled while A works");
    // Only A is live and on screen: no Active now, and History keeps A's ordinary row.
    assert.equal(activeNow(shown).visible, false);
    assert.equal(historyRows(shown).items.some((item) => item.id === a.id), true);

    shown = await dispatchIpc(controller, "new-conversation");
    assert.notEqual(shown.conversation.id, a.id);
    assert.equal(headerEndSession(shown), null, "a draft has nothing to end");
    assert.equal(a.child.count("session/cancel"), 0);
    assert.equal(liveRow(shown, a.id)?.status, LiveStatus.WORKING);
    // A works behind the draft: it is in Active now, and not repeated in the list below.
    assert.equal(activeNow(shown).visible, true);
    assert.equal(shown.history.items.some((item) => item.id === a.id), true);
    assert.equal(historyRows(shown).items.some((item) => item.id === a.id), false);
    finish(a.child);
    await a.pending;
  } finally {
    await controller.shutdown();
  }
});

test("the only live conversation offers End session in the header, and New chat opens a draft beside its reply", async () => {
  const agent = createFakeAgent();
  const controller = controllerFor(agent);
  try {
    const a = await beginTurn(controller, agent, directory("header-single"), "Task A", "sess-a");
    controller.setPanelOpen(true);
    let shown = controller.snapshot();
    assert.equal(shown.capacity.used, 1);
    assert.equal(headerEndSession(shown), a.id);
    assert.equal(composerState(shown, "").canStartNew, true, "the reply does not hold New chat back");

    shown = await dispatchIpc(controller, "new-conversation");
    assert.notEqual(shown.conversation.id, a.id, "a draft is on screen");
    assert.equal(liveRow(shown, a.id)?.status, LiveStatus.WORKING, "A keeps working behind it");
    assert.equal(a.child.count("session/cancel"), 0);
    assert.equal(a.child.exited, false);

    finish(a.child);
    await a.pending;
    shown = await dispatchIpc(controller, "select-conversation", { id: a.id });
    assert.equal(headerEndSession(shown), a.id);
    assert.equal(composerState(shown, "").canStartNew, true);
  } finally {
    await controller.shutdown();
  }
});
