/**
 * One ACP session for the live stage: handshake, optional login, `session/new`, one prompt, and
 * the permission / tool-call facts DeskPet cares about. Answers permissions only as the caller
 * asks; refuses interactive extensions; never prints command text or transcripts.
 */
import { Method } from "../src/providers/cursor/adapter-protocol.mjs";
import { AcpConnection } from "../src/providers/cursor/connection.mjs";
import { authMethodIds, chooseAuthMethod, initializeFacts, safeName } from "./probe-agent-cli-facts.mjs";
import { AuthOutcome, INITIALIZE_PARAMS, authenticateFacts } from "./probe-agent-cli-handshake.mjs";
import {
  ExtensionMethod, PermissionAnswer, choosePermissionOption, permissionRequestFacts,
} from "./probe-agent-cli-live-facts.mjs";
import { targetSpawner } from "./probe-agent-cli-targets.mjs";
import { categorizeProbeError } from "./probe-session-list-sanitize.mjs";

/**
 * @typedef {import("./probe-agent-cli-targets.mjs").Target} Target
 * @typedef {import("./probe-agent-cli-live-facts.mjs").ToolObservation} ToolObservation
 * @typedef {{
 *   now?: () => number,
 *   spawnFor?: (target: Target) => (cwd: string) => any,
 *   stopTimings?: { graceMs?: number, killMs?: number, forceMs?: number },
 *   requestTimeoutMs?: number,
 *   promptTimeoutMs?: number,
 *   extraArgs?: string[],
 * }} SessionDeps
 * @typedef {{
 *   agentMethods: string[], tools: ToolObservation[], permissionFacts: Array<[string, unknown]>,
 *   permissions: number, answerPolicy: string, byId: Map<string, ToolObservation>,
 * }} TurnState
 */

const METHOD_NOT_FOUND = -32601;
const REQUEST_TIMEOUT_MS = 60_000;
const PROMPT_TIMEOUT_MS = 180_000;
const STOP_TIMINGS = Object.freeze({ graceMs: 3_000, killMs: 3_000, forceMs: 3_000 });
const TERMINAL_AUTH = "terminal";
const TOOL_CALL = "tool_call";
const TOOL_CALL_UPDATE = "tool_call_update";
const TEXT_PROMPT = "text";
const REFUSED_EXTENSIONS = new Set([
  Method.ASK_QUESTION, Method.CREATE_PLAN, ExtensionMethod.ASK_QUESTION, ExtensionMethod.EXIT_PLAN,
]);

/** @returns {TurnState} */
function emptyTurnState() {
  return { agentMethods: [], tools: [], permissionFacts: [], permissions: 0, answerPolicy: PermissionAnswer.CANCELLED, byId: new Map() };
}

/** @param {TurnState} state @param {any} update */
function noteTool(state, update) {
  const id = typeof update?.toolCallId === "string" ? update.toolCallId : null;
  if (!id) return;
  const existing = state.byId.get(id) ?? { kind: null, status: null, hadPermission: false, answered: false };
  if (typeof update.kind === "string") existing.kind = safeName(update.kind);
  if (typeof update.status === "string") existing.status = safeName(update.status);
  state.byId.set(id, existing);
  if (!state.tools.includes(existing)) state.tools.push(existing);
}

/** @param {AcpConnection} connection @param {TurnState} state @param {any} message */
function answerPermission(connection, state, message) {
  state.permissions += 1;
  const params = message.params;
  state.permissionFacts.push(...permissionRequestFacts(`permission.${state.permissions}`, params));
  const toolId = params?.toolCall?.toolCallId;
  if (typeof toolId === "string") {
    noteTool(state, { toolCallId: toolId, kind: params?.toolCall?.kind });
    const observed = state.byId.get(toolId);
    if (observed) observed.hadPermission = true;
  }
  const optionId = choosePermissionOption(params?.options, state.answerPolicy);
  if (optionId == null) {
    connection.respond(message.id, { outcome: { outcome: "cancelled" } });
    return;
  }
  connection.respond(message.id, { outcome: { outcome: "selected", optionId } });
  if (typeof toolId === "string") {
    const observed = state.byId.get(toolId);
    if (observed) observed.answered = true;
  }
}

