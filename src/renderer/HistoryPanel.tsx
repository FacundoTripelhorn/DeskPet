import { useState, type KeyboardEvent, type ReactNode } from "react";
import { ActiveNowGroup } from "./ActiveNow";
import { historyRows } from "./active-now.mjs";
import { canRemove, contextText, historyBadge, relativeTime, removeTitle } from "./history.mjs";
import type { HistoryItem, LiveConversation, Snapshot } from "./types";

interface HistoryProps {
  snapshot: Snapshot;
  onOpen(id: string): void;
  onRename(id: string, title: string): Promise<boolean>;
  onRemove(id: string): Promise<boolean>;
  /** Explicit "Mark as read" for a conversation with unread replies (Issue #26). */
  onMarkRead(id: string): Promise<boolean>;
  onNew(): void;
  onClose(): void;
  newControl: ReactNode;
  /** Show a live conversation. Presentation only: nothing is cancelled or ended. */
  onOpenLive(row: LiveConversation): void;
  /** Focus-first End session: shows the conversation, then its confirmation (architecture §5.5). */
  onEndSession(row: LiveConversation): void;
}

/** Recent conversations. Opening one never touches the active Cursor session; Active now's rows are not repeated. */
export function History({ snapshot, onOpen, onRename, onRemove, onMarkRead, onNew, onClose, newControl, onOpenLive, onEndSession }: HistoryProps) {
  const rename = useRename(onRename);
  const { renaming, draft } = rename;
  const [removing, setRemoving] = useState<string | null>(null);
  const { items, emptyText } = historyRows(snapshot);
  const now = Date.now();

  return (
    <section id="history" className="history" aria-label="Conversation history">
      <div className="history-head">
        <h2>Conversations</h2>
        <button type="button" className="small primary" onClick={onNew}>New chat</button>
        <button type="button" className="small quiet" onClick={onClose}>Back</button>
      </div>
      {newControl}
      <ActiveNowGroup snapshot={snapshot} onOpenLive={onOpenLive} onEndSession={onEndSession} />
      {items.length === 0 ? (
        <p className="muted history-empty">{emptyText}</p>
      ) : (
        <ul className="history-list">
          {items.map((item) => {
            const badge = historyBadge(item);
            const unread = (item.unread ?? 0) > 0;
            const selected = snapshot.selectedConversationId === item.id || (!snapshot.viewing && item.current);
            return (
              <li key={item.id} className={`history-item${selected ? " history-selected" : ""}${unread ? " history-unread" : ""}`}>
                {renaming === item.id ? (
                  <div className="history-rename">
                    <input
                      type="text"
                      value={draft}
                      maxLength={80}
                      aria-label="Conversation name"
                      autoFocus
                      onChange={(event) => rename.setDraft(event.target.value)}
                      onKeyDown={(event) => rename.onKey(event, item.id)}
                    />
                    <button type="button" className="small primary" onClick={() => void rename.save(item.id)} disabled={!draft.trim()}>
                      Save
                    </button>
                    <button type="button" className="small" onClick={() => rename.setRenaming(null)}>Cancel</button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="history-open"
                    aria-current={selected ? "true" : undefined}
                    onClick={() => onOpen(item.id)}
                  >
                    <span className="history-title">
                      {unread && <span className="unread-dot" aria-hidden="true" />}
                      {item.title}
                    </span>
                    <span className="history-meta">
                      <span className={`context-chip context-${item.context.kind}`}>{contextText(item.context)}</span>
                      <span>{relativeTime(item.updatedAt, now)}</span>
                      {badge && <span className={`history-badge badge-${badge.tone}`}>{badge.text}</span>}
                      {/* A word as well as the dot, so it is not colour alone (Issue #26). */}
                      {unread && <span className="history-badge badge-unread">New reply</span>}
                    </span>
                  </button>
                )}
                {removing === item.id ? (
                  <div className="confirm-row history-confirm" role="group" aria-label="Confirm removal">
                    <span>Remove from DeskPet? Only DeskPet's saved copy is deleted. The Cursor session and your files are not touched.</span>
                    <button
                      type="button"
                      className="small danger"
                      onClick={() => void onRemove(item.id).then((ok) => ok && setRemoving(null))}
                    >
                      Remove
                    </button>
                    <button type="button" className="small" onClick={() => setRemoving(null)}>Keep</button>
                  </div>
                ) : renaming !== item.id && (
                  <div className="history-actions">
                    {unread && (
                      <button
                        type="button"
                        className="small quiet"
                        onClick={() => void onMarkRead(item.id)}
                        aria-label={`Mark “${item.title}” as read`}
                      >
                        Mark as read
                      </button>
                    )}
                    <button type="button" className="small quiet" onClick={() => { setRemoving(null); rename.start(item); }}>Rename</button>
                    <button
                      type="button"
                      className="small quiet"
                      onClick={() => {
                        rename.setRenaming(null);
                        setRemoving(item.id);
                      }}
                      disabled={!canRemove(item)}
                      title={removeTitle(item)}
                    >
                      Remove
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="fine-print">
        Saved only on this computer, in DeskPet's app data. Transcripts can contain sensitive text; DeskPet redacts some
        secret patterns but cannot catch everything.
      </p>
    </section>
  );
}

/** The one row being renamed and its draft title. */
function useRename(onRename: HistoryProps["onRename"]) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  async function save(id: string) {
    if (!draft.trim()) return;
    if (await onRename(id, draft)) setRenaming(null);
  }

  function onKey(event: KeyboardEvent<HTMLInputElement>, id: string) {
    if (event.key === "Enter") {
      event.preventDefault();
      void save(id);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setRenaming(null);
    }
  }

  function start(item: HistoryItem) {
    setRenaming(item.id);
    setDraft(item.title);
  }

  return { renaming, setRenaming, draft, setDraft, save, onKey, start };
}
