import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createDraftStore, routeUnsent } from "./drafts.mjs";

/**
 * The composer text of the focused conversation, one draft per conversation (`docs/design.md`, "Focus and the snapshot").
 * When focus moves, the text of the conversation being left is kept for it and the one being
 * shown gets its own back. Drafts stay in this window's memory; nothing is sent to main.
 * The panel and the pet window each keep their own (the Quick Bubble's draft is separate).
 */
export function useConversationDraft(focusedId: string | null) {
  const [text, setText] = useState("");
  const store = useRef(createDraftStore());
  const textRef = useRef(text);
  textRef.current = text;
  useLayoutEffect(() => {
    if (!focusedId || store.current.owner === focusedId) return;
    setText(store.current.switchTo(focusedId, textRef.current));
  }, [focusedId]);
  /**
   * A send came back unsent: its text goes back to the conversation it was sent to, never into
   * another one's composer. Returns whether that conversation is still the one shown.
   */
  const putBackUnsent = useCallback(
    (conversationId: string, outgoing: string): boolean => routeUnsent(store.current, conversationId, outgoing, setText),
    [],
  );
  /** Whether this conversation's draft is the one in the composer now. */
  const shows = useCallback((conversationId: string) => store.current.owner === conversationId, []);
  /** A dismissed conversation's unsent text goes, whether it is still in the composer or stored. */
  const discard = useCallback((conversationId: string) => {
    if (store.current.owner === conversationId) setText("");
    store.current.discard(conversationId);
  }, []);
  return { text, setText, putBackUnsent, shows, discard };
}
