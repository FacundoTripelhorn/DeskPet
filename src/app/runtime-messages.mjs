/**
 * The live message window of one conversation: the person's messages, the reply being streamed
 * and the steps attached to it. The panel shows this window; the store keeps the complete
 * transcript.
 */
import { randomUUID } from "node:crypto";
import { ProviderEvent } from "../providers/cursor/adapter-events.mjs";
import { MessageStatus, Role, StepStatus } from "./conversation-status.mjs";
import { inFlight } from "./conversation-transcript.mjs";
import { visibleCharacters } from "./hidden-characters.mjs";
import { activityLabel } from "./messages.mjs";
import { redactTranscript, sanitizeUserText, streamingAssistantText, userInstructionText } from "./text.mjs";

export const MAX_MESSAGE = 100_000;
/** Live panel window only. The store keeps the complete transcript. */
const MAX_MESSAGES = 80;
export const MAX_TOOLS = 40;

/** How a tool's status from Cursor reads as a step; anything else is `StepStatus.UPDATED`. */
const TOOL_STEP_STATUS = Object.freeze({
  completed: StepStatus.COMPLETED,
  complete: StepStatus.COMPLETED,
  success: StepStatus.COMPLETED,
  in_progress: StepStatus.IN_PROGRESS,
  running: StepStatus.IN_PROGRESS,
  pending: StepStatus.IN_PROGRESS,
  failed: StepStatus.ERROR,
  error: StepStatus.ERROR,
  cancelled: StepStatus.CANCELLED,
});

/**
 * @typedef {import("./conversation-record.mjs").StoredMessage} LiveMessage
 * @typedef {import("./conversation-record.mjs").StoredStep} Step
 * @typedef {{ id: string, title: string, kind: string, status: string }} LiveTool
 * @typedef {{ messages: LiveMessage[], assistantRaw: string }} MessageWindow
 * @typedef {{ toolCallId?: unknown, title?: unknown, kind?: unknown, status?: unknown, [field: string]: unknown }} ToolEvent
 */

/**
 * Step and permission titles come from Cursor. Hidden characters (a bidi override, a zero-width
 * space) are written as visible ⟨U+XXXX⟩ markers first, so a title cannot read differently from
 * what it names, then the usual redaction and single-line clean-up apply.
 * @param {unknown} value
 */
export function stepText(value) {
  return sanitizeUserText(visibleCharacters(value));
}

/**
 * @param {MessageWindow} window
 * @param {string} text
 * @param {string} [status]
 */
export function pushUserMessage(window, text, status = MessageStatus.COMPLETE) {
  /** @type {LiveMessage} */
  const message = {
    id: randomUUID(),
    role: Role.USER,
    createdAt: Date.now(),
    content: userInstructionText(text),
    status,
  };
  window.messages.push(message);
  trimMessages(window);
  return message;
}

/**
 * @param {MessageWindow} window
 * @param {string} id
 */
export function removeMessage(window, id) {
  const index = window.messages.findIndex((message) => message.id === id);
  if (index !== -1) window.messages.splice(index, 1);
}

/** @param {MessageWindow} window */
export function streamingAssistant(window) {
  for (let index = window.messages.length - 1; index >= 0; index -= 1) {
    const message = window.messages[index];
    if (message.role === Role.ASSISTANT && message.status === MessageStatus.STREAMING) return message;
  }
  return null;
}

/** @param {MessageWindow} window */
export function beginAssistant(window) {
  const existing = streamingAssistant(window);
  if (existing) return existing;
  window.assistantRaw = "";
  /** @type {LiveMessage} */
  const message = {
    id: randomUUID(),
    role: Role.ASSISTANT,
    createdAt: Date.now(),
    content: "",
    status: MessageStatus.STREAMING,
  };
  window.messages.push(message);
  trimMessages(window);
  return message;
}

/**
 * @param {MessageWindow} window
 * @param {unknown} text
 */
export function appendAssistantDelta(window, text) {
  const piece = String(text ?? "").replaceAll("\u0000", "");
  if (!piece) return;
  const message = streamingAssistant(window) ?? beginAssistant(window);
  window.assistantRaw = `${window.assistantRaw}${piece}`;
  if (window.assistantRaw.length > MAX_MESSAGE) {
    window.assistantRaw = window.assistantRaw.slice(window.assistantRaw.length - MAX_MESSAGE);
  }
  message.content = streamingAssistantText(window.assistantRaw);
}

/**
 * The streamed reply as it will be kept: redacted, at most `MAX_MESSAGE` characters (the newest),
 * with no step still claiming to run.
 * @param {MessageWindow} window
 * @param {LiveMessage} message
 */
