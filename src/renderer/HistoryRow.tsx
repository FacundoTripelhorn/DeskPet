import { useState, type KeyboardEvent } from "react";
import { PortraitUse } from "../pet/portraits.mjs";
import { DinosaurioPortrait } from "./DinosaurioPortrait";
import { canRemove, historyBadge, removeTitle } from "./history.mjs";
import { paletteTitle, rowMeta } from "./history-palette.mjs";
import { MenuKey } from "./menu-keys.mjs";
import type { HistoryItem } from "./types";

export interface RowActions {
  onOpen(id: string): void;
  onRename(id: string, title: string): Promise<boolean>;
  onRemove(id: string): Promise<boolean>;
  /** Explicit "Mark as read" for a conversation with unread replies. */
  onMarkRead(id: string): Promise<boolean>;
}

interface HistoryRowProps extends RowActions {
  item: HistoryItem;
  /** The id the search field's `aria-activedescendant` points at. */
  optionId: string;
  selected: boolean;
  highlighted: boolean;
  /** Only one row edits at a time: rename or remove. */
  editing: RowEdit | null;
  onEdit(edit: RowEdit | null): void;
}

export const RowEditKind = Object.freeze({ RENAME: "rename", REMOVE: "remove" });
export type RowEdit = { id: string; kind: (typeof RowEditKind)[keyof typeof RowEditKind] };

/** One saved conversation: portrait, title, "{context} · {n} messages", its badges and actions. */
export function HistoryRow(props: HistoryRowProps) {
  const { item, optionId, selected, highlighted, editing, onEdit, onOpen } = props;
  const badge = historyBadge(item);
  const unread = (item.unread ?? 0) > 0;
  const renaming = editing?.id === item.id && editing.kind === RowEditKind.RENAME;
  const classes = ["history-item", selected && "history-selected", unread && "history-unread", highlighted && "history-highlight"];
  return (
    <li className={classes.filter(Boolean).join(" ")}>
      {renaming ? (
        <RenameRow item={item} onRename={props.onRename} onDone={() => onEdit(null)} />
      ) : (
        <button id={optionId} type="button" className="history-open" aria-current={selected ? "true" : undefined} onClick={() => onOpen(item.id)}>
          <span className="history-portrait" aria-hidden="true"><DinosaurioPortrait use={PortraitUse.ROW} decorative /></span>
          <span className="history-text">
            <span className="history-title" title={item.title}>
              {unread && <span className="unread-dot" aria-hidden="true" />}
              {paletteTitle(item.title)}
            </span>
            <span className="history-meta">
              <span className="history-summary">{rowMeta(item)}</span>
              {badge && <span className={`history-badge badge-${badge.tone}`}>{badge.text}</span>}
              {/* A word as well as the dot, so it is not colour alone. */}
              {unread && <span className="history-badge badge-unread">New reply</span>}
            </span>
          </span>
        </button>
      )}
      {!renaming && <RowFooter {...props} unread={unread} />}
    </li>
  );
}

/** The row's actions, or the removal confirmation in their place. */
function RowFooter({ item, editing, onEdit, onRemove, onMarkRead, unread }: HistoryRowProps & { unread: boolean }) {
  if (editing?.id === item.id && editing.kind === RowEditKind.REMOVE) {
    return (
      <div className="confirm-row history-confirm" role="group" aria-label="Confirm removal">
        <span>Remove from DeskPet? Only DeskPet's saved copy is deleted. The Cursor session and your files are not touched.</span>
        <button type="button" className="small danger" onClick={() => void onRemove(item.id).then((ok) => ok && onEdit(null))}>
          Remove
        </button>
        <button type="button" className="small" onClick={() => onEdit(null)}>Keep</button>
      </div>
    );
  }
  return (
    <div className="history-actions">
      {unread && (
        <button type="button" className="small quiet" onClick={() => void onMarkRead(item.id)} aria-label={`Mark “${item.title}” as read`}>
          Mark as read
        </button>
      )}
      <button type="button" className="small quiet" onClick={() => onEdit({ id: item.id, kind: RowEditKind.RENAME })}>Rename</button>
      <button
        type="button"
        className="small quiet"
        onClick={() => onEdit({ id: item.id, kind: RowEditKind.REMOVE })}
        disabled={!canRemove(item)}
        title={removeTitle(item)}
      >
        Remove
      </button>
    </div>
  );
}

/** The name field that replaces a row while it is renamed. */
function RenameRow({ item, onRename, onDone }: { item: HistoryItem; onRename: RowActions["onRename"]; onDone(): void }) {
  const [draft, setDraft] = useState(item.title);

  async function save() {
    if (!draft.trim()) return;
    if (await onRename(item.id, draft)) onDone();
  }

  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    // The palette's own keys (arrows, Enter, Escape) stay out of the name field.
    event.stopPropagation();
    if (event.key === MenuKey.ENTER) {
      event.preventDefault();
      void save();
    } else if (event.key === MenuKey.ESCAPE) {
      event.preventDefault();
      onDone();
    }
  }

  return (
    <div className="history-rename">
      <input type="text" value={draft} maxLength={80} aria-label="Conversation name" autoFocus onChange={(event) => setDraft(event.target.value)} onKeyDown={onKey} />
      <button type="button" className="small primary" onClick={() => void save()} disabled={!draft.trim()}>Save</button>
      <button type="button" className="small" onClick={onDone}>Cancel</button>
    </div>
  );
}
