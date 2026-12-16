import assert from "node:assert/strict";
import test from "node:test";
import {
  EscapeStep,
  INITIAL_PANEL_VIEW,
  OPEN_VIEW_ACTION,
  PanelAction,
  PanelView,
  coversChat,
  escapeStep,
  isOpenableView,
  panelViewReducer,
} from "./panel-view.mjs";

/** @typedef {import("./panel-view.mjs").PanelViewState} PanelViewState */
/** @typedef {import("./panel-view.mjs").PanelActionName} PanelActionName */

/**
 * @param {PanelViewState} state
 * @param {...PanelActionName} actions
 * @returns {PanelViewState}
 */
function run(state, ...actions) {
  return actions.reduce(panelViewReducer, state);
}

/** Every state the panel can be in. */
const ALL_STATES = Object.values(PanelView).flatMap((view) => [false, true].map((contextMenuOpen) => ({ view, contextMenuOpen })));

test("the panel starts on the chat with the context menu closed", () => {
  assert.deepEqual(INITIAL_PANEL_VIEW, { view: PanelView.CHAT, contextMenuOpen: false });
  assert.equal(escapeStep(INITIAL_PANEL_VIEW), EscapeStep.PANEL);
});

test("History and Settings never show together: opening one replaces the other", () => {
  const settings = run(INITIAL_PANEL_VIEW, PanelAction.TOGGLE_SETTINGS);
  assert.equal(settings.view, PanelView.SETTINGS);
  assert.equal(run(settings, PanelAction.TOGGLE_HISTORY).view, PanelView.HISTORY);
  assert.equal(run(settings, PanelAction.OPEN_HISTORY).view, PanelView.HISTORY);
  assert.equal(run(settings, PanelAction.TOGGLE_HISTORY, PanelAction.TOGGLE_SETTINGS).view, PanelView.SETTINGS);
});

test("a header button toggles its own view back to the chat", () => {
  assert.equal(run(INITIAL_PANEL_VIEW, PanelAction.TOGGLE_HISTORY, PanelAction.TOGGLE_HISTORY).view, PanelView.CHAT);
  assert.equal(run(INITIAL_PANEL_VIEW, PanelAction.TOGGLE_SETTINGS, PanelAction.TOGGLE_SETTINGS).view, PanelView.CHAT);
});

test("Ctrl+K opens History and keeps it open when pressed again", () => {
  const once = run(INITIAL_PANEL_VIEW, PanelAction.OPEN_HISTORY);
  assert.equal(once.view, PanelView.HISTORY);
  assert.equal(run(once, PanelAction.OPEN_HISTORY), once);
});

test("rapid switching always ends in the last view asked for", () => {
  const presses = [
    PanelAction.TOGGLE_HISTORY, PanelAction.TOGGLE_SETTINGS, PanelAction.OPEN_HISTORY, PanelAction.TOGGLE_SETTINGS,
    PanelAction.TOGGLE_HISTORY, PanelAction.CLOSE_VIEW, PanelAction.OPEN_HISTORY, PanelAction.TOGGLE_SETTINGS,
  ];
  const end = run(INITIAL_PANEL_VIEW, ...presses);
  assert.equal(end.view, PanelView.SETTINGS);
  assert.equal(end.contextMenuOpen, false);
  for (let count = 1; count <= presses.length; count += 1) {
    assert.ok(Object.values(PanelView).includes(run(INITIAL_PANEL_VIEW, ...presses.slice(0, count)).view));
  }
});

test("opening History or Settings closes the context menu; returning to the chat does not reopen it", () => {
  const menu = run(INITIAL_PANEL_VIEW, PanelAction.TOGGLE_CONTEXT_MENU);
  assert.equal(menu.contextMenuOpen, true);
  for (const action of [PanelAction.TOGGLE_HISTORY, PanelAction.TOGGLE_SETTINGS, PanelAction.OPEN_HISTORY]) {
    const covered = run(menu, action);
    assert.equal(covered.contextMenuOpen, false, action);
    assert.equal(run(covered, PanelAction.CLOSE_VIEW).contextMenuOpen, false, action);
  }
});

