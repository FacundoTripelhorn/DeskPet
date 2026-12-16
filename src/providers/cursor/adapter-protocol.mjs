import { ProviderEvent } from "./adapter-events.mjs";
import { onPermission } from "./adapter-permissions.mjs";
import { capabilitiesFromAgent, mapSessionUpdate } from "./events.mjs";
import { rememberToolCall } from "./permissions.mjs";

/**
 * The ACP handshake and the agent's own messages, for `CursorAdapter`. DeskPet advertises no file
 * system and no terminal, answers Cursor's interactive extensions with a refusal, and answers any
 * other request with "method not found".
 */

export const Method = Object.freeze({
  INITIALIZE: "initialize",
  AUTHENTICATE: "authenticate",
  SESSION_NEW: "session/new",
  SESSION_LOAD: "session/load",
  SESSION_LIST: "session/list",
  SESSION_PROMPT: "session/prompt",
  SESSION_CANCEL: "session/cancel",
  SESSION_UPDATE: "session/update",
  REQUEST_PERMISSION: "session/request_permission",
  ASK_QUESTION: "cursor/ask_question",
  CREATE_PLAN: "cursor/create_plan",
});
/** Cursor's notifications that DeskPet does not show. */
const IGNORED_NOTIFICATIONS = new Set(["cursor/update_todos", "cursor/task", "cursor/generate_image"]);
const PROTOCOL_VERSION = 1;
const HANDSHAKE_TIMEOUT_MS = 60_000;
/** The one login method DeskPet uses, and the reason it gives when that login must run in a terminal. */
export const CURSOR_LOGIN = "cursor_login";
export const TERMINAL_LOGIN_REQUIRED = "terminal-login-required";
const TERMINAL_AUTH = "terminal";
/** JSON-RPC "method not found". */
const METHOD_NOT_FOUND = -32601;
const CLIENT_INFO = Object.freeze({ name: "deskpet-cursor-adapter", title: "DeskPet Cursor adapter", version: "0.1.0" });

/**
 * @typedef {import("./adapter.mjs").CursorAdapter} CursorAdapter
 * @typedef {import("./acp-request.mjs").RpcMessage} RpcMessage
 * @typedef {{ authenticated: boolean, method: string | null, reason?: string }} AuthState
 * The raw ACP payloads this module reads; every field is checked before use.
 * @typedef {{ protocolVersion?: unknown, agentCapabilities?: Record<string, unknown> | null, authMethods?: unknown }} InitializeResult
 * @typedef {{ sessionId?: unknown, update?: Record<string, unknown> | null }} SessionUpdateParams
 */

/** @param {CursorAdapter} adapter @param {unknown} authMethods @returns {Promise<AuthState>} */
async function authenticate(adapter, authMethods) {
  /** @type {Array<{ id?: unknown, type?: unknown } | null>} */
  const methods = Array.isArray(authMethods) ? authMethods : [];
  const method = methods.find((entry) => entry?.id === CURSOR_LOGIN);
  if (!method) return { authenticated: false, method: null };
  if (method.type === TERMINAL_AUTH) return { authenticated: false, method: CURSOR_LOGIN, reason: TERMINAL_LOGIN_REQUIRED };
  try {
    await adapter.connection.request(Method.AUTHENTICATE, { methodId: CURSOR_LOGIN }, HANDSHAKE_TIMEOUT_MS);
    return { authenticated: true, method: CURSOR_LOGIN };
  } catch (error) {
    // Only the agent rejecting the login means "not signed in". A process that
    // exited or a request that timed out is a connection failure.
    const failure = /** @type {{ rpcError?: boolean, message?: string }} */ (error);
    if (failure?.rpcError !== true) throw error;
    return { authenticated: false, method: CURSOR_LOGIN, reason: failure.message };
  }
}

/** @param {CursorAdapter} adapter */
export async function handshake(adapter) {
  const result = /** @type {InitializeResult | null} */ (await adapter.connection.request(Method.INITIALIZE, {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: CLIENT_INFO,
  }, Math.min(adapter.timeoutMs, HANDSHAKE_TIMEOUT_MS)));
  if (result?.protocolVersion !== PROTOCOL_VERSION) {
    throw new Error(`Agent selected protocolVersion ${result?.protocolVersion}; this adapter supports protocolVersion 1 only`);
  }
  adapter.capabilities = capabilitiesFromAgent(result.agentCapabilities);
  adapter.auth = await authenticate(adapter, result.authMethods ?? []);
}

/** Cursor's interactive extensions get a refusal, never an answer from DeskPet. @param {CursorAdapter} adapter @param {RpcMessage} message */
function refuseExtension(adapter, message) {
  if (message.id == null) return false;
  if (message.method === Method.ASK_QUESTION) {
    adapter.connection.respond(message.id, { outcome: { outcome: "skipped", reason: "DeskPet does not answer interactive questions" } });
    return true;
  }
  if (message.method === Method.CREATE_PLAN) {
    adapter.connection.respond(message.id, { outcome: { outcome: "rejected", reason: "DeskPet does not accept plans" } });
    return true;
  }
  return false;
}

/** @param {CursorAdapter} adapter @param {RpcMessage} message */
export function onAgentMessage(adapter, message) {
  if (adapter.busy && message?.method && adapter.connection.noteActivity()) {
    adapter.emit({ type: ProviderEvent.RUN_RESUMED, sessionId: adapter.sessionId });
  }
  const params = /** @type {SessionUpdateParams & import("./adapter-permissions.mjs").PermissionParams} */ (message.params ?? {});
  if (message.method === Method.SESSION_UPDATE) {
    // Only the open session's tool calls can describe a permission in it.
    if (adapter.sessionId && params.sessionId === adapter.sessionId) rememberToolCall(adapter.observedTools, params.update);
    adapter.emit(mapSessionUpdate(params, adapter.phase));
    return;
  }
  if (message.method === Method.REQUEST_PERMISSION) {
    onPermission(adapter, { id: message.id, params });
    return;
  }
  if (refuseExtension(adapter, message)) return;
  if (message.id == null && IGNORED_NOTIFICATIONS.has(message.method ?? "")) return;
  if (message.id != null) adapter.connection.respondError(message.id, METHOD_NOT_FOUND, `Cursor adapter does not handle ${message.method}`);
}
