/**
 * Cursor connection guidance, derived only from the controller snapshot.
 * Pure functions, so the wording and the rules for when it shows are testable
 * without a browser. Nothing here starts Cursor, reads a login, or runs a command.
 */

import { PanelPhase } from "../app/pet-state.mjs";

/** The one command the notice offers. DeskPet only copies it; the person runs it. */
export const LOGIN_COMMAND = "agent login";

const PHASE_LABEL = {
  idle: "Listening",
  working: "Working",
  completed: "Done",
  cancelled: "Stopped",
  disconnected: "Disconnected",
  error: "Something went wrong",
  stalled: "No reply for a while",
};

/**
 * The compact notice shown above the chat when Cursor cannot be used yet, or null.
 *
 * It appears only after a real check or a first message found the problem, never
 * on a plain panel open, and never once a conversation exists or while one is
 * starting. It reads `cli` and `auth` codes and prints only its own wording,
 * never error text. The composer is not touched by it.
 *
 * `actions` are the only things the notice offers. Each maps to a fixed bridge
 * call; none takes input from the snapshot.
 */
export function connectionNotice(snapshot) {
  if (!snapshot || snapshot.viewing || snapshot.setup) return null;
  if (snapshot.sessions?.length > 0) return null;
  const { cli, auth } = snapshot;
  if (!auth?.checked || auth.authenticated) return null;

  if (auth.reasonCode === "cli-missing" || cli?.available === false) {
    return {
      kind: "cli-missing",
      title: "Cursor CLI not found",
      body: "Dinosaurio talks to Cursor through its command-line tool, agent. Install it, then check again.",
      actions: ["install-guide", "check"],
      reassurance: null,
    };
  }
  if (auth.reasonCode === "connection-failed") {
    return {
      kind: "connection-failed",
      title: "Couldn't connect to Cursor",
      body: "Cursor didn't answer, or stopped before it was ready.",
      actions: ["check"],
      reassurance: null,
    };
  }
  return {
    kind: "login-required",
    title: "Sign in to Cursor",
    body: `Run ${LOGIN_COMMAND} in a terminal, then check again.`,
    actions: ["copy-login", "check"],
    reassurance: "Your Cursor login stays with Cursor. DeskPet never reads or stores it.",
  };
}

/** @param {{ activity?: string | null, messages: { role: string, status: string, content: string }[] }} snapshot */
export function isThinking(snapshot) {
  const streaming = [...snapshot.messages].reverse().find((message) => message.role === "assistant" && message.status === "streaming");
  return !snapshot.activity && !streaming?.content;
}

/** The header status line's tones: each panel phase, plus setup, a Cursor problem and a waiting command. */
export const StatusTone = Object.freeze({ ...PanelPhase, SETUP: "setup", ATTENTION: "attention", NEEDS: "needs" });

/**
 * One truthful header status. No timer, no invented progress, no approval claim.
 * `checking` is the panel's own "Check again" in flight.
 */
export function panelStatus(snapshot, { checking = false } = {}) {
  if (checking) return { text: "Checking Cursor…", tone: StatusTone.SETUP };
  if (snapshot.setup === "connecting") return { text: "Connecting to Cursor…", tone: StatusTone.SETUP };
  if (snapshot.setup === "starting") return { text: "Starting conversation…", tone: StatusTone.SETUP };
  const notice = connectionNotice(snapshot);
  if (notice) {
    const text = notice.kind === "cli-missing" ? "Cursor not found"
      : notice.kind === "login-required" ? "Authentication required"
        : "Connection failed";
    return { text, tone: StatusTone.ATTENTION };
  }
  const phase = snapshot.phase;
  // A command waits for the person. That outranks "Working" and a stall.
  if ((snapshot.approvals?.length ?? 0) > 0 && phase !== PanelPhase.DISCONNECTED) return { text: "Needs you", tone: StatusTone.NEEDS };
  if (phase === PanelPhase.IDLE) return { text: snapshot.messages.length ? "Ready" : "Listening", tone: StatusTone.IDLE };
  if (phase === PanelPhase.WORKING) {
    return { text: isThinking(snapshot) ? "Thinking…" : PHASE_LABEL.working, tone: StatusTone.WORKING };
  }
  return { text: PHASE_LABEL[phase] ?? PHASE_LABEL.error, tone: phase };
}

const UNCONFIRMED = "DeskPet couldn't confirm that your message was sent. It is back in the box. Check the conversation before sending it again.";
const UNSENT_DEFAULT = "Your message was not sent. It is back in the box.";

/**
 * What the composer does with the result of a send.
 *
 * - Cursor never accepted it (`unsent`): put the text back, without dropping
 *   anything typed since (see `restoreDraft`).
 * - The IPC call itself failed, so it is unknown whether the main process took
 *   it: put it back and say so, rather than lose it or pretend it was sent.
 * - Cursor accepted it and the turn then failed: the message is in the
 *   conversation, so restoring it would duplicate it.
 */
export function sendOutcome(result, { threw = false } = {}) {
  if (threw || !result) return { restore: true, error: UNCONFIRMED };
  if (result.ok) return { restore: false, error: null };
  const unsent = result.unsent === true;
  const message = typeof result.error === "string" && result.error ? result.error : null;
  return {
    restore: unsent,
    error: message ?? (unsent ? UNSENT_DEFAULT : "Could not send the message."),
  };
}

/**
 * The error row's text. A status problem the notice already explains is not
 * repeated underneath it, but any other error still shows.
 */
export function visibleError(snapshot, actionError, notice) {
  const explained = notice && snapshot.errorKind === "status"
    && (!actionError || actionError === snapshot.error);
  if (explained) return null;
  return actionError || snapshot.error || null;
}
