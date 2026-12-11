import { useEffect, useRef, useState } from "react";
import { armEndSession, endSessionStillValid, endSessionText } from "./active-now.mjs";
import type { PanelBridge, Snapshot } from "./types";

interface EndConfirm {
  conversationId: string;
  sessionId: string;
  stopRunning: boolean;
}

/**
 * Focus-first End session (`docs/design.md`, "Focus and the snapshot"). `ask` names the conversation to end; the
 * confirmation arms only on a snapshot that shows it focused with a live session, bound to that
 * runtime instance and to whether a reply was running, and closes itself, sending nothing, when
 * either changes.
 */
export function useEndSession(snapshot: Snapshot | null, api: PanelBridge | undefined, onError: (message: string | null) => void) {
  const [pending, setPending] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<EndConfirm | null>(null);
  const confirmRef = useRef(confirm);
  confirmRef.current = confirm;
  const keepRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!snapshot) return;
    if (pending) {
      const armed = armEndSession(pending, snapshot);
      if (armed) {
        setPending(null);
        setConfirm(armed);
      } else if (!snapshot.live.some((row) => row.conversationId === pending)) {
        setPending(null);
      }
    }
    if (confirm && !endSessionStillValid(confirm, snapshot)) setConfirm(null);
  }, [snapshot, pending, confirm]);

  // Keyboard focus goes to the safe choice, never to End session itself.
  const key = confirm ? `${confirm.conversationId}:${confirm.sessionId}` : null;
  useEffect(() => {
    if (!key) return undefined;
    const frame = requestAnimationFrame(() => keepRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [key]);

  return {
    keepRef,
    /** The armed confirmation, while it still matches what is on screen. */
    confirm: confirm && snapshot && endSessionStillValid(confirm, snapshot) ? confirm : null,
    isOpen: () => confirmRef.current !== null,
    ask(conversationId: string) {
      setConfirm(null);
      setPending(conversationId);
    },
    /** Another navigation replaces a request whose confirmation has not shown yet. */
    forget: () => setPending(null),
    close: () => setConfirm(null),
    end() {
      const current = confirmRef.current;
      setConfirm(null);
      if (current) void sendEndSession(api, current, onError);
    },
  };
}

/** The one place the panel ends a session: the confirmed conversation and runtime instance only. */
async function sendEndSession(api: PanelBridge | undefined, confirm: EndConfirm, onError: (message: string | null) => void) {
  onError(null);
  try {
    const result = await api?.endSession(confirm);
    if (result && !result.ok) onError(result.error ?? "Could not end that Cursor session.");
  } catch {
    onError("Could not end that Cursor session.");
  }
}

/** The confirmation under the composer: it names the conversation and whether a reply stops. */
export function EndSessionConfirm({ session, snapshot }: { session: ReturnType<typeof useEndSession>; snapshot: Snapshot }) {
  const { confirm } = session;
  if (!confirm) return null;
  return (
    <div className="confirm-row end-session-confirm" role="group" aria-label="Confirm end session">
      <span>{endSessionText(confirm, snapshot)}</span>
      <button type="button" className="small danger" onClick={session.end}>
        {confirm.stopRunning ? "Stop and end" : "End session"}
      </button>
      <button type="button" className="small" ref={session.keepRef} onClick={session.close}>Keep</button>
    </div>
  );
}
