/**
 * How a conversation runtime reports to the controller, with a default that does nothing for each.
 */
import { ContextKind } from "./context-kind.mjs";
import { GENERAL_CHAT_LABEL } from "./general-chat.mjs";

/**
 * @typedef {import("./conversation-runtime.mjs").ConversationRuntime} ConversationRuntime
 * @typedef {import("./conversation-store.mjs").ConversationStore} ConversationStore
 * @typedef {import("./conversation-record.mjs").ConversationContext} ConversationContext
 * @typedef {import("./runtime-messages.mjs").LiveMessage} LiveMessage
 * @typedef {import("./runtime-records.mjs").LiveConversation} LiveConversation
 * @typedef {{
 *   publish(update?: { visible: boolean, runtime: ConversationRuntime }): void,
 *   isClosed(): boolean,
 *   armPreview(message: LiveMessage): void,
 *   clearPreview(): void,
 *   shouldDenyApprovals(): boolean,
 *   onNewRecord(id: string): void,
 *   contextFallback(): ConversationContext,
 *   noteFailure(kind: string, error: unknown): void,
 *   onDisconnected(runtime: ConversationRuntime): void,
 * }} RuntimeHooks
 * @typedef {{
 *   store?: ConversationStore | null,
 *   now?: () => number,
 *   hooks?: Partial<RuntimeHooks>,
 *   conversation?: LiveConversation | null,
 * }} RuntimeOptions
 */

const NOTHING = () => {};

/**
 * @param {Partial<RuntimeHooks>} hooks
 * @returns {RuntimeHooks}
 */
export function withDefaults(hooks) {
  return {
    publish: hooks.publish ?? NOTHING,
    isClosed: hooks.isClosed ?? (() => false),
    armPreview: hooks.armPreview ?? NOTHING,
    clearPreview: hooks.clearPreview ?? NOTHING,
    shouldDenyApprovals: hooks.shouldDenyApprovals ?? (() => false),
    onNewRecord: hooks.onNewRecord ?? NOTHING,
    contextFallback: hooks.contextFallback ?? (() => ({ kind: ContextKind.GENERAL, cwd: null, label: GENERAL_CHAT_LABEL })),
    noteFailure: hooks.noteFailure ?? NOTHING,
    onDisconnected: hooks.onDisconnected ?? NOTHING,
  };
}
