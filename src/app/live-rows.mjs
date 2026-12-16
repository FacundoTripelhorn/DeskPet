import { basename } from "node:path";
import { ContextKind } from "./context-kind.mjs";
import { DEFAULT_TITLE } from "./conversation-record.mjs";
import { GENERAL_CHAT_LABEL } from "./general-chat.mjs";
import { LiveStatus, runtimeRowStatus } from "./live-status.mjs";

/**
 * @typedef {{
 *   lifecycle?: string,
 *   phase?: string,
 *   queued: number,
 *   unread: { size: number },
 *   conversationStarted(): boolean,
 *   conversation: {
 *     id: string,
 *     title?: string | null,
 *     updatedAt?: number | null,
 *     createdAt?: number | null,
 *     context?: { kind?: string, label?: string, cwd?: string | null } | null,
 *   },
 * }} LiveRuntime
 */

/** Lifecycles that never appear as a live row. */
const HIDDEN = new Set(["draft", "released"]);
/** Lifecycles shown before the conversation has a session. */
const SHOWN_BEFORE_START = new Set(["connecting", "restoring", "disconnected"]);

/**
 * The snapshot's `live` rows (`docs/design.md`, "Focus and the snapshot"): a summary of every conversation that has a
 * runtime, never its transcript, prompts or tool input. Each runtime appears once.
 * @param {Iterable<LiveRuntime>} runtimes
 * @param {LiveRuntime | null} focused the conversation the panel shows
 * @param {Array<{ runtime: LiveRuntime, context: { kind: string, label: string } }>} [failed]
 *   starts that failed after focus moved on (`failed-starts.mjs`): shown so they can be retried
 */
export function liveRows(runtimes, focused, failed = []) {
  const rows = [];
  const seen = new Set();
  for (const runtime of runtimes) {
    if (!runtime || seen.has(runtime) || HIDDEN.has(runtime.lifecycle ?? "")) continue;
    if (!runtime.conversationStarted() && !SHOWN_BEFORE_START.has(runtime.lifecycle ?? "")) continue;
    seen.add(runtime);
    const { conversation } = runtime;
    const context = conversation.context;
    const project = context?.kind === ContextKind.PROJECT;
    rows.push({
      conversationId: conversation.id,
      title: conversation.title ?? DEFAULT_TITLE,
      context: {
        kind: project ? ContextKind.PROJECT : ContextKind.GENERAL,
        label: context?.label || (project ? basename(context?.cwd || "") : GENERAL_CHAT_LABEL),
      },
      status: runtimeRowStatus(runtime),
      focused: runtime === focused,
      unread: runtime.unread.size,
      queued: runtime.queued,
      since: conversation.updatedAt ?? conversation.createdAt ?? 0,
    });
  }
  for (const { runtime, context } of failed) {
    if (seen.has(runtime)) continue;
    seen.add(runtime);
    rows.push({
      conversationId: runtime.conversation.id,
      title: runtime.conversation.title ?? DEFAULT_TITLE,
      context: { kind: context.kind === ContextKind.PROJECT ? ContextKind.PROJECT : ContextKind.GENERAL, label: context.label },
      status: LiveStatus.START_FAILED,
      focused: runtime === focused,
      unread: 0,
      queued: 0,
      since: 0,
    });
  }
  return rows;
}
