import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import type { PanelBridge } from "./bridge";
import type { createChatFollow } from "./chat-follow.mjs";

type ChatFollow = ReturnType<typeof createChatFollow>;

/** At most this many visible card ids go to main in one report. */
const MAX_PRESENTED = 8;
/** A card counts as on screen as soon as any of it shows. */
const VISIBLE_THRESHOLD = 0.01;
const REQUEST_SELECTOR = "[data-request-id]";

const cardFor = (chat: HTMLElement, requestId: string) => chat.querySelector(`[data-request-id="${requestId}"]`);

interface ApprovalReveal {
  chatRef: RefObject<HTMLDivElement | null>;
  follow: RefObject<ChatFollow | null>;
  /** The waiting request ids, joined with commas, in the order the snapshot lists them. */
  approvalKey: string;
  conversationId: string | undefined;
  /** Anything that changes what covers the chat: the panel view and the saved conversation shown. */
  coverKey: string;
}

/**
 * A card that just appeared is scrolled into view (without moving focus), so a request is never
 * waiting below the fold. A request counts as revealed only once its card was actually found and
 * scrolled to: if Settings, History or a saved conversation covered it, the reveal is tried again
 * when the conversation shows. Repeated snapshots of a revealed request do nothing.
 */
export function useApprovalReveal({ chatRef, follow, approvalKey, conversationId, coverKey }: ApprovalReveal): void {
  const revealedApprovals = useRef(new Set<string>());
  useLayoutEffect(() => {
    const ids = approvalKey ? approvalKey.split(",") : [];
    // When a revealed card disappears, restore following only if the same conversation
    // was following beforehand and there was no intervening user scroll or transcript focus.
    if (follow.current?.approvalsChanged(ids, conversationId)) {
      const chat = chatRef.current;
      if (chat) chat.scrollTop = chat.scrollHeight;
    }
    for (const id of [...revealedApprovals.current]) if (!ids.includes(id)) revealedApprovals.current.delete(id);
    const pending = ids.filter((id) => !revealedApprovals.current.has(id));
    if (pending.length === 0) return;
    const newest = pending[pending.length - 1];
    const reveal = () => {
      const chat = chatRef.current;
      const node = chat ? cardFor(chat, newest) : null;
      if (!chat || !node) return;
      // The whole card when it fits, its buttons last; otherwise its top, so the command shows first.
      const fits = node.getBoundingClientRect().height <= chat.clientHeight;
      // Following to the bottom must not hide this approval behind a queued message
      // rendered after it. Determine where the card would land after bottom-scrolling.
      const remainingScroll = Math.max(0, chat.scrollHeight - chat.clientHeight - chat.scrollTop);
      const hiddenAtBottom = node.getBoundingClientRect().top - remainingScroll < chat.getBoundingClientRect().top;
      const pauseFollowing = !fits || hiddenAtBottom;
      // The prior follow intent comes back when the card disappears, provided the reader does not
      // deliberately scroll or focus elsewhere in the meantime.
      follow.current?.approvalRevealed({
        requestId: newest,
        conversationId: conversationId ?? "",
        pauseFollowing,
      });
      node.scrollIntoView({ block: fits ? "end" : "start" });
      for (const id of pending) {
        if (cardFor(chat, id)) revealedApprovals.current.add(id);
      }
    };
    reveal();
    // A panel that loads while a request waits lays out again once its fonts arrive.
    void document.fonts?.ready.then(reveal);
  }, [approvalKey, coverKey]);
}

interface ApprovalPresence {
  api: PanelBridge | undefined;
  chatRef: RefObject<HTMLDivElement | null>;
  approvalKey: string;
  conversationId: string | undefined;
  /** History, Settings or a saved conversation covers the live chat. */
  hidden: boolean;
  /** Reopening the panel reports the cards again. */
  panelOpen: boolean | undefined;
}

/**
 * Tell main which approval cards are actually visible. No timestamp leaves the panel. History,
 * Settings and a saved view report an empty set so Allow once cannot arm.
 */
export function useApprovalPresence({ api, chatRef, approvalKey, conversationId, hidden, panelOpen }: ApprovalPresence): void {
  useEffect(() => {
    if (!api || !conversationId) return undefined;
    const chat = chatRef.current;
    if (hidden || !chat || typeof IntersectionObserver === "undefined") {
      api.reportApprovalsPresented({ conversationId, requestIds: [] });
      return undefined;
    }
    const visible = new Set<string>();
    const send = () => api.reportApprovalsPresented({ conversationId, requestIds: [...visible].slice(0, MAX_PRESENTED) });
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.requestId;
        if (!id) continue;
        if (entry.isIntersecting) visible.add(id);
        else visible.delete(id);
      }
      send();
    }, { root: chat, threshold: VISIBLE_THRESHOLD });
    const nodes = chat.querySelectorAll(REQUEST_SELECTOR);
    nodes.forEach((node) => observer.observe(node));
    if (nodes.length === 0) send();
    return () => observer.disconnect();
  }, [api, approvalKey, hidden, conversationId, panelOpen]);
}