test("a navigation back to the chat leaves the context menu as it is", () => {
  const menu = run(INITIAL_PANEL_VIEW, PanelAction.TOGGLE_CONTEXT_MENU);
  assert.equal(run(menu, PanelAction.SHOW_CHAT), menu);
  assert.deepEqual(run(INITIAL_PANEL_VIEW, PanelAction.TOGGLE_HISTORY, PanelAction.SHOW_CHAT), INITIAL_PANEL_VIEW);
});

test("a request to reveal the conversation closes everything that covers it", () => {
  for (const state of ALL_STATES) {
    assert.deepEqual(panelViewReducer(state, PanelAction.REVEAL_CONVERSATION), INITIAL_PANEL_VIEW);
  }
});

test("the context menu toggles and closes without changing the view", () => {
  for (const state of ALL_STATES) {
    const toggled = panelViewReducer(state, PanelAction.TOGGLE_CONTEXT_MENU);
    assert.equal(toggled.view, state.view);
    assert.equal(toggled.contextMenuOpen, !state.contextMenuOpen);
    const closed = panelViewReducer(state, PanelAction.CLOSE_CONTEXT_MENU);
    assert.equal(closed.view, state.view);
    assert.equal(closed.contextMenuOpen, false);
  }
});

test("an action that changes nothing returns the same state, so React skips the render", () => {
  assert.equal(panelViewReducer(INITIAL_PANEL_VIEW, PanelAction.SHOW_CHAT), INITIAL_PANEL_VIEW);
  assert.equal(panelViewReducer(INITIAL_PANEL_VIEW, PanelAction.CLOSE_VIEW), INITIAL_PANEL_VIEW);
  assert.equal(panelViewReducer(INITIAL_PANEL_VIEW, PanelAction.CLOSE_CONTEXT_MENU), INITIAL_PANEL_VIEW);
  assert.equal(panelViewReducer(INITIAL_PANEL_VIEW, PanelAction.REVEAL_CONVERSATION), INITIAL_PANEL_VIEW);
});

test("an unknown action fails loudly", () => {
  const unknown = /** @type {PanelActionName} */ (/** @type {unknown} */ ("open-everything"));
  assert.throws(() => panelViewReducer(INITIAL_PANEL_VIEW, unknown), /Unknown panel action/);
});

test("Escape closes the innermost thing first: menu, then History or Settings, then the panel", () => {
  let state = run(INITIAL_PANEL_VIEW, PanelAction.TOGGLE_HISTORY, PanelAction.TOGGLE_CONTEXT_MENU);
  assert.equal(escapeStep(state), EscapeStep.CONTEXT_MENU);
  state = run(state, PanelAction.CLOSE_CONTEXT_MENU);
  assert.equal(escapeStep(state), EscapeStep.VIEW);
  state = run(state, PanelAction.CLOSE_VIEW);
  assert.equal(escapeStep(state), EscapeStep.PANEL);
  assert.equal(escapeStep(run(INITIAL_PANEL_VIEW, PanelAction.TOGGLE_SETTINGS)), EscapeStep.VIEW);
});

test("only History and Settings cover the chat", () => {
  assert.equal(coversChat(PanelView.CHAT), false);
  assert.equal(coversChat(PanelView.HISTORY), true);
  assert.equal(coversChat(PanelView.SETTINGS), true);
});

test("main can open History or Settings by name, and nothing else", () => {
  assert.equal(run(INITIAL_PANEL_VIEW, OPEN_VIEW_ACTION[PanelView.SETTINGS]).view, PanelView.SETTINGS);
  assert.equal(run(INITIAL_PANEL_VIEW, OPEN_VIEW_ACTION[PanelView.HISTORY]).view, PanelView.HISTORY);
  const settings = run(INITIAL_PANEL_VIEW, PanelAction.OPEN_SETTINGS);
  assert.equal(run(settings, PanelAction.OPEN_SETTINGS), settings, "opening Settings twice keeps it open");
  assert.equal(isOpenableView(PanelView.SETTINGS), true);
  assert.equal(isOpenableView(PanelView.HISTORY), true);
  for (const other of [PanelView.CHAT, "panel", null, undefined, 1, {}]) assert.equal(isOpenableView(other), false);
});