/** @param {AcpConnection} connection @param {TurnState} state */
function wireHandlers(connection, state) {
  connection.on((message) => {
    if (typeof message.method === "string") state.agentMethods.push(message.method);
    if (message.method === Method.REQUEST_PERMISSION && message.id != null) {
      answerPermission(connection, state, message);
      return;
    }
    if (typeof message.method === "string" && REFUSED_EXTENSIONS.has(message.method) && message.id != null) {
      connection.respond(message.id, { outcome: { outcome: "rejected", reason: "probe refuses interactive extensions" } });
      return;
    }
    if (message.method === Method.SESSION_UPDATE) {
      const update = /** @type {any} */ (message.params)?.update;
      if (update?.sessionUpdate === TOOL_CALL || update?.sessionUpdate === TOOL_CALL_UPDATE) noteTool(state, update);
      return;
    }
    if (message.id != null && message.method) {
      connection.respondError(message.id, METHOD_NOT_FOUND, "Not supported by the probe");
    }
  });
}

/**
 * @param {Target} target @param {string} cwd @param {SessionDeps} [deps]
 */
export async function openSession(target, cwd, deps = {}) {
  const requestTimeoutMs = deps.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const spawnFor = deps.spawnFor ?? ((entry) => targetSpawner(entry, deps.extraArgs ?? []));
  const connection = new AcpConnection({
    cwd,
    spawnImpl: spawnFor(target),
    timeoutMs: requestTimeoutMs,
    stopTimings: { ...STOP_TIMINGS, ...deps.stopTimings },
  });
  const state = emptyTurnState();
  wireHandlers(connection, state);
  const started = (deps.now ?? Date.now)();
  const result = /** @type {any} */ (await connection.request(Method.INITIALIZE, INITIALIZE_PARAMS, requestTimeoutMs));
  return {
    connection,
    result,
    initializeMs: (deps.now ?? Date.now)() - started,
    get agentMethods() { return state.agentMethods; },
    get tools() { return state.tools; },
    get permissionFacts() { return state.permissionFacts; },
    get permissions() { return state.permissions; },
    /** @param {string} policy */
    setAnswerPolicy(policy) { state.answerPolicy = policy; },
  };
}

/**
 * @param {Awaited<ReturnType<typeof openSession>>} session
 * @returns {Promise<{ authenticated: boolean, facts: Array<[string, unknown]> }>}
 */
export async function loginSession(session) {
  const facts = [
    ...initializeFacts("session", session.result),
    ...await authenticateFacts("session", session.connection, session.result),
  ];
  const chosen = chooseAuthMethod(authMethodIds(session.result?.authMethods));
  const entry = session.result?.authMethods?.find((/** @type {any} */ method) => method?.id === chosen);
  const ok = chosen != null && entry?.type !== TERMINAL_AUTH
    && facts.some(([key, value]) => key === "session.authenticate" && value === AuthOutcome.OK);
  return { authenticated: ok, facts };
}

/**
 * @param {Awaited<ReturnType<typeof openSession>>} session @param {string} cwd
 * @param {{ prompt: string, answer?: string, promptTimeoutMs?: number, sessionMeta?: Record<string, unknown>, afterNew?: (sessionId: string) => Promise<void> }} turn
 */
export async function runPrompt(session, cwd, turn) {
  session.setAnswerPolicy(turn.answer ?? PermissionAnswer.CANCELLED);
  /** @type {Record<string, unknown>} */
  const params = { cwd, mcpServers: [] };
  if (turn.sessionMeta) params._meta = turn.sessionMeta;
  const created = /** @type {any} */ (await session.connection.request(Method.SESSION_NEW, params));
  const sessionId = created?.sessionId;
  if (typeof sessionId !== "string") throw new Error("session/new returned no sessionId");
  if (turn.afterNew) await turn.afterNew(sessionId);
  try {
    const result = /** @type {any} */ (await session.connection.request(
      Method.SESSION_PROMPT,
      { sessionId, prompt: [{ type: TEXT_PROMPT, text: turn.prompt }] },
      turn.promptTimeoutMs ?? PROMPT_TIMEOUT_MS,
      { idle: true },
    ));
    return { sessionId, stopReason: result?.stopReason ?? null, error: null };
  } catch (error) {
    return { sessionId, stopReason: null, error: categorizeProbeError(error).kind };
  }
}
