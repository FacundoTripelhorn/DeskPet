import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeskPetController } from "./controller.mjs";
import { ConversationStore } from "./conversation-store.mjs";
import { INIT_RESULT, waitFor } from "./fake-cursor-agent.mjs";
import { SHIPPED_MAX_LIVE_SESSIONS } from "./session-limits.mjs";

/*
 * Shared by the concurrent-session controller tests: several real runtimes driven by fake ACP
 * children (`createFakeAgent`), in temporary folders. No network, no real Cursor.
 */

/**
 * @typedef {{
 *   cwd: string | null,
 *   exited: boolean,
 *   count(method: string): number,
 *   last(method: string): { id: number, params?: Record<string, unknown> },
 *   reply(id: number, result: unknown): void,
 *   notify(method: string, params: unknown): void,
 * }} FakeChild
 * @typedef {{ spawn(cwd: string): FakeChild, spawnCount: number, children: FakeChild[] }} FakeAgent
 * @typedef {{ messages: Array<{ content: string }> }} SnapshotLike
 */

export const OPTIONS = [
  { optionId: "allow-once", kind: "allow_once" },
  { optionId: "reject-once", kind: "reject_once" },
];

/** @param {string} name */
export function directory(name) {
  return mkdtempSync(join(tmpdir(), `deskpet-concurrent-${name}-`));
}

/**
 * @param {FakeAgent} agent
 * @param {Record<string, unknown>} [overrides]
 */
export function controllerFor(agent, overrides = {}) {
  return new DeskPetController({
    timeoutMs: 1500,
    resolveLaunch: () => ({ command: "agent", args: ["acp"], note: "direct-binary" }),
    spawnImpl: (/** @type {string} */ cwd) => agent.spawn(cwd),
    generalChatDirectory: join(directory("general"), "general-chat"),
    maxLiveSessions: 2,
    previewMs: 0,
    ...overrides,
  });
}

/**
 * A controller with the limit the app ships.
 * @param {FakeAgent} agent
 */
export function shippedController(agent) {
  return controllerFor(agent, { maxLiveSessions: SHIPPED_MAX_LIVE_SESSIONS });
}

/**
 * The snapshot's Active now row for a conversation.
 * @template {{ conversationId: string }} Row
 * @param {{ live: Row[] }} snapshot
 * @param {string} id
 * @returns {Row | undefined}
 */
export function liveRow(snapshot, id) {
  return snapshot.live.find((row) => row.conversationId === id);
}

/**
 * @param {FakeAgent} agent
 * @param {Record<string, unknown>} [overrides]
 */
export function withStore(agent, overrides = {}) {
  const root = directory("store");
  const store = new ConversationStore({ directory: join(root, "conversations"), delayMs: 0 });
  const controller = controllerFor(agent, { conversationStore: store, ...overrides });
  return { controller, store, root };
}

/** @param {FakeChild} child */
export async function handshake(child) {
  await waitFor(() => child.count("initialize") > 0, "initialize");
  child.reply(child.last("initialize").id, INIT_RESULT);
  await waitFor(() => child.count("authenticate") > 0, "authenticate");
  child.reply(child.last("authenticate").id, {});
}

/**
 * Start a project turn and leave `session/prompt` unanswered.
 * @param {DeskPetController} controller
 * @param {FakeAgent} agent
 * @param {string} folder
 * @param {string} prompt
 * @param {string} sessionId
 */
export async function beginTurn(controller, agent, folder, prompt, sessionId) {
  await controller.switchContext(folder);
  const before = agent.spawnCount;
  const pending = controller.sendPrompt(prompt);
  await waitFor(() => agent.spawnCount > before, "spawn");
  const child = agent.children[before];
  await handshake(child);
  await waitFor(() => child.count("session/new") > 0, "session/new");
  child.reply(child.last("session/new").id, { sessionId });
  await waitFor(() => child.count("session/prompt") > 0, "session/prompt");
  const id = controller.snapshot().conversation.id;
  // Shutdown may reject a turn that is still open. A handler here keeps that expected.
  pending.catch(() => {});
  return { pending, child, id, sessionId, folder };
}

/**
 * @param {FakeChild} child
 * @param {string} sessionId
 * @param {string} text
 */
export function stream(child, sessionId, text) {
  child.notify("session/update", {
    sessionId,
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
  });
}

/**
 * @param {FakeChild} child
 * @param {string} sessionId
 * @param {string} toolCallId
 * @param {string} title
 */
export function tool(child, sessionId, toolCallId, title) {
  child.notify("session/update", {
    sessionId,
    update: { sessionUpdate: "tool_call", toolCallId, kind: "read", title, status: "pending" },
  });
}

/** @param {FakeChild} child */
export function finish(child) {
  child.reply(child.last("session/prompt").id, { stopReason: "end_turn" });
}

/**
 * @param {FakeChild} child
 * @param {string} sessionId
 * @param {string} toolCallId
 * @param {string} command
 */
export function describeCommand(child, sessionId, toolCallId, command) {
  child.notify("session/update", {
    sessionId,
    update: {
      sessionUpdate: "tool_call",
      toolCallId,
      kind: "execute",
      title: `\`${command}\``,
      status: "pending",
      rawInput: { command },
    },
  });
}

/** @param {SnapshotLike} snapshot */
export const texts = (snapshot) => snapshot.messages.map((message) => message.content).join("\n");
