import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { APPROVAL_ARM_MS, commandSegments } from "./approval-view.mjs";
import { Icon } from "./icons";
import type { PendingApproval } from "./types";

/**
 * A command Cursor wants to run, waiting for the person (Issue #19, approved design A).
 *
 * - The command is shown exactly as Cursor sent it, wrapped and never shortened; hidden
 *   characters appear as ⟨U+XXXX⟩ markers. Every other field of the request is listed.
 * - Allow once and Deny are ordinary buttons. Neither takes focus by itself, Tab reaches both,
 *   and typing in the composer never answers (it has its own Enter handler and no link to this).
 * - Allow once counts only after the card has been on screen, in a focused panel, for
 *   APPROVAL_ARM_MS; until then it is aria-disabled and clicks do nothing. The main process
 *   enforces the same rule, so this is only what the person sees.
 * - A held key (auto-repeat) never activates a button, and after the first answer both buttons
 *   wait for the result, so a double click sends one answer.
 */
/** Exact text: whitespace kept (CSS pre-wrap), hidden characters as visible markers. */
function ExactText({ text }: { text: string }) {
  return (
    <>
      {commandSegments(text).map((segment, index) => (segment.hidden
        ? <span key={index} className="permission-hidden" title={`Invisible or unusual character ${segment.code}`}>{segment.text}</span>
        : <span key={index}>{segment.text}</span>))}
    </>
  );
}

export function PermissionCard({ approval, where, folder, onAnswer }: {
  approval: PendingApproval;
  where: string;
  folder: string;
  onAnswer: (approval: PendingApproval, decision: "allow" | "deny") => Promise<void>;
}) {
  const [armed, setArmed] = useState(false);
  const [answering, setAnswering] = useState<"allow" | "deny" | null>(null);
  const answeringRef = useRef(false);
  const titleId = `permission-title-${approval.requestId}`;
  const whyId = `permission-why-${approval.requestId}`;

  useEffect(() => {
    const shownAt = performance.now();
    let focusedAt = document.hasFocus() ? shownAt : Number.POSITIVE_INFINITY;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      setArmed(false);
      if (!document.hasFocus() || document.visibilityState !== "visible") return;
      const due = Math.max(shownAt, focusedAt) + APPROVAL_ARM_MS - performance.now();
      timer = window.setTimeout(() => setArmed(document.hasFocus()), Math.max(0, due));
    };
    const onFocus = () => {
      focusedAt = performance.now();
      schedule();
    };
    const onBlur = () => {
      window.clearTimeout(timer);
      setArmed(false);
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [approval.requestId]);

  function answer(decision: "allow" | "deny") {
    if (answeringRef.current) return;
    if (decision === "allow" && !armed) return;
    answeringRef.current = true;
    setAnswering(decision);
    void onAnswer(approval, decision).finally(() => {
      answeringRef.current = false;
      setAnswering(null);
    });
  }

  /** Auto-repeat from a held Enter or Space never presses a button. */
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.repeat) event.preventDefault();
  }

  const allowBlocked = !armed || answering !== null;
  return (
    <section className="permission-card" data-request-id={approval.requestId} role="group" aria-labelledby={titleId} aria-describedby={whyId}>
      <div className="permission-head">
        <Icon name="terminal" />
        <h3 id={titleId}>Run a command?</h3>
        <span className="permission-where">{where}</span>
      </div>
      <pre className="permission-command" aria-label="Command"><ExactText text={approval.command} /></pre>
      {approval.details.length > 0 && (
        <div className="permission-details">
          <span className="permission-details-label">Also sent:</span>
          <dl>
            {approval.details.map(([name, text]) => (
              <div key={name} className="permission-detail">
                <dt><ExactText text={name} /></dt>
                {/* Shown as exactly as the command: two values that differ never look alike (Codex on #46). */}
                <dd><ExactText text={text} /></dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      <p id={whyId} className="permission-why">
        Cursor asked to run this in <b>{folder}</b>. A command can read and change files there{" "}
        <b>and anywhere else your account can reach</b>; the folder doesn't limit it.
      </p>
      <div className="permission-actions">
        <button
          type="button"
          className="permission-allow"
          aria-disabled={allowBlocked}
          onKeyDown={onKeyDown}
          onClick={() => answer("allow")}
        >
          {answering === "allow" ? "Allowing…" : "Allow once"}
        </button>
        <button
          type="button"
          className="permission-deny"
          aria-disabled={answering !== null}
          onKeyDown={onKeyDown}
          onClick={() => answer("deny")}
        >
          {answering === "deny" ? "Denying…" : "Deny"}
        </button>
        <span className="permission-hint">Typing below won't answer this</span>
      </div>
    </section>
  );
}
