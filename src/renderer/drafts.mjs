// @ts-check
import { restoreDraft } from "./composer.mjs";

/**
 * Puts unsent text back into a draft: `(current draft, unsent text) => new draft`.
 * @typedef {(current: string, outgoing: string) => string} JoinDraft
 */

/**
 * @typedef {object} DraftStore
 * @property {string | null} owner the conversation whose draft is in the composer now
 * @property {(id: string, currentText: string) => string} switchTo keep the composer's text for
 *   the conversation being left and return the draft of `id`
 * @property {(id: string, outgoing: string, join: JoinDraft) => void} restore put unsent text
 *   back in the stored draft of `id`
 * @property {(id: string) => string} peek the stored draft of `id`
 * @property {(id: string) => void} discard forget the stored draft of `id` (a dismissed
 *   conversation); the composer's own text is the caller's to clear
 */

/**
 * Unsent composer text per conversation, kept only in this window's memory (`docs/design.md`, "Focus and the snapshot").
 * Never sent to main and never saved. `switchTo` stores the text of the conversation being left
 * and returns the text of the one being shown.
 * @returns {DraftStore}
 */
export function createDraftStore() {
  /** @type {Map<string, string>} */
  const drafts = new Map();
  /** @type {string | null} */
  let owner = null;
  return {
    get owner() {
      return owner;
    },
    switchTo(id, currentText) {
      if (id === owner) return currentText;
      if (owner !== null) {
        if (typeof currentText === "string" && currentText !== "") drafts.set(owner, currentText);
        else drafts.delete(owner);
      }
      owner = id;
      const restored = drafts.get(id) ?? "";
      drafts.delete(id);
      return restored;
    },
    /** Text a send returned (never reached Cursor) goes back to its own conversation. */
    restore(id, outgoing, join) {
      const current = drafts.get(id) ?? "";
      drafts.set(id, join(current, outgoing));
    },
    peek(id) {
      return drafts.get(id) ?? "";
    },
    discard(id) {
      drafts.delete(id);
    },
  };
}

/**
 * A send came back unsent. If its conversation is still the one shown, the text goes back into
 * the visible composer (through `putBackShown`, a state setter); otherwise into that
 * conversation's stored draft, never into the composer of the conversation now shown.
 * Returns whether the conversation is still shown.
 * @param {DraftStore} store
 * @param {string} conversationId
 * @param {string} outgoing
 * @param {(update: (current: string) => string) => void} putBackShown
 * @returns {boolean}
 */
export function routeUnsent(store, conversationId, outgoing, putBackShown) {
  if (store.owner === conversationId) {
    putBackShown((current) => restoreDraft(current, outgoing));
    return true;
  }
  store.restore(conversationId, outgoing, restoreDraft);
  return false;
}
