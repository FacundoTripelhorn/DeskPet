import { useState, type KeyboardEvent, type ReactNode } from "react";
import { canRemove, contextText, historyBadge, historyEmptyText, relativeTime } from "./history.mjs";
import type { HistoryItem, Snapshot } from "./types";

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
}

/** Recent conversations. Opening one never touches the active Cursor session. */
export function History({ snapshot, onOpen, onRename, onRemove, onMarkRead, onNew, onClose, newControl }: HistoryProps) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const items = snapshot.history.items;
  const now = Date.now();

  function startRename(item: HistoryItem) {
    setRemoving(null);
    setRenaming(item.id);
    setDraft(item.title);
  }

  async function saveRename(id: string) {
    if (!draft.trim()) return;
    if (await onRename(id, draft)) setRenaming(null);
  }

  function onRenameKey(event: KeyboardEvent<HTMLInputElement>, id: string) {
    if (event.key === "Enter") {
      event.preventDefault();
      void saveRename(id);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setRenaming(null);
    }
  }

  return (
    <section id="history" className="history" aria-label="Conversation history">
      <div className="history-head">
        <h2>Conversations</h2>
        <button type="button" className="small primary" onClick={onNew}>New chat</button>
        <button type="button" className="small quiet" onClick={onClose}>Back</button>
      </div>
      {newControl}
      {items.length === 0 ? (
        <p className="muted history-empty">{historyEmptyText(snapshot.history)}</p>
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
                      onChange={(event) => setDraft(event.target.value)}
                      onKeyDown={(event) => onRenameKey(event, item.id)}
                    />
                    <button type="button" className="small primary" onClick={() => void saveRename(item.id)} disabled={!draft.trim()}>
                      Save
                    </button>
                    <button type="button" className="small" onClick={() => setRenaming(null)}>Cancel</button>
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
                    <button type="button" className="small quiet" onClick={() => startRename(item)}>Rename</button>
                    <button
                      type="button"
                      className="small quiet"
                      onClick={() => {
                        setRenaming(null);
                        setRemoving(item.id);
                      }}
                      disabled={!canRemove(item)}
                      title={canRemove(item) ? "Remove DeskPet's saved copy" : "Start a new conversation first, then remove this one."}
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
