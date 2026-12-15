import { statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { cleanTitle, isConversationId } from "./conversation-record.mjs";

const MAX_PROMPT = 32_000;
const MAX_COORD = 100_000;
const MAX_TITLE_INPUT = 500;

/**
 * @param {unknown} payload
 * @param {string[]} keys
 * @param {string} label
 */
function exactObject(payload, keys, label) {
  if (payload == null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error(`${label} payload must be an object.`);
  }
  const actual = Object.keys(payload);
  if (actual.length !== keys.length || !keys.every((key) => actual.includes(key))) {
    throw new Error(`${label} payload only accepts ${keys.join(" and ")}.`);
  }
}

/**
 * A conversation is named only by its DeskPet id; never by a path. `null` means the active one.
 * @param {any} payload Untrusted renderer input, checked at runtime.
 */
export function validateConversationRef(payload, { allowNull = false } = {}) {
  exactObject(payload, ["id"], "Conversation");
  if (payload.id === null && allowNull) return null;
  if (!isConversationId(payload.id)) throw new Error("Conversation id is invalid.");
  return payload.id;
}

/**
 * A UUID-only selector for a waiting message, never arbitrary prompt content.
 * @param {any} payload Untrusted renderer input, checked at runtime.
 */
export function validateQueuedMessageRef(payload) {
  exactObject(payload, ["conversationId", "id"], "Queued message");
  if (!isConversationId(payload.conversationId)) throw new Error("Conversation id is invalid.");
  if (!isConversationId(payload.id)) throw new Error("Queued message id is invalid.");
  return { conversationId: payload.conversationId, id: payload.id };
}

/**
 * An action that names only the conversation it acts on, by its DeskPet id.
 * @param {unknown} payload Untrusted renderer input, checked at runtime.
 * @param {string} label
 * @returns {string}
 */
function conversationTarget(payload, label) {
  exactObject(payload, ["conversationId"], label);
  const { conversationId } = /** @type {{ conversationId: unknown }} */ (payload);
  if (typeof conversationId !== "string" || !isConversationId(conversationId)) throw new Error("Conversation id is invalid.");
  return conversationId;
}

/** Stop the turn of the conversation the surface is showing. @param {unknown} payload */
export function validateCancel(payload) {
  return conversationTarget(payload, "Cancel");
}

/** Dismiss the Couldn't start conversation the panel is showing. @param {unknown} payload */
export function validateDismissFailedStart(payload) {
  return conversationTarget(payload, "Dismiss");
}

/**
 * End the shown conversation's runtime instance (`docs/design.md`, "Focus and the snapshot").
 * `sessionId` is DeskPet's runtime-instance id, never a Cursor session id.
 * @param {any} payload
 */
export function validateEndSession(payload) {
  exactObject(payload, ["conversationId", "sessionId", "stopRunning"], "End session");
  if (!isConversationId(payload.conversationId)) throw new Error("Conversation id is invalid.");
  if (!isConversationId(payload.sessionId)) throw new Error("Session id is invalid.");
  if (typeof payload.stopRunning !== "boolean") throw new Error("stopRunning must be a boolean.");
  return { conversationId: payload.conversationId, sessionId: payload.sessionId, stopRunning: payload.stopRunning };
}

const MAX_PRESENTED = 8;

/** Which approval cards are on screen. Ids only; main stamps the time. @param {any} payload */
export function validatePresented(payload) {
  exactObject(payload, ["conversationId", "requestIds"], "Presented approvals");
  if (!isConversationId(payload.conversationId)) throw new Error("Conversation id is invalid.");
  const ids = payload.requestIds;
  if (!Array.isArray(ids) || ids.length > MAX_PRESENTED) throw new Error("Presented approvals must list at most 8 ids.");
  if (!ids.every(isConversationId)) throw new Error("Request id is invalid.");
  return { conversationId: payload.conversationId, requestIds: [...new Set(ids)] };
}

const MAX_SEEN = 50;

/**
 * "These replies are on screen": a conversation id and the ids of its replies,
 * all DeskPet UUIDs. No text, no position, nothing about the window: whether the window is
 * focused and visible is the main process's own check, never the renderer's claim.
 * @param {any} payload Untrusted renderer input, checked at runtime.
 */
export function validateSeen(payload) {
  exactObject(payload, ["conversationId", "messageIds"], "Seen replies");
  if (!isConversationId(payload.conversationId)) throw new Error("Conversation id is invalid.");
  const ids = payload.messageIds;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_SEEN) throw new Error("Seen replies must list 1 to 50 ids.");
  if (!ids.every(isConversationId)) throw new Error("Seen reply id is invalid.");
  return { conversationId: payload.conversationId, messageIds: [...new Set(ids)] };
}

/** The person's answer to one waiting command request. */
export const Answer = Object.freeze({ ALLOW: "allow", DENY: "deny" });

/**
 * An answer to one waiting command request. Only ids and the choice cross the
 * bridge: the main process decides which request, conversation and session they refer to.
 * @param {any} payload Untrusted renderer input, checked at runtime.
 */
