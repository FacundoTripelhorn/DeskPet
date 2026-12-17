import { useRef, useState } from "react";
import { ActiveNowGroup } from "./ActiveNow";
import { HistoryRow, type RowActions, type RowEdit } from "./HistoryRow";
import { shortContextLabel } from "./history.mjs";
import { Icon } from "./icons";
import { NEW_ROW_KEY, optionId, usePalette, type Palette } from "./use-history-palette";
import type { LiveConversation, Snapshot } from "./types";

interface HistoryProps extends RowActions {
  snapshot: Snapshot;
  onNew(): void;
  onClose(): void;
  /** Show a live conversation. Presentation only: nothing is cancelled or ended. */
  onOpenLive(row: LiveConversation): void;
  /** Focus-first End session: shows the conversation, then its confirmation (`docs/design.md`, "Focus and the snapshot"). */
  onEndSession(row: LiveConversation): void;
}

const LIST_ID = "history-results";

/**
 * The History palette (`docs/interface.md` 6.7): search, chips, New conversation, Active now, then
 * saved conversations by day. Opening one never touches the active Cursor session; Active now's
 * rows are not repeated below it. The keyboard stays in the search field: Up and Down move the
 * highlight, Enter opens it, Escape closes History (the panel's own keys).
 */
export function History(props: HistoryProps) {
  const { snapshot, onNew, onOpenLive, onEndSession } = props;
  const palette = usePalette(props);
  const { liveRows, groups, current, active, empty } = palette;
  const [editing, setEditing] = useState<RowEdit | null>(null);

  return (
    <section id="history" className="history" aria-label="Conversation history">
      <HistorySearch palette={palette} onClose={props.onClose} />
      <div id={LIST_ID} className="history-results">
        <h3 className="history-group-title">Start</h3>
        <ul className="history-list">
          <NewConversationRow label={shortContextLabel(snapshot.context)} highlighted={current === NEW_ROW_KEY} onNew={onNew} />
        </ul>
        {liveRows.length > 0 && active.capacity && (
          <ActiveNowGroup rows={liveRows} capacity={active.capacity} optionId={optionId} highlightedId={current} onOpenLive={onOpenLive} onEndSession={onEndSession} />
        )}
        {groups.map((group) => (
          <section key={group.key} className="history-day" aria-label={group.title}>
            <h3 className="history-group-title">{group.title}</h3>
            <ul className="history-list">
              {group.items.map((item) => (
                <HistoryRow
                  key={item.id}
                  {...props}
                  item={item}
                  optionId={optionId(item.id)}
                  selected={snapshot.selectedConversationId === item.id || (!snapshot.viewing && item.current)}
                  highlighted={current === item.id}
                  editing={editing}
                  onEdit={setEditing}
                />
              ))}
            </ul>
          </section>
        ))}
        {empty && <p className="muted history-empty">{empty}</p>}
        <p className="fine-print">
          Saved only on this computer, in DeskPet's app data. Transcripts can contain sensitive text; DeskPet redacts some
          secret patterns but cannot catch everything.
        </p>
      </div>
      <p className="history-keys" aria-hidden="true">↑↓ move · ↵ open · Esc close</p>
    </section>
  );
}

/** The search field, which keeps the keyboard, its Esc key cap, and the filter chips. */
function HistorySearch({ palette, onClose }: { palette: Palette; onClose(): void }) {
  const { query, chips, criteria, current, onKey, search } = palette;
  const field = useRef<HTMLInputElement>(null);
  // A chip hands the keyboard back to the field, where the arrows and Enter work.
  const choose = (filter: string) => {
    search({ filter });
    field.current?.focus();
  };
  return (
    <>
      <div className="history-search">
        <Icon name="search" className="history-search-icon" />
        <input
          ref={field}
          type="search"
          role="combobox"
          aria-expanded="true"
          aria-controls={LIST_ID}
          aria-activedescendant={optionId(current)}
          aria-label="Search conversations"
          placeholder="Search conversations…"
          autoFocus
          value={query}
          onChange={(event) => search({ query: event.target.value })}
          onKeyDown={onKey}
        />
        <button type="button" className="history-esc" aria-label="Back" title="Close History (Esc)" onClick={onClose}>Esc</button>
      </div>
      <div className="history-chips" role="group" aria-label="Show conversations from">
        {chips.map((chip) => (
          <button key={chip.key} type="button" className="filter-chip" title={chip.label} aria-pressed={chip.key === criteria.filter} onClick={() => choose(chip.key)}>
            {chip.label}
          </button>
        ))}
      </div>
    </>
  );
}

/** The first row: a new conversation in the context the composer is set to. */
function NewConversationRow({ label, highlighted, onNew }: { label: string; highlighted: boolean; onNew(): void }) {
  return (
    <li className={`history-item history-new${highlighted ? " history-highlight" : ""}`}>
      <button id={optionId(NEW_ROW_KEY)} type="button" className="history-open" onClick={onNew}>
        <span className="history-portrait history-plus" aria-hidden="true"><Icon name="plus" /></span>
        <span className="history-text">
          <span className="history-title">New conversation</span>
          <span className="history-meta"><span className="history-summary">{label}</span></span>
        </span>
      </button>
    </li>
  );
}
