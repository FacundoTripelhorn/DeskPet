import { createHash } from "node:crypto";

/**
 * Interactive approval: which `session/request_permission` requests a person may
 * answer, and what they are shown.
 *
 * Verified contract (ACP spec, Cursor docs, and a real Windows run; docs/design.md, "What Cursor's ACP does"):
 * - The agent sends a JSON-RPC *request* `session/request_permission` with an `id`, and blocks
 *   until the client answers that id once: `{ outcome: { outcome: "selected", optionId } }` or
 *   `{ outcome: { outcome: "cancelled" } }`. ACP has no timeout; the client sets one.
 * - Cursor offers `allow-once` (allow_once), `allow-always` (allow_always) and `reject-once`
 *   (reject_once). DeskPet only ever selects allow_once or reject_once.
 * - The request names the tool call (`toolCall.toolCallId`, `kind`, `title`) but carries no
 *   `rawInput`; the exact command arrives earlier, in the `tool_call` update with the same id
 *   (`rawInput: { command }`). So a request is only answerable when that structured command was
 *   seen, never changed, and does not disagree with anything in the request itself.
 *
 * Only commands (`kind: "execute"`) are answerable. File edits, MCP tools, web access and any
 * request whose exact action DeskPet cannot show stay on the automatic rejection path.
 */

/** At most this many requests wait at once; more are rejected automatically. */
export const MAX_PENDING = 4;
/** The structured command, as JSON, larger than this is not shown, so it is not answerable. */
export const MAX_SERIALIZED = 16_384;
/** An unanswered request is denied after this long (approved: 10 minutes). */
export const PERMISSION_TIMEOUT_MS = 10 * 60_000;

/**
 * @typedef {{ kind?: unknown, conflict?: boolean, hasCommand?: boolean, rawInput?: unknown, serialized: string }} ObservedToolCall
 * @typedef {{ optionId: string, kind: string }} PermissionOption
 */

/**
 * @param {unknown} options
 * @param {string} kind
 * @returns {PermissionOption | null}
 */
function option(options, kind) {
  if (!Array.isArray(options)) return null;
  return options.find((entry) => entry?.kind === kind && typeof entry.optionId === "string" && entry.optionId.length > 0) ?? null;
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function plainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype;
}

/**
 * Every field besides `command`, as `[name, text]`, in the order Cursor sent them.
 * @param {Record<string, unknown>} rawInput
 * @returns {Array<[string, string]>}
 */
function otherFields(rawInput) {
  /** @type {Array<[string, string]>} */
  const fields = [];
  for (const [name, value] of Object.entries(rawInput)) {
    if (name === "command") continue;
    let text;
    if (typeof value === "string") text = value;
    else if (value === null || typeof value === "number" || typeof value === "boolean") text = String(value);
    else text = JSON.stringify(value);
    fields.push([name, text]);
  }
  return fields;
}

/**
 * Can this request be answered by a person? Returns `{ ok: true, ... }` with what to show, or
 * `{ ok: false, reason }` for the automatic path. `observed` is the adapter's record of the tool
 * call (see `rememberToolCall`); `session` is the adapter's open session id; `pending` how many
 * requests already wait.
 * @param {{ sessionId?: unknown, toolCall?: unknown, options?: unknown } | null | undefined} params
 * @param {ObservedToolCall | null | undefined} observed
 * @param {{ session: unknown, busy: boolean, pending: number }} state
 */
export function answerableRequest(params, observed, { session, busy, pending }) {
  if (!busy || typeof session !== "string" || !session || params?.sessionId !== session) {
    return { ok: false, reason: "other-session" };
  }
  const toolCall = params?.toolCall;
  if (!plainObject(toolCall) || typeof toolCall.toolCallId !== "string" || !toolCall.toolCallId) {
    return { ok: false, reason: "unverified" };
  }
  const allow = option(params?.options, "allow_once");
  const reject = option(params?.options, "reject_once");
  if (!allow || !reject) return { ok: false, reason: "no-options" };
  // The request's own kind, when present, and the tool call's must both say "execute".
  if (toolCall.kind != null && toolCall.kind !== "execute") return { ok: false, reason: "not-command" };
  if (!observed) return { ok: false, reason: toolCall.kind === "execute" ? "unverified" : "not-command" };
  if (observed.kind !== "execute") return { ok: false, reason: "not-command" };
  if (observed.conflict || !observed.hasCommand || !plainObject(observed.rawInput)) return { ok: false, reason: "unverified" };
  const command = observed.rawInput.command;
  if (typeof command !== "string" || !command.trim()) return { ok: false, reason: "unverified" };
  if (observed.serialized.length > MAX_SERIALIZED) return { ok: false, reason: "too-long" };
  if (toolCall.rawInput != null) {
    let serialized = "";
    try {
      serialized = JSON.stringify(toolCall.rawInput);
    } catch {
      return { ok: false, reason: "unverified" };
    }
    if (serialized !== observed.serialized) return { ok: false, reason: "unverified" };
  }
  if (pending >= MAX_PENDING) return { ok: false, reason: "too-many" };
  return {
    ok: true,
    toolCallId: toolCall.toolCallId,
    command,
    details: otherFields(observed.rawInput),
    serialized: observed.serialized,
    allowOptionId: allow.optionId,
    rejectOptionId: reject.optionId,
  };
}

/**
 * What the person approves: the request, its session and the exact structured input. The panel
 * sends it back with Allow once, so a card that showed something else cannot approve this one.
 * @param {{ requestId: unknown, sessionId: unknown, toolCallId: unknown, serialized: string }} request
 * @returns {string}
 */
export function requestFingerprint({ requestId, sessionId, toolCallId, serialized }) {
  return createHash("sha256").update(JSON.stringify([requestId, sessionId, toolCallId, "execute", serialized])).digest("hex");
}
