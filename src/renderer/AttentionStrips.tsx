import { needsYouElsewhere } from "./active-now.mjs";
import { attentionElsewhere, capacityNote, shownFailedStart, type SeenProblems } from "./attention.mjs";
import { Icon } from "./icons";
import { unreadElsewhere } from "./read-tracking.mjs";
import type { Snapshot } from "./types";

/**
 * A command waits for an answer in a conversation that is not on screen: the focused one while a
 * saved conversation is shown, or another live one. The strip only opens it; nothing is answered
 * here. Always mounted, so a new request is announced politely.
 */
export function NeedsYouStrip({ snapshot, onShow }: { snapshot: Snapshot; onShow(id: string | null): void }) {
  const waiting = needsYouElsewhere(snapshot);
  return (
    <div className="needs-you-live" role="status">
      {waiting && (
        <div className="unread-strip needs-you-strip">
          <Icon name="terminal" />
          <span className="unread-strip-text">
            <strong>Needs you</strong> · {waiting.focused
              ? "Cursor is waiting for an answer in your current chat"
              : `Cursor is waiting for an answer in ${waiting.label}`}
          </span>
          <span className="unread-strip-actions">
            <button
              type="button"
              className="small"
              onClick={() => onShow(waiting.focused ? null : waiting.conversationId)}
              aria-label={waiting.focused ? "Review" : `Review “${waiting.title}”`}
            >
              Review
            </button>
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * A background conversation stopped with a problem: Failed, Disconnected or Couldn't start. It is
 * named by its status, title and folder only. **Open** shows it and **Show** opens History; neither
 * ends, stops or retries anything. Always mounted, so a new one is announced politely.
 */
export function AttentionStrip({ snapshot, seen, onShow, onShowAll }: {
  snapshot: Snapshot;
  seen: SeenProblems;
  onShow(id: string | null): void;
  onShowAll(): void;
}) {
  const attention = attentionElsewhere(snapshot, seen);
  const one = attention?.one;
  const named = one ? [one.status, one.title, one.label].filter(Boolean).join(" · ") : undefined;
  return (
    <div className="attention-live" role="status" aria-live="polite">
      {attention && (
        <div className="unread-strip attention-strip">
          <Icon name="warning" />
          <span className="unread-strip-text" title={named}>
            {one
              ? <><strong>{one.status}</strong> · {one.title}{one.label ? ` · ${one.label}` : ""}</>
              : <><strong>{attention.count} conversations</strong> need attention</>}
          </span>
          <span className="unread-strip-actions">
            {one
              ? <button type="button" className="small" onClick={() => onShow(one.conversationId)} aria-label={`Open “${one.title}”`}>Open</button>
              : <button type="button" className="small" onClick={onShowAll}>Show</button>}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * The conversation on screen could not start because every session slot is taken. Its text stays
 * in the composer; **Show** opens History, where Active now lists the sessions. Nothing here ends
 * anything, and nothing is ended to make room.
 */
export function CapacityNote({ snapshot, onShowAll }: { snapshot: Snapshot; onShowAll(): void }) {
  const note = capacityNote(snapshot);
  return (
    <div className="capacity-live" role="status" aria-live="polite">
      {note && (
        <div className="unread-strip capacity-note">
          <Icon name="history" />
          <span className="unread-strip-text" title={note.text}>{note.text}</span>
          <span className="unread-strip-actions">
            <button type="button" className="small" onClick={onShowAll} aria-label="Show Active now in History">Show</button>
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * The conversation on screen is a Couldn't start one. Sending again retries it; **Dismiss** removes
 * it from Active now with its unsent text, without retrying. Main accepts that only for the
 * conversation on screen, and it ends or cancels nothing.
 */
export function StartFailedNote({ snapshot, onDismiss }: { snapshot: Snapshot; onDismiss(conversationId: string): void }) {
  const failed = shownFailedStart(snapshot);
  if (!failed) return null;
  return (
    <div className="unread-strip start-failed-note">
      <Icon name="warning" />
      <span className="unread-strip-text">
        <strong>Couldn't start</strong> · Send again to retry, or dismiss it and its unsent text.
      </span>
      <span className="unread-strip-actions">
        <button type="button" className="small quiet" onClick={() => onDismiss(failed.conversationId)}
          aria-label={`Dismiss “${failed.title}” and its unsent text`}>
          Dismiss
        </button>
      </span>
    </div>
  );
}

interface UnreadStripProps {
  snapshot: Snapshot;
  /** The conversation on screen; its own unread replies are read by scrolling, not here. */
  shownId: string;
  onShow(id: string | null): void;
  onMarkRead(id: string): void;
  onMarkAllRead(): void;
  onShowAll(): void;
}

/** Unread replies in conversations other than the one on screen. Always mounted, so a new one is announced politely. */
export function UnreadStrip({ snapshot, shownId, onShow, onMarkRead, onMarkAllRead, onShowAll }: UnreadStripProps) {
  const elsewhere = unreadElsewhere(snapshot.unread, shownId);
  return (
    <div className="unread-live" role="status">
      {elsewhere && (
        <div className="unread-strip">
          <span className="unread-dot" aria-hidden="true" />
          <span className="unread-strip-text" title={elsewhere.text}>{elsewhere.text}</span>
          <span className="unread-strip-actions">
            {elsewhere.kind === "one" ? (
              <>
                <button type="button" className="small" onClick={() => onShow(elsewhere.current ? null : elsewhere.id)}>Open</button>
                <button type="button" className="small quiet" onClick={() => onMarkRead(elsewhere.id)}>Mark as read</button>
              </>
            ) : (
              <>
                <button type="button" className="small" onClick={onShowAll}>Show</button>
                <button type="button" className="small quiet" onClick={onMarkAllRead}>Mark all as read</button>
              </>
            )}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * The Quick Bubble's banner for a request in a conversation that is not focused. Its command is
 * not shown; Review opens the panel on that conversation, where its card is.
 */
export function QuickNeedsElsewhere({ onReview }: { onReview(): void }) {
  return (
    <div className="qb-unread qb-needs qb-needs-elsewhere" role="status">
      <Icon name="terminal" />
      <span className="qb-unread-text">
        <strong>Needs you</strong> · in another conversation
      </span>
      <button type="button" className="qb-link" onClick={onReview} aria-label="Review the waiting request">Review</button>
    </div>
  );
}
