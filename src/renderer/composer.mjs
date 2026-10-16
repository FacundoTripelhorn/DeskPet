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
  return {
    hasSession,
    active,
    ended,
    running,
    settingUp,
    started,
    canSend: typeof text === "string" && text.trim().length > 0 && !settingUp && !ended,
    sendLabel: running ? "Queue" : "Send",
    canStartNew: started && !settingUp && !running && snapshot.queued === 0,
  };
}

/** Put an unsent message back without dropping anything typed since. */
export function restoreDraft(current, outgoing) {
  return current.trim() ? `${outgoing}\n${current}` : outgoing;
}
