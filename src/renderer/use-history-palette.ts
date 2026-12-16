import { useEffect, useState, type KeyboardEvent } from "react";
import { activeNow, historyRows } from "./active-now.mjs";
import {
  ALL_FILTER,
  NO_MATCHES,
  activeFilter,
  filterChips,
  groupByDay,
  moveHighlight,
  paletteKeyAction,
  rowMatches,
} from "./history-palette.mjs";
import type { LiveConversation, Snapshot } from "./types";

/** The New conversation row's key among the rows the keyboard walks through. */
export const NEW_ROW_KEY = "new";

/** The `aria-activedescendant` target of a row. */
export const optionId = (key: string) => `history-option-${key}`;

interface PaletteInput {
  snapshot: Snapshot;
  onNew(): void;
  onOpen(id: string): void;
  onOpenLive(row: LiveConversation): void;
}

/**
 * History's search, chip and highlight, and the rows they leave, in the order the keyboard walks
 * them: New conversation, Active now, then each day group.
 */
export function usePalette({ snapshot, onNew, onOpen, onOpenLive }: PaletteInput) {
  const [query, setQuery] = useState("");
  const [chosenFilter, setFilter] = useState(ALL_FILTER);
  const [highlight, setHighlight] = useState(0);
  const { items, emptyText } = historyRows(snapshot);
  const chips = filterChips(snapshot.history.items);
  const criteria = { query, filter: activeFilter(chosenFilter, chips) };
  const active = activeNow(snapshot);
  const liveRows = active.visible ? active.rows.filter((row) => rowMatches(row, criteria)) : [];
  const groups = groupByDay(items.filter((item) => rowMatches(item, criteria)));
  const entries = [
    { key: NEW_ROW_KEY, open: onNew },
    ...liveRows.map((row) => ({ key: row.conversationId, open: () => onOpenLive(row) })),
    ...groups.flatMap((group) => group.items.map((item) => ({ key: item.id, open: () => onOpen(item.id) }))),
  ];
  const index = Math.min(highlight, entries.length - 1);
  const current = entries[index]?.key ?? NEW_ROW_KEY;

  useEffect(() => {
    document.getElementById(optionId(current))?.scrollIntoView({ block: "nearest" });
  }, [current]);

  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    const action = paletteKeyAction(event.key);
    if (!action) return;
    event.preventDefault();
    if ("move" in action) setHighlight(moveHighlight(index, action.move, entries.length));
    else entries[index]?.open();
  }

  /** A new search or chip puts the highlight back on the first row. */
  function search(next: { query?: string; filter?: string }) {
    if (next.query !== undefined) setQuery(next.query);
    if (next.filter !== undefined) setFilter(next.filter);
    setHighlight(0);
  }

  const narrowed = query.trim() !== "" || criteria.filter !== ALL_FILTER;
  const empty = groups.length === 0 && liveRows.length === 0 ? (narrowed ? NO_MATCHES : emptyText) : null;
  return { query, chips, criteria, active, liveRows, groups, current, onKey, search, empty };
}

export type Palette = ReturnType<typeof usePalette>;