export function validateAnswer(payload) {
  exactObject(payload, ["conversationId", "requestId", "decision", "fingerprint"], "Permission answer");
  if (!isConversationId(payload.conversationId)) throw new Error("Conversation id is invalid.");
  if (!isConversationId(payload.requestId)) throw new Error("Request id is invalid.");
  if (payload.decision !== Answer.ALLOW && payload.decision !== Answer.DENY) throw new Error("Answer must be allow or deny.");
  if (typeof payload.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(payload.fingerprint)) throw new Error("Request fingerprint is invalid.");
  return { conversationId: payload.conversationId, requestId: payload.requestId, decision: payload.decision, fingerprint: payload.fingerprint };
}

/** @param {any} payload Untrusted renderer input, checked at runtime. */
export function validateRename(payload) {
  exactObject(payload, ["id", "title"], "Rename");
  if (!isConversationId(payload.id)) throw new Error("Conversation id is invalid.");
  if (typeof payload.title !== "string") throw new Error("Title must be a string.");
  if (payload.title.length > MAX_TITLE_INPUT || payload.title.includes("\u0000")) throw new Error("Title is invalid.");
  const title = cleanTitle(payload.title);
  if (!title) throw new Error("Title is empty.");
  return { id: payload.id, title };
}

/** @param {unknown} payload */
export function assertEmpty(payload) {
  if (payload == null) return;
  throw new Error("This action does not accept input.");
}

/**
 * A prompt for one shown conversation. The id is a DeskPet conversation id, never a path or a
 * provider session (`docs/design.md`, "IPC ownership").
 * @param {any} payload Untrusted renderer input, checked at runtime.
 */
export function validateTargetedPrompt(payload) {
  exactObject(payload, ["conversationId", "text"], "Prompt");
  if (!isConversationId(payload.conversationId)) throw new Error("Conversation id is invalid.");
  if (typeof payload.text !== "string") throw new Error("Prompt text must be a string.");
  if (payload.text.includes("\u0000")) throw new Error("Prompt text is invalid.");
  const text = payload.text.trim();
  if (!text) throw new Error("Prompt text is empty.");
  if (text.length > MAX_PROMPT) throw new Error("Prompt text is too long.");
  return { conversationId: payload.conversationId, text };
}

/** @param {any} payload Untrusted renderer input, checked at runtime. */
export function validatePrompt(payload) {
  if (payload == null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Prompt payload must be an object.");
  }
  const keys = Object.keys(payload);
  if (keys.length !== 1 || keys[0] !== "text") {
    throw new Error("Prompt payload only accepts text.");
  }
  if (typeof payload.text !== "string") throw new Error("Prompt text must be a string.");
  if (payload.text.includes("\u0000")) throw new Error("Prompt text is invalid.");
  const text = payload.text.trim();
  if (!text) throw new Error("Prompt text is empty.");
  if (text.length > MAX_PROMPT) throw new Error("Prompt text is too long.");
  return text;
}

/** @param {any} payload Untrusted renderer input, checked at runtime. */
export function validateMove(payload) {
  if (payload == null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Pet position must be an object.");
  }
  const keys = Object.keys(payload);
  if (keys.length !== 2 || !keys.includes("x") || !keys.includes("y")) {
    throw new Error("Pet position only accepts x and y.");
  }
  if (!Number.isFinite(payload.x) || !Number.isFinite(payload.y)) {
    throw new Error("Pet position must be finite numbers.");
  }
  if (Math.abs(payload.x) > MAX_COORD || Math.abs(payload.y) > MAX_COORD) {
    throw new Error("Pet position is out of range.");
  }
  return { x: Math.round(payload.x), y: Math.round(payload.y) };
}

/** @param {any} payload Untrusted renderer input, checked at runtime. */
export function validateOpen(payload) {
  if (payload == null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Panel payload must be an object.");
  }
  const keys = Object.keys(payload);
  if (keys.length !== 1 || keys[0] !== "open") throw new Error("Panel payload only accepts open.");
  if (typeof payload.open !== "boolean") throw new Error("Panel open must be a boolean.");
  return payload.open;
}

/** @param {any} payload Untrusted renderer input, checked at runtime. */
export function validatePreviews(payload) {
  if (payload == null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Preview payload must be an object.");
  }
  const keys = Object.keys(payload);
  if (keys.length !== 1 || keys[0] !== "enabled") throw new Error("Preview payload only accepts enabled.");
  if (typeof payload.enabled !== "boolean") throw new Error("Preview enabled must be a boolean.");
  return payload.enabled;
}

/** @param {unknown} input */
export function validateDirectory(input) {
  if (typeof input !== "string") throw new Error("Project directory must be a string.");
  if (input.length === 0 || input.length > 4096) throw new Error("Project directory is invalid.");
  if (input.includes("\u0000")) throw new Error("Project directory is invalid.");
  if (!isAbsolute(input)) throw new Error("Project directory must be an absolute path.");
  const directory = resolve(input);
  let stat;
  try {
    stat = statSync(directory);
  } catch {
    throw new Error("Project directory does not exist.");
  }
  if (!stat.isDirectory()) throw new Error("Project path is not a directory.");
  return directory;
}
