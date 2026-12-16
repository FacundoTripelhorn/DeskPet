// @ts-check
import { ContextKind } from "../app/context-kind.mjs";
import { shortContextLabel } from "./history.mjs";
import { imeComposing } from "./composer.mjs";
import { MenuKey } from "./menu-keys.mjs";

/**
 * The History palette (`docs/interface.md` 6.7): search, filter chips, day groups and the
 * keyboard's highlighted row. Pure and derived only from the snapshot's History index, so the
 * search never opens a transcript: it matches the title and the context's name.
 */

/**
 * @typedef {import("./types").HistoryItem} HistoryItem
 * @typedef {import("./types").ConversationContext} ConversationContext
 * @typedef {{ key: string, label: string }} FilterChip
 * @typedef {{ key: string, title: string, items: HistoryItem[] }} DayGroup
 */

/** The chip that shows every conversation. */
export const ALL_FILTER = "all";
/** A project chip's key is this prefix and the project's folder name. */
const PROJECT_FILTER_PREFIX = "project:";
/** The General chip's key; General has one chip whatever its label. */
export const GENERAL_FILTER = ContextKind.GENERAL;

/** Rows show at most this many characters of a title; the rest is an ellipsis. */
export const TITLE_LIMIT = 44;
const ELLIPSIS = "…";

/** The day groups, newest first. */
export const DayGroupKey = Object.freeze({ TODAY: "today", YESTERDAY: "yesterday", EARLIER: "earlier" });
const DAY_TITLES = Object.freeze({
  [DayGroupKey.TODAY]: "Today",
  [DayGroupKey.YESTERDAY]: "Yesterday",
  [DayGroupKey.EARLIER]: "Earlier",
});

/** What the search field and the chips say when nothing matches. */
export const NO_MATCHES = "No conversations match.";

/**
 * The key of the chip a context belongs to.
 * @param {ConversationContext | null | undefined} context
 */
export function filterKey(context) {
  if (!context) return ALL_FILTER;
  return context.kind === ContextKind.PROJECT ? `${PROJECT_FILTER_PREFIX}${context.label}` : GENERAL_FILTER;
}

/**
 * All, then one chip per project (by name), then General when any General conversation exists.
 * @param {Pick<HistoryItem, "context">[]} items
 * @returns {FilterChip[]}
 */
export function filterChips(items) {
  const projects = new Set();
  let general = false;
  for (const item of items) {
    if (item.context?.kind === ContextKind.PROJECT && item.context.label) projects.add(item.context.label);
    else if (item.context?.kind === ContextKind.GENERAL) general = true;
  }
  const sorted = [...projects].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  return [
    { key: ALL_FILTER, label: "All" },
    ...sorted.map((label) => ({ key: `${PROJECT_FILTER_PREFIX}${label}`, label })),
    ...(general ? [{ key: GENERAL_FILTER, label: "General" }] : []),
  ];
}

/**
 * Lower case without accents, so "cafe" finds "Café".
 * @param {string} text
 */
function fold(text) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
}

/**
 * Whether a row matches the search: every word appears in its title or its context's name.
 * @param {{ title?: string | null, context?: ConversationContext | null }} row
 * @param {string} query
 */
export function matchesQuery(row, query) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = fold(`${row.title ?? ""} ${shortContextLabel(row.context)}`);
  return words.every((word) => haystack.includes(word));
}

/**
 * Whether a row passes the chip and the search.
 * @param {{ title?: string | null, context?: ConversationContext | null }} row
 * @param {{ query: string, filter: string }} criteria
 */
export function rowMatches(row, { query, filter }) {
  if (filter !== ALL_FILTER && filterKey(row.context) !== filter) return false;
  return matchesQuery(row, query);
}

/**
 * The chip still in force: one whose conversations all went away falls back to All.
 * @param {string} filter
 * @param {FilterChip[]} chips
 */
export function activeFilter(filter, chips) {
  return chips.some((chip) => chip.key === filter) ? filter : ALL_FILTER;
}

/**
 * Midnight of the day `ms` falls in, on this computer's clock.
 * @param {number} ms
 */
function startOfDay(ms) {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * Conversations grouped by the calendar day they were last updated, newest first. Empty groups
 * are left out.
 * @param {HistoryItem[]} items
 * @param {number} [now]
 * @returns {DayGroup[]}
 */
export function groupByDay(items, now = Date.now()) {
  const today = startOfDay(now);
  const yesterday = startOfDay(today - 1);
  /** @type {Record<string, HistoryItem[]>} */
  const buckets = { [DayGroupKey.TODAY]: [], [DayGroupKey.YESTERDAY]: [], [DayGroupKey.EARLIER]: [] };
  const sorted = [...items].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  for (const item of sorted) {
    const at = item.updatedAt || 0;
    const key = at >= today ? DayGroupKey.TODAY : at >= yesterday ? DayGroupKey.YESTERDAY : DayGroupKey.EARLIER;
    buckets[key].push(item);
  }
  return Object.values(DayGroupKey)
    .filter((key) => buckets[key].length > 0)
    .map((key) => ({ key, title: DAY_TITLES[key], items: buckets[key] }));
}

/**
 * A row's title, cut to `TITLE_LIMIT` characters with an ellipsis.
 * @param {string} title
 */
export function paletteTitle(title) {
  const chars = [...title.trim()];
  return chars.length <= TITLE_LIMIT ? chars.join("") : `${chars.slice(0, TITLE_LIMIT - 1).join("").trimEnd()}${ELLIPSIS}`;
}

/**
 * "{context} · {n} messages" under a row's title.
 * @param {Pick<HistoryItem, "context" | "messageCount">} item
 */
export function rowMeta(item) {
  const count = Math.max(0, Number(item.messageCount) || 0);
  return `${shortContextLabel(item.context)} · ${count} ${count === 1 ? "message" : "messages"}`;
}

/** The keys the search field handles itself; Escape is the panel's (it closes History). */
export const PaletteKey = Object.freeze({ DOWN: MenuKey.DOWN, UP: MenuKey.UP, ENTER: "Enter" });

/**
 * What a key in the search field does: move the highlight by one row, open it, or nothing. Keys
 * of an IME composition are the IME's: Enter confirms the text, arrows choose a candidate.
 * @param {import("./composer.mjs").ComposerKey} event
 * @returns {{ move: number } | { open: true } | null}
 */
export function paletteKeyAction(event) {
  if (imeComposing(event)) return null;
  const { key } = event;
  if (key === PaletteKey.DOWN) return { move: 1 };
  if (key === PaletteKey.UP) return { move: -1 };
  if (key === PaletteKey.ENTER) return { open: true };
  return null;
}

/**
 * The highlighted row after an arrow key: it stops at both ends rather than wrapping.
 * @param {number} index
 * @param {number} delta
 * @param {number} count
 */
export function moveHighlight(index, delta, count) {
  if (count <= 0) return 0;
  return Math.min(count - 1, Math.max(0, index + delta));
}
