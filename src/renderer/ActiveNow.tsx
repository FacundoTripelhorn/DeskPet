import { activeNow, type ActiveRow } from "./active-now.mjs";
import { contextText } from "./history.mjs";
import type { LiveConversation, Snapshot } from "./types";

interface ActiveNowProps {
  snapshot: Snapshot;
  /** Show a live conversation. Presentation only: nothing is cancelled or ended. */
  onOpenLive(row: LiveConversation): void;
  /** Focus-first End session: shows the conversation, then its confirmation (`docs/design.md`, "Focus and the snapshot"). */
  onEndSession(row: LiveConversation): void;
}

/**
 * Active now, at the top of History: every live conversation with its status and project, and
 * how many of the session slots are in use. Shown once something runs in the background.
 */
export function ActiveNowGroup({ snapshot, onOpenLive, onEndSession }: ActiveNowProps) {
  const active = activeNow(snapshot);
  if (!active.visible || !active.capacity) return null;
  const { capacity } = active;
  return (
    <>
      <section className="active-now" aria-labelledby="active-now-heading">
        <div className="history-group-head">
          <h3 id="active-now-heading">Active now</h3>
          <span
            className={`capacity-chip${capacity.full ? " capacity-full" : ""}`}
            role="img"
            aria-label={capacity.label}
            title={capacity.full ? `${capacity.label}. End one to start another conversation.` : capacity.label}
          >
            {capacity.text}
          </span>
        </div>
        <ul className="history-list active-now-list">
          {active.rows.map((row) => (
            <ActiveNowRow key={row.conversationId} row={row} onOpenLive={onOpenLive} onEndSession={onEndSession} />
          ))}
        </ul>
      </section>
      {/* The ordinary list below leaves out the conversations listed here (historyRows). */}
      <h3 className="history-group-title">Other conversations</h3>
    </>
  );
}

function ActiveNowRow({ row, onOpenLive, onEndSession }: { row: ActiveRow } & Omit<ActiveNowProps, "snapshot">) {
  const unread = row.unread > 0;
  return (
    <li className={`history-item active-row${row.shown ? " history-selected" : ""}`}>
      <button
        type="button"
        className="history-open"
        aria-current={row.shown ? "true" : undefined}
        onClick={() => onOpenLive(row)}
      >
        <span className="history-title">
          {unread && <span className="unread-dot" aria-hidden="true" />}
          {row.title}
        </span>
        <span className="history-meta">
          <span className={`live-status header-status-${row.label.tone}`}>
            <span className="header-status-dot" aria-hidden="true" />
            {row.label.text}
          </span>
          <span className={`context-chip context-${row.context.kind}`}>{contextText(row.context)}</span>
          {row.queued > 0 && <span className="history-badge">{row.queued} queued</span>}
          {unread && <span className="history-badge badge-unread">New reply</span>}
          {row.shown && <span className="history-badge badge-current">On screen</span>}
        </span>
      </button>
      {row.canEnd && (
        <div className="history-actions">
          <button
            type="button"
            className="small quiet"
            onClick={() => onEndSession(row)}
            aria-label={`End session for “${row.title}”…`}
            title="Opens this conversation and asks before ending its Cursor session"
          >
            End session…
          </button>
        </div>
      )}
    </li>
  );
}
