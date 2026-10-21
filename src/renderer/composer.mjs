/**
 * Composer gating, derived only from the controller snapshot.
 * "Setting up" is `snapshot.setup`, which the controller sets before its first
 * await and clears once the session exists or setup fails. A send that slips in
 * before that snapshot arrives joins the same pending setup in the controller.
 */
export function composerState(snapshot, text) {
  const hasSession = snapshot.sessions.length > 0;
  const active = snapshot.sessions.some((session) => session.active);
  const ended = hasSession && !active;
  const running = snapshot.phase === "working" || snapshot.phase === "stalled";
  const settingUp = Boolean(snapshot.setup);
  const started = hasSession || settingUp;
  // A saved conversation on screen is read-only; sending never continues it.
  const viewing = Boolean(snapshot.viewing);
  return {
    hasSession,
    active,
    ended,
    running,
    settingUp,
    started,
    viewing,
    canSend: typeof text === "string" && text.trim().length > 0 && !settingUp && !ended && !viewing,
    sendLabel: running ? "Queue" : "Send",
    canStartNew: started && !settingUp && !running && snapshot.queued === 0,
  };
}

/**
 * Whether the panel's unsent text should keep the global Quick Bubble shortcut from hiding
 * the panel (Issue #33). Hiding never deletes it (the hidden panel keeps its state), but the
 * person would lose sight of it. Whitespace is not a draft, and while a saved conversation
 * is on screen the composer is replaced, so the text is not visible to keep in view anyway.
 */
export function draftHoldsPanel(text, { readOnly = false } = {}) {
  return typeof text === "string" && text.trim() !== "" && readOnly !== true;
}

/** Put an unsent message back without dropping anything typed since. */
export function restoreDraft(current, outgoing) {
  return current.trim() ? `${outgoing}\n${current}` : outgoing;
}

/**
 * Keep the composer one line until a draft actually needs more room.
 * Scroll after 128 DIP instead of taking over the conversation viewport.
 * The renderer calls this after draft changes (including failed-send restores).
 */
export function resizeComposer(textarea) {
  if (!textarea) return;
  textarea.style.height = "auto";
  const next = Math.min(128, Math.max(56, textarea.scrollHeight));
  textarea.style.height = `${next}px`;
}

/**
 * IME composition and Shift+Enter must not submit. Ctrl+Enter remains supported
 * for people who already use the old shortcut, but plain Enter is the default.
 */
export function shouldSendOnKey(event) {
  return event?.key === "Enter" && !event.shiftKey && !event.altKey
    && !event.isComposing && !event.nativeEvent?.isComposing
    && event.keyCode !== 229 && event.nativeEvent?.keyCode !== 229;
}

/** A context change needs explicit confirmation once a Cursor session exists. */
export function contextChangeNeedsConfirmation(snapshot) {
  return Boolean(snapshot?.sessions?.length || snapshot?.setup);
}

/** Explain why the project picker is unavailable rather than burying the reason under disabled choices. */
export function contextSwitchNotice(snapshot, navigating = false) {
  if (navigating) return {
    title: "Please wait",
    detail: "Another action is finishing. You can switch projects when it completes.",
  };
  if (snapshot?.setup) return {
    title: "Conversation is starting",
    detail: "Wait until the Cursor session finishes starting before switching projects.",
  };
  if (snapshot?.phase === "working" || snapshot?.phase === "stalled") return {
    title: "Can't switch projects during a reply",
    detail: "Dinosaurio is still working. Wait for the reply to finish, or use Stop in the chat before switching projects.",
  };
  if (snapshot?.queued > 0) return {
    title: "Messages are still queued",
    detail: "Wait for queued messages to finish, or remove them from the chat before switching projects.",
  };
  return null;
}
