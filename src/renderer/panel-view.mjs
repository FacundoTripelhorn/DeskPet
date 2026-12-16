/**
 * What the panel shows, as one value instead of overlapping booleans.
 *
 * The panel shows exactly one view: the chat, History or Settings. History and Settings cover
 * the chat; opening one closes the other. The context menu belongs to the chat's composer and is
 * independent of the view, but opening History or Settings, or a request to reveal the
 * conversation, closes it.
 *
 * Escape closes the innermost thing first: the context menu, then History or Settings, then the
 * panel itself. An open End session confirmation comes before all of them; the panel checks it
 * before asking `escapeStep`.
 */

/** The view the panel shows. */
export const PanelView = Object.freeze({
  CHAT: "chat",
  HISTORY: "history",
  SETTINGS: "settings",
});

/** Everything that changes the view or the context menu. */
export const PanelAction = Object.freeze({
  /** Back to the chat after a navigation succeeded; the context menu is left as it is. */
  SHOW_CHAT: "show-chat",
  /** Something outside the panel asks to see the conversation: everything covering it closes. */
  REVEAL_CONVERSATION: "reveal-conversation",
  /** Ctrl+K, the tray or the pet's menu: show History. */
  OPEN_HISTORY: "open-history",
  /** The tray's Settings item: show Settings. */
  OPEN_SETTINGS: "open-settings",
  /** The header's History button. */
  TOGGLE_HISTORY: "toggle-history",
  /** The header's Settings button. */
  TOGGLE_SETTINGS: "toggle-settings",
  /** History's or Settings' own close button. */
  CLOSE_VIEW: "close-view",
  /** The composer's context chip. */
  TOGGLE_CONTEXT_MENU: "toggle-context-menu",
  /** A pick in the context menu, a click outside it, or Escape. */
  CLOSE_CONTEXT_MENU: "close-context-menu",
});

/** The views main may ask the panel to open, and the action that opens each. */
export const OPEN_VIEW_ACTION = Object.freeze({
  [PanelView.HISTORY]: PanelAction.OPEN_HISTORY,
  [PanelView.SETTINGS]: PanelAction.OPEN_SETTINGS,
});

/**
 * Whether main's open-view intent names a view it may open. Anything else is ignored.
 * @param {unknown} view
 * @returns {view is keyof typeof OPEN_VIEW_ACTION}
 */
export function isOpenableView(view) {
  return view === PanelView.HISTORY || view === PanelView.SETTINGS;
}

/** What one press of Escape closes, innermost first. */
export const EscapeStep = Object.freeze({
  CONTEXT_MENU: "context-menu",
  VIEW: "view",
  PANEL: "panel",
});

/** @typedef {typeof PanelView[keyof typeof PanelView]} PanelViewName */
/** @typedef {typeof PanelAction[keyof typeof PanelAction]} PanelActionName */
/** @typedef {typeof EscapeStep[keyof typeof EscapeStep]} EscapeStepName */
/** @typedef {keyof typeof OPEN_VIEW_ACTION} OpenableView */
/** @typedef {{ view: PanelViewName, contextMenuOpen: boolean }} PanelViewState */

/** @type {PanelViewState} */
export const INITIAL_PANEL_VIEW = Object.freeze({ view: PanelView.CHAT, contextMenuOpen: false });

/**
 * The state after one action. Returns the same object when nothing changes, so React skips
 * the render.
 * @param {PanelViewState} state
 * @param {PanelActionName} action
 * @returns {PanelViewState}
 */
export function panelViewReducer(state, action) {
  switch (action) {
    case PanelAction.SHOW_CHAT:
    case PanelAction.CLOSE_VIEW:
      return next(state, PanelView.CHAT, state.contextMenuOpen);
    case PanelAction.REVEAL_CONVERSATION:
      return next(state, PanelView.CHAT, false);
    case PanelAction.OPEN_HISTORY:
      return next(state, PanelView.HISTORY, false);
    case PanelAction.OPEN_SETTINGS:
      return next(state, PanelView.SETTINGS, false);
    case PanelAction.TOGGLE_HISTORY:
      return next(state, state.view === PanelView.HISTORY ? PanelView.CHAT : PanelView.HISTORY, false);
    case PanelAction.TOGGLE_SETTINGS:
      return next(state, state.view === PanelView.SETTINGS ? PanelView.CHAT : PanelView.SETTINGS, false);
    case PanelAction.TOGGLE_CONTEXT_MENU:
      return next(state, state.view, !state.contextMenuOpen);
    case PanelAction.CLOSE_CONTEXT_MENU:
      return next(state, state.view, false);
    default:
      throw new Error(`Unknown panel action: ${String(action)}`);
  }
}

/**
 * @param {PanelViewState} state
 * @param {PanelViewName} view
 * @param {boolean} contextMenuOpen
 * @returns {PanelViewState}
 */
function next(state, view, contextMenuOpen) {
  if (state.view === view && state.contextMenuOpen === contextMenuOpen) return state;
  return { view, contextMenuOpen };
}

/**
 * Whether History or Settings covers the chat, so nothing in it is being read or presented.
 * @param {PanelViewName} view
 * @returns {boolean}
 */
export function coversChat(view) {
  return view !== PanelView.CHAT;
}

/**
 * What Escape closes now, once no End session confirmation is open.
 * @param {PanelViewState} state
 * @returns {EscapeStepName}
 */
export function escapeStep(state) {
  if (state.contextMenuOpen) return EscapeStep.CONTEXT_MENU;
  if (coversChat(state.view)) return EscapeStep.VIEW;
  return EscapeStep.PANEL;
}
