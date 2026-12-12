"use strict";
// A stand-in for `agent acp` that runs as its own OS process, for the end-to-end tests of the
// real app. It speaks just enough ACP (JSON lines on stdio) for DeskPet: the handshake, new
// sessions and prompts. It never reads or writes the project folder.
//
// What a prompt does depends on a word in its text:
//   "short"  three chunks, then the turn ends;
//   "ask"    a permission request for one command, then the turn ends with the answer;
//   anything else streams a chunk every TICK_MS until DeskPet cancels the turn.
// On start it writes `<pid>.json` (its cwd) into DESKPET_E2E_AGENT_DIR, so a test can find every
// process DeskPet started and check that each one has ended. Like Cursor's agent, it does not exit
// when its stdin closes: only DeskPet ending it (or the test) stops it.

const fs = require("node:fs");
const path = require("node:path");

const PROTOCOL_VERSION = 1;
const JSONRPC_VERSION = "2.0";
const TEXT_CONTENT = "text";
const TICK_MS = 150;
const SHORT_CHUNKS = 3;
const Word = Object.freeze({ SHORT: "short", ASK: "ask" });
const Method = Object.freeze({
  INITIALIZE: "initialize",
  AUTHENTICATE: "authenticate",
  NEW: "session/new",
  LIST: "session/list",
  LOAD: "session/load",
  PROMPT: "session/prompt",
  CANCEL: "session/cancel",
  UPDATE: "session/update",
  PERMISSION: "session/request_permission",
});
const MESSAGE_CHUNK = "agent_message_chunk";
const LOGIN_METHOD = "cursor_login";
const Permission = Object.freeze({
  ALLOW: { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
  REJECT: { optionId: "reject-once", name: "Reject", kind: "reject_once" },
});
/** The one command the "ask" turn asks to run. Nothing runs it. */
const ASKED_COMMAND = "echo e2e";
const TOOL_CALL_ID = "fake-tool";
const TOOL_CALL = "tool_call";
const EXECUTE = "execute";
const StopReason = Object.freeze({ END_TURN: "end_turn", CANCELLED: "cancelled" });
const METHOD_NOT_FOUND = -32601;
const PERMISSION_REQUEST_ID = "fake-permission";
const AGENT_DIR_ENV = "DESKPET_E2E_AGENT_DIR";
/** Longer than any test: a timer that keeps the process alive after stdin closes. */
const KEEP_ALIVE_MS = 60 * 60 * 1000;

/** @type {Map<string, { promptId: number | string, timer: NodeJS.Timeout | null }>} */
const turns = new Map();
let sessionCount = 0;

/** @param {object} message */
function send(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: JSONRPC_VERSION, ...message })}\n`);
}

/** @param {string} sessionId @param {string} text */
function chunk(sessionId, text) {
  send({
    method: Method.UPDATE,
    params: { sessionId, update: { sessionUpdate: MESSAGE_CHUNK, content: { type: TEXT_CONTENT, text } } },
  });
}

/** @param {string} sessionId @param {string} stopReason */
function endTurn(sessionId, stopReason) {
  const turn = turns.get(sessionId);
  if (!turn) return;
  if (turn.timer) clearInterval(turn.timer);
  turns.delete(sessionId);
  send({ id: turn.promptId, result: { stopReason } });
}

/** @param {string} sessionId @param {number | string} promptId @param {string} text */
function startTurn(sessionId, promptId, text) {
  const turn = { promptId, timer: /** @type {NodeJS.Timeout | null} */ (null) };
  turns.set(sessionId, turn);
  let count = 0;
  if (text.includes(Word.ASK)) {
    const toolCall = { toolCallId: TOOL_CALL_ID, title: `Run ${ASKED_COMMAND}`, kind: EXECUTE, rawInput: { command: ASKED_COMMAND } };
    // DeskPet only offers a command it saw described in this turn.
    send({ method: Method.UPDATE, params: { sessionId, update: { sessionUpdate: TOOL_CALL, ...toolCall } } });
    send({
      id: PERMISSION_REQUEST_ID,
      method: Method.PERMISSION,
      params: {
        sessionId,
        toolCall,
        options: [Permission.ALLOW, Permission.REJECT],
      },
    });
    return;
  }
  turn.timer = setInterval(() => {
    count += 1;
    chunk(sessionId, `${path.basename(process.cwd())} chunk ${count}. `);
    if (text.includes(Word.SHORT) && count >= SHORT_CHUNKS) endTurn(sessionId, StopReason.END_TURN);
  }, TICK_MS);
}

/**
 * @typedef {{ sessionId: string, prompt?: Array<{ text?: string }> }} SessionParams
 * @typedef {{ id?: number | string, method?: string, params?: SessionParams }} Message
 */

/** @param {Message} message */
function handle(message) {
  const { id, method, params } = message;
  if (method === undefined) {
    // An answer to the permission request: end that turn.
    for (const sessionId of turns.keys()) endTurn(sessionId, StopReason.END_TURN);
    return;
  }
  switch (method) {
    case Method.INITIALIZE:
      return send({
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: { loadSession: true },
          authMethods: [{ id: LOGIN_METHOD, name: "Cursor Login" }],
        },
      });
    case Method.AUTHENTICATE:
      return send({ id, result: {} });
    case Method.NEW:
      sessionCount += 1;
      return send({ id, result: { sessionId: `fake-${process.pid}-${sessionCount}` } });
    case Method.LIST:
      return send({ id, result: { sessions: [] } });
    case Method.LOAD:
      return send({ id, result: {} });
    case Method.PROMPT:
      if (!params) return;
      return startTurn(params.sessionId, /** @type {number | string} */ (id), params.prompt?.[0]?.text ?? "");
    case Method.CANCEL:
      if (!params) return;
      return endTurn(params.sessionId, StopReason.CANCELLED);
    default:
      if (id !== undefined) send({ id, error: { code: METHOD_NOT_FOUND, message: "not supported by the fake agent" } });
  }
}

function main() {
  const dir = process.env[AGENT_DIR_ENV];
  if (dir) fs.writeFileSync(path.join(dir, `${process.pid}.json`), JSON.stringify({ pid: process.pid, cwd: process.cwd() }));
  let buffer = "";
  process.stdin.on("data", (data) => {
    buffer += data.toString("utf8");
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) handle(JSON.parse(line));
      newline = buffer.indexOf("\n");
    }
  });
  // With DeskPet gone, writes fail (EPIPE). Stop writing and stay alive, as an orphaned agent does.
  process.stdout.on("error", () => {
    for (const turn of turns.values()) if (turn.timer) clearInterval(turn.timer);
    turns.clear();
  });
  setInterval(() => {}, KEEP_ALIVE_MS);
}

main();
