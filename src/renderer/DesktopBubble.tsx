import { useEffect, useState, type CSSProperties, type MouseEvent } from "react";
import { shortCommand } from "./approval-view.mjs";
import { DesktopBubbleKind, HELLO_TEXT, desktopBubble, rememberBubbles, type DesktopBubble as Bubble } from "./desktop-bubble.mjs";
import { Icon } from "./icons";
import type { Snapshot } from "./types";

/**
 * The one desktop bubble the snapshot calls for (`docs/interface.md` 6.11), with what this page
 * remembers: which problem the panel already showed, and whether hello has had its turn.
 */
export function useDesktopBubble(snapshot: Snapshot | null, quickOpen: boolean): Bubble | null {
  const [memory, setMemory] = useState({ quickOpen, problemSeen: null as string | null, helloSeen: false });
  useEffect(() => {
    setMemory((previous) => {
      const next = rememberBubbles(snapshot, { ...previous, quickOpen });
      const same = next.problemSeen === previous.problemSeen && next.helloSeen === previous.helloSeen && next.quickOpen === previous.quickOpen;
      return same ? previous : next;
    });
  }, [snapshot, quickOpen]);
  return desktopBubble(snapshot, { ...memory, quickOpen });
}

interface DesktopBubbleProps {
  bubble: Bubble;
  style: CSSProperties;
  /** Needs you: opens the panel on the waiting request. */
  onReview(): void;
  /** A problem or a finished reply: opens the panel. */
  onOpenPanel(): void;
  /** The problem bubble: the panel's chat on that conversation, never a reconnect. */
  onOpenProblem(): void;
  /** Hello: opens the Quick Bubble, as a click on Dinosaurio does. */
  onHello(): void;
}

/** A desktop bubble. Each one opens something; none answers a request or starts Cursor. */
export function DesktopBubble({ bubble, style, onReview, onOpenPanel, onOpenProblem, onHello }: DesktopBubbleProps) {
  const act = (action: () => void) => (event: MouseEvent) => {
    event.stopPropagation();
    action();
  };
  const common = { type: "button" as const, style, onPointerDown: (event: { stopPropagation(): void }) => event.stopPropagation() };
  switch (bubble.kind) {
    case DesktopBubbleKind.NEEDS_YOU:
      return (
        <button {...common} className="speech-bubble speech-needs" onClick={act(onReview)}>
          <span className="speech-bubble-text">
            {bubble.command !== null
              ? <><strong>Needs you</strong> · Run <code>{shortCommand(bubble.command, 40)}</code>?</>
              : <><strong>Needs you</strong> · in another conversation</>}
          </span>
          <span className="speech-needs-open">Open to answer ›</span>
        </button>
      );
    case DesktopBubbleKind.PROBLEM:
      return (
        <button {...common} className="speech-bubble speech-problem" onClick={act(onOpenProblem)}>
          <span className="speech-problem-title"><Icon name="warning" />{bubble.title}</span>
          <span className="speech-bubble-text">{bubble.body}</span>
          <span className="speech-action">Open ›</span>
        </button>
      );
    case DesktopBubbleKind.HELLO:
      return (
        <button {...common} className="speech-bubble speech-hello" onClick={act(onHello)}>
          <span className="speech-bubble-text">{HELLO_TEXT}</span>
        </button>
      );
    default:
      return (
        <button {...common} className="speech-bubble" onClick={act(onOpenPanel)}>
          <span className="speech-bubble-text">{bubble.text}</span>
          <span className="speech-action">Click to read</span>
        </button>
      );
  }
}
