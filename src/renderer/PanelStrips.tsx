import { useRef } from "react";
import { AttentionStrip, CapacityNote, NeedsYouStrip, StartFailedNote, UnreadStrip } from "./AttentionStrips";
import { rememberShownProblems, type SeenProblems } from "./attention.mjs";
import type { PanelBridge, Snapshot } from "./types";

/**
 * The problems the panel has already shown, kept for the panel's life (History and Settings
 * unmount the strips), so a conversation that failed on screen is not announced again once the
 * person moves on. A problem counts as shown only while `conversationShown`: History or Settings
 * is not covering the conversation. Presentation only; nothing is sent to main.
 */
export function useSeenProblems(snapshot: Snapshot | null, conversationShown: boolean): SeenProblems {
  const seen = useRef<SeenProblems>(new Map());
  rememberShownProblems(seen.current, snapshot, conversationShown);
  return seen.current;
}

/** What the panel says when a call from these strips fails without a message of its own. */
const DISMISS_FAILED = "Could not dismiss that conversation.";
const MARK_ALL_FAILED = "Could not mark every reply as read.";

interface PanelStripsProps {
  snapshot: Snapshot;
  seen: SeenProblems;
  api: PanelBridge | undefined;
  /** The conversation on screen (a saved one while it is viewed). */
  shownId: string;
  /** Show a conversation (`null`: the focused one). Presentation only. */
  onShow(id: string | null): void;
  onShowAll(): void;
  onMarkRead(id: string): void;
  onError(message: string | null): void;
  /** A Couldn't start conversation was dismissed: its unsent text goes with it. */
  onDismissed(conversationId: string): void;
}

/**
 * Everything under the panel header, one line each and never the same fact twice
 * (docs/interface.md 6.15): first what concerns the conversation on screen (the at-capacity note,
 * the Couldn't start note), then other conversations, most urgent first: a request that needs an
 * answer, a conversation that stopped with a problem, then unread replies (6.14).
 */
export function PanelStrips({ snapshot, seen, api, shownId, onShow, onShowAll, onMarkRead, onError, onDismissed }: PanelStripsProps) {
  async function dismiss(conversationId: string) {
    onError(null);
    try {
      const result = await api?.dismissFailedStart({ conversationId });
      if (result && !result.ok) onError(result.error ?? DISMISS_FAILED);
      else if (result) onDismissed(conversationId);
    } catch {
      onError(DISMISS_FAILED);
    }
  }

  async function markAllRead() {
    onError(null);
    try {
      const result = await api?.markAllRead();
      if (result && !result.ok) onError(result.error ?? MARK_ALL_FAILED);
    } catch {
      onError(MARK_ALL_FAILED);
    }
  }

  return (
    <>
      <CapacityNote snapshot={snapshot} onShowAll={onShowAll} />
      <StartFailedNote snapshot={snapshot} onDismiss={(id) => void dismiss(id)} />
      <NeedsYouStrip snapshot={snapshot} onShow={onShow} />
      <AttentionStrip snapshot={snapshot} seen={seen} onShow={onShow} onShowAll={onShowAll} />
      <UnreadStrip snapshot={snapshot} shownId={shownId} onShow={onShow}
        onMarkRead={onMarkRead} onMarkAllRead={() => void markAllRead()} onShowAll={onShowAll} />
    </>
  );
}