function settleReply(window, message) {
  message.content = redactTranscript(window.assistantRaw);
  if (message.content.length > MAX_MESSAGE) message.content = message.content.slice(message.content.length - MAX_MESSAGE);
  window.assistantRaw = "";
  if (message.steps) message.steps = message.steps.map((step) => ({
    ...step,
    // A step whose finish event never came is not evidence that it succeeded.
    status: step.status === StepStatus.IN_PROGRESS ? StepStatus.UPDATED : step.status,
  }));
}

/**
 * @param {MessageWindow} window
 * @param {string} status
 */
export function finishAssistant(window, status) {
  const message = streamingAssistant(window);
  if (!message) {
    window.assistantRaw = "";
    return null;
  }
  settleReply(window, message);
  message.status = status;
  return message;
}

/**
 * The turn never finished. Its partial reply stays, and nothing waiting is sent later.
 * @param {MessageWindow} window
 */
export function markInterrupted(window) {
  const streaming = streamingAssistant(window);
  if (streaming) {
    settleReply(window, streaming);
    streaming.status = MessageStatus.INTERRUPTED;
  }
  markWaitingUnsent(window);
}

/** @param {MessageWindow} window */
export function markWaitingUnsent(window) {
  for (const message of window.messages) {
    if (message.role === Role.USER && message.status === MessageStatus.QUEUED) message.status = MessageStatus.UNSENT;
  }
}

/** @param {MessageWindow} window */
export function oldestQueued(window) {
  return window.messages.find((message) => message.role === Role.USER && message.status === MessageStatus.QUEUED) ?? null;
}

/** @param {MessageWindow} window */
export function hasMessageInFlight(window) {
  return window.messages.some(inFlight);
}

/**
 * Drop older rows from the live panel only. Persisted history is not trimmed.
 * @param {MessageWindow} window
 */
export function trimMessages(window) {
  if (window.messages.length > MAX_MESSAGES) {
    window.messages.splice(0, window.messages.length - MAX_MESSAGES);
  }
}

/**
 * Add a step to a reply, keeping only its newest `MAX_TOOLS`.
 * @param {LiveMessage} reply
 * @param {Step} step
 */
export function pushStep(reply, step) {
  reply.steps ??= [];
  reply.steps.push(step);
  if (reply.steps.length > MAX_TOOLS) reply.steps.splice(0, reply.steps.length - MAX_TOOLS);
}

/** @param {LiveTool[]} tools */
export function activityFromTools(tools) {
  const tool = tools.at(-1);
  if (!tool) return null;
  return activityLabel({ type: ProviderEvent.TOOL_STARTED, kind: tool.kind, title: tool.title });
}

/**
 * Record a tool event in `tools` and as a step of the streaming reply.
 * @param {MessageWindow & { tools: LiveTool[] }} window
 * @param {ToolEvent} event
 */
export function upsertTool(window, event) {
  const tools = window.tools;
  const id = sanitizeUserText(event.toolCallId || "") || `tool-${tools.length + 1}`;
  const index = tools.findIndex((tool) => tool.id === id);
  const previous = index === -1 ? null : tools[index];

  // ACP tool_call_update commonly provides only id + status. Do not erase
  // the earlier call title/kind with placeholder values during that update.
  const incomingTitle = stepText(event.title || "");
  const incomingKind = sanitizeUserText(event.kind || "");
  const incomingStatus = sanitizeUserText(event.status || "");
  const merged = {
    id,
    title: incomingTitle || previous?.title || incomingKind || "Tool",
    kind: incomingKind || previous?.kind || "",
    status: incomingStatus || previous?.status || "",
  };
  if (index === -1) tools.push(merged);
  else tools[index] = merged;
  if (tools.length > MAX_TOOLS) tools.splice(0, tools.length - MAX_TOOLS);

  // Events are attached to their streaming assistant reply, not a global list.
  const reply = streamingAssistant(window);
  if (reply) putStep(reply, { id, title: merged.title, kind: merged.kind, status: toolStepStatus(merged.status) });
}

/** @param {string} status */
function toolStepStatus(status) {
  const raw = status.toLowerCase();
  return Object.hasOwn(TOOL_STEP_STATUS, raw) ? TOOL_STEP_STATUS[/** @type {keyof typeof TOOL_STEP_STATUS} */ (raw)] : StepStatus.UPDATED;
}

/**
 * Replace the step with the same id, or add it.
 * @param {LiveMessage} reply
 * @param {Step} step
 */
function putStep(reply, step) {
  const at = reply.steps?.findIndex((entry) => entry.id === step.id) ?? -1;
  if (at < 0 || !reply.steps) pushStep(reply, step);
  else reply.steps[at] = step;
}
