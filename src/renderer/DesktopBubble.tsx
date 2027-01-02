import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { shortCommand } from "./approval-view.mjs";
import { bubblePlaceStyle } from "./bubble-place";
import { DesktopBubbleKind, HELLO_BODY, HELLO_TITLE, desktopBubble, rememberBubbles, type DesktopBubble as Bubble } from "./desktop-bubble.mjs";
import { Face as Faces, PortraitUse } from "../pet/portraits.mjs";
import { DinosaurioPortrait, type FaceName } from "./DinosaurioPortrait";
import { Icon } from "./icons";
import type { BubblePlace, Snapshot } from "./types";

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
  /** Where main placed it: like the Quick Bubble, with its pointer on Dinosaurio. */
  place: BubblePlace;
  /** Needs you: opens the panel on the waiting request. */
  onReview(): void;
  /** A problem or a finished reply: opens the panel. */
  onOpenPanel(): void;
  /** The problem bubble: the panel's chat on that conversation, never a reconnect. */
  onOpenProblem(): void;
  /** Hello: opens the Quick Bubble, as a click on Dinosaurio does. */
  onHello(): void;
}

/** Dinosaurio's small face beside a bubble's words; the words say what it is. */
function Face({ face, children }: { face: FaceName; children: ReactNode }) {
  return (
    <span className="speech-row">
      <span className="speech-face"><DinosaurioPortrait use={PortraitUse.BUBBLE} face={face} decorative /></span>
      <span className="speech-body">{children}</span>
    </span>
  );
}

/** A desktop bubble. Each one opens something; none answers a request or starts Cursor. */
export function DesktopBubble({ bubble, place, onReview, onOpenPanel, onOpenProblem, onHello }: DesktopBubbleProps) {
  const act = (action: () => void) => (event: MouseEvent) => {
    event.stopPropagation();
    action();
  };
  const common = {
    type: "button" as const,
    style: bubblePlaceStyle(place),
    onPointerDown: (event: { stopPropagation(): void }) => event.stopPropagation(),
  };
  const shell = `speech-bubble speech-${place.placement}`;
  switch (bubble.kind) {
    case DesktopBubbleKind.NEEDS_YOU:
      return (
        <button {...common} className={`${shell} speech-needs`} onClick={act(onReview)}>
          <Face face={Faces.SURPRISED}>
            <span className="speech-bubble-text">
              {bubble.command !== null
                ? <><strong>Needs you</strong> · Run <code>{shortCommand(bubble.command, 40)}</code>?</>
                : <><strong>Needs you</strong> · in another conversation</>}
            </span>
          </Face>
          <span className="speech-needs-open">Open to answer ›</span>
        </button>
      );
    case DesktopBubbleKind.PROBLEM:
      return (
        <button {...common} className={`${shell} speech-problem`} onClick={act(onOpenProblem)}>
          <span className="speech-problem-title"><Icon name="warning" />{bubble.title}</span>
          <span className="speech-bubble-text">{bubble.body}</span>
          <span className="speech-action">Open ›</span>
        </button>
      );
    case DesktopBubbleKind.HELLO:
      return (
        <button {...common} className={`${shell} speech-hello`} onClick={act(onHello)}>
          <Face face={Faces.NEUTRAL}><strong>{HELLO_TITLE}</strong> <span className="speech-line">{HELLO_BODY}</span></Face>
        </button>
      );
    default:
      return (
        <button {...common} className={shell} onClick={act(onOpenPanel)}>
          <Face face={Faces.HAPPY}><span className="speech-bubble-text">{bubble.text}</span></Face>
          <span className="speech-action">Click to read</span>
        </button>
      );
  }
}
