import assert from "node:assert/strict";
import test from "node:test";
import { ContextKind } from "../app/context-kind.mjs";
import {
  ALL_FILTER,
  DayGroupKey,
  GENERAL_FILTER,
  TITLE_LIMIT,
  activeFilter,
  filterChips,
  filterKey,
  groupByDay,
  matchesQuery,
  moveHighlight,
  paletteKeyAction,
  paletteTitle,
  rowMatches,
  rowMeta,
} from "./history-palette.mjs";
import { MenuKey } from "./menu-keys.mjs";

const DESKPET = "deskpet";
const DOTFILES = "dotfiles";
const GENERAL_LABEL = "General chat";
/** Noon, local time, so "yesterday" and "earlier" never straddle a daylight-saving change. */
const NOW = new Date(2026, 11, 16, 12, 0, 0).getTime();
const HOUR = 3_600_000;

const project = (label) => ({ kind: ContextKind.PROJECT, label });
const general = { kind: ContextKind.GENERAL, label: GENERAL_LABEL };

function item(id, overrides = {}) {
  return {
    id,
    title: `Conversation ${id}`,
    context: general,
    createdAt: NOW - HOUR,
    updatedAt: NOW - HOUR,
    status: "idle",
    messageCount: 2,
    current: false,
    live: false,
    unread: 0,
    ...overrides,
  };
}

test("chips: All, then each project once by name, then General", () => {
  const items = [item("a", { context: project(DOTFILES) }), item("b"), item("c", { context: project(DESKPET) }), item("d", { context: project(DOTFILES) })];
  assert.deepEqual(filterChips(items).map((chip) => chip.label), ["All", DESKPET, DOTFILES, "General"]);
  assert.deepEqual(filterChips([]).map((chip) => chip.key), [ALL_FILTER]);
  assert.deepEqual(filterChips([item("a", { context: project(DESKPET) })]).map((chip) => chip.label), ["All", DESKPET]);
});

test("a chip keeps project and General conversations apart, whatever General's label", () => {
  const chips = filterChips([item("a", { context: project(DESKPET) }), item("b")]);
  const deskpetChip = chips.find((chip) => chip.label === DESKPET);
  assert.equal(deskpetChip.key, filterKey(project(DESKPET)));
  assert.equal(filterKey(general), GENERAL_FILTER);
  assert.equal(rowMatches(item("a", { context: project(DESKPET) }), { query: "", filter: deskpetChip.key }), true);
  assert.equal(rowMatches(item("b"), { query: "", filter: deskpetChip.key }), false);
  assert.equal(rowMatches(item("b"), { query: "", filter: GENERAL_FILTER }), true);
  assert.equal(rowMatches(item("b"), { query: "", filter: ALL_FILTER }), true);
});

test("a chip whose conversations are gone falls back to All", () => {
  const chips = filterChips([item("b")]);
  assert.equal(activeFilter(filterKey(project(DESKPET)), chips), ALL_FILTER);
  assert.equal(activeFilter(GENERAL_FILTER, chips), GENERAL_FILTER);
});

test("search matches every word in the title or the context's name, ignoring case and accents", () => {
  const row = item("a", { title: "Tray icon looks blurry at 150%", context: project(DESKPET) });
  assert.equal(matchesQuery(row, ""), true);
  assert.equal(matchesQuery(row, "   "), true);
  assert.equal(matchesQuery(row, "TRAY blurry"), true);
  assert.equal(matchesQuery(row, "deskpet tray"), true);
  assert.equal(matchesQuery(row, "tray scroll"), false);
  assert.equal(matchesQuery(item("b", { title: "Café notes" }), "cafe"), true);
  assert.equal(matchesQuery(item("c"), "general"), true, "General conversations are found by the word General");
});

test("day groups: Today, Yesterday, Earlier, newest first, empty groups left out", () => {
  const items = [
    item("old", { updatedAt: NOW - 5 * 24 * HOUR }),
    item("today-early", { updatedAt: NOW - 11 * HOUR }),
    item("yesterday", { updatedAt: NOW - 24 * HOUR }),
    item("today-late", { updatedAt: NOW - HOUR }),
  ];
  const groups = groupByDay(items, NOW);
  assert.deepEqual(groups.map((group) => group.key), [DayGroupKey.TODAY, DayGroupKey.YESTERDAY, DayGroupKey.EARLIER]);
  assert.deepEqual(groups.map((group) => group.title), ["Today", "Yesterday", "Earlier"]);
  assert.deepEqual(groups[0].items.map((row) => row.id), ["today-late", "today-early"]);
  assert.deepEqual(groupByDay([item("x", { updatedAt: NOW - 3 * 24 * HOUR })], NOW).map((group) => group.key), [DayGroupKey.EARLIER]);
  assert.deepEqual(groupByDay([], NOW), []);
});

test("titles are cut to the limit with an ellipsis; short titles stay whole", () => {
  assert.equal(paletteTitle("How do tray icons work?"), "How do tray icons work?");
  const long = "A very long conversation title that keeps going well past the limit";
  const cut = paletteTitle(long);
  assert.equal([...cut].length <= TITLE_LIMIT, true);
  assert.equal(cut.endsWith("…"), true);
  assert.equal(paletteTitle("x".repeat(TITLE_LIMIT)), "x".repeat(TITLE_LIMIT));
});

test("the row's line reads context · message count", () => {
  assert.equal(rowMeta(item("a", { context: project(DESKPET), messageCount: 2 })), `${DESKPET} · 2 messages`);
  assert.equal(rowMeta(item("b", { messageCount: 1 })), "General · 1 message");
  assert.equal(rowMeta(item("c", { messageCount: Number.NaN })), "General · 0 messages");
});

test("the highlight stops at both ends", () => {
  assert.equal(moveHighlight(0, -1, 3), 0);
  assert.equal(moveHighlight(0, 1, 3), 1);
  assert.equal(moveHighlight(2, 1, 3), 2);
  assert.equal(moveHighlight(5, -1, 3), 2);
  assert.equal(moveHighlight(0, 1, 0), 0);
});

test("the search field moves with Up and Down, opens with Enter, and leaves other keys alone", () => {
  assert.deepEqual(paletteKeyAction({ key: MenuKey.DOWN }), { move: 1 });
  assert.deepEqual(paletteKeyAction({ key: MenuKey.UP }), { move: -1 });
  assert.deepEqual(paletteKeyAction({ key: MenuKey.ENTER }), { open: true });
  assert.equal(paletteKeyAction({ key: "Escape" }), null, "Escape is the panel's: it closes History");
  assert.equal(paletteKeyAction({ key: "a" }), null);
});

test("keys of an IME composition stay with the IME: Enter confirms text, arrows choose a candidate", () => {
  for (const key of [MenuKey.ENTER, MenuKey.DOWN, MenuKey.UP]) {
    assert.equal(paletteKeyAction({ key, isComposing: true }), null, key);
    assert.equal(paletteKeyAction({ key, nativeEvent: { isComposing: true } }), null, key);
    assert.equal(paletteKeyAction({ key, keyCode: 229 }), null, key);
    assert.equal(paletteKeyAction({ key, nativeEvent: { keyCode: 229 } }), null, key);
  }
});
