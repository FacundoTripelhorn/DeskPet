// @ts-check
import { PanelPhase } from "../app/pet-state.mjs";
import { needsYouAttention } from "./approval-view.mjs";

/**
 * Dinosaurio's desktop bubbles (`docs/interface.md` 6.11): at most one at a time, highest
 * priority first. Pure and derived only from the snapshot and what this page already showed, so
 * no bubble comes from a timer or a model call, and none answers anything.
 */

/**
 * The snapshot fields read here; tests pass partial snapshots.
 * @typedef {Partial<import("./types").Snapshot>} BubbleSnapshot
 * @typedef {{ kind: "needs-you", command: string | null }
 *   | { kind: "problem", title: string, body: string, key: string }
 *   | { kind: "hello" }
 *   | { kind: "reply", text: string }} DesktopBubble
 * @typedef {{ quickOpen: boolean, problemSeen: string | null, helloSeen: boolean }} BubbleMemory
 */

/** The bubbles, in priority order. */
export const DesktopBubbleKind = Object.freeze({
  NEEDS_YOU: "needs-you",
  PROBLEM: "problem",
  HELLO: "hello",
  REPLY: "reply",
});

/** The turn ended with a problem the person has not looked at in the panel yet. */
const PROBLEM_COPY = Object.freeze({
  [PanelPhase.DISCONNECTED]: {
    title: "Cursor stopped.",
    body: "DeskPet kept this conversation locally. Open it to see what happened.",
  },
  [PanelPhase.ERROR]: {
    title: "The reply did not finish.",
    body: "Open the conversation to see what happened.",
  },
});

/** Hello's two lines (docs/interface.md 6.11): a bold greeting, then what to do. */
export const HELLO_TITLE = "Hi, I'm Dinosaurio.";
export const HELLO_BODY = "Click me to talk.";

/**
 * Which problem the focused conversation shows, as a key that changes with each new one, or null.
 * The panel showing it once is what puts the bubble away (`problemSeen`).
 * @param {BubbleSnapshot | null | undefined} snapshot
 */
export function problemKey(snapshot) {
  const phase = snapshot?.phase;
  if (phase !== PanelPhase.DISCONNECTED && phase !== PanelPhase.ERROR) return null;
  const id = snapshot?.conversation?.id;
  if (!id) return null;
  // The last message's id, not the message count: a long conversation keeps a fixed number of
  // messages in memory, so its count stops changing while new turns still fail.
  const messages = snapshot?.messages ?? [];
  return `${id}:${phase}:${messages[messages.length - 1]?.id ?? ""}`;
}

/**
 * First launch: nothing has been said yet and the welcome help is still on.
 * @param {BubbleSnapshot} snapshot
 */
function helloDue(snapshot) {
  return snapshot.firstRun?.helpDismissed === false
    && !snapshot.setup
    && (snapshot.messages?.length ?? 0) === 0
    && (snapshot.sessions?.length ?? 0) === 0
    && (snapshot.history?.items?.length ?? 0) === 0;
}

/**
 * The one desktop bubble to show, or null. Needs you, then a problem, then hello, then a finished
 * reply's preview. Needs you and the reply preview are already gated by main (panel and Quick
 * Bubble closed, desktop previews on); the problem and hello bubbles follow the same rule here.
 * @param {BubbleSnapshot | null | undefined} snapshot
 * @param {BubbleMemory} memory
 * @returns {DesktopBubble | null}
 */
export function desktopBubble(snapshot, { quickOpen, problemSeen, helloSeen }) {
  if (!snapshot) return null;
  if (snapshot.needsYou?.desktop === true && !quickOpen) {
    return { kind: DesktopBubbleKind.NEEDS_YOU, command: needsYouAttention(snapshot).focused?.command ?? null };
  }
  const quiet = !snapshot.panelOpen && !quickOpen && snapshot.settings?.desktopPreviews !== false;
  const key = problemKey(snapshot);
  if (quiet && key !== null && key !== problemSeen) {
    const copy = PROBLEM_COPY[/** @type {keyof typeof PROBLEM_COPY} */ (snapshot.phase)];
    return { kind: DesktopBubbleKind.PROBLEM, ...copy, key };
  }
  if (quiet && !helloSeen && helloDue(snapshot)) return { kind: DesktopBubbleKind.HELLO };
  const text = snapshot.speechPreview?.text ?? "";
  return text ? { kind: DesktopBubbleKind.REPLY, text } : null;
}

/**
 * Whether a desktop bubble may show for this snapshot, before what the pet page already showed:
 * main asks for the bubble's edge-aware placement whenever this is true. Placement only moves the
 * bubble inside the pet window, so asking for one that the page then keeps hidden costs nothing.
 * @param {BubbleSnapshot | null | undefined} snapshot
 */
export function desktopBubbleMayShow(snapshot) {
  const quickOpen = snapshot?.quickBubbleOpen === true;
  return desktopBubble(snapshot, { quickOpen, problemSeen: null, helloSeen: false }) !== null;
}

/**
 * What the page remembers after a snapshot: a problem's bubble goes away once the person saw that
 * conversation, in the Quick Bubble or in the panel's chat (not while the panel shows another,
 * saved conversation). Opening either once puts hello away for good.
 * @param {BubbleSnapshot | null | undefined} snapshot
 * @param {BubbleMemory} memory
 * @returns {BubbleMemory}
 */
export function rememberBubbles(snapshot, memory) {
  const shown = snapshot?.panelOpen === true || memory.quickOpen;
  const chatShown = (snapshot?.panelOpen === true && !snapshot?.viewing) || memory.quickOpen;
  const key = problemKey(snapshot);
  return {
    quickOpen: memory.quickOpen,
    problemSeen: chatShown && key !== null ? key : memory.problemSeen,
    helloSeen: memory.helloSeen || shown,
  };
}
