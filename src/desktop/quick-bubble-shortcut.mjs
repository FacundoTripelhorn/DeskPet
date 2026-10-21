/**
 * The global Quick Bubble shortcut (Issue #33): shortcut, type, Enter, Esc, back to work.
 *
 * This file only decides and sequences. Every effect is injected by the main process, so
 * the rules that matter are testable without Electron:
 *
 * - It never toggles Dinosaurio's visibility. Opening summons him (hidden, minimized,
 *   covered or off screen all come back) and a visible cat is never put away.
 * - Opening and closing are presentation only. Nothing here can cancel a turn, touch the
 *   queue, start Cursor, or create a session.
 * - The shortcut is an explicit user gesture, so it is the one non-click path allowed to
 *   ask for the composer's focus. It asks only after the bubble is really open.
 * - With the full panel open it switches to the bubble on the same conversation, unless
 *   the panel holds unsent text: then it keeps the panel and points at that text instead
 *   of hiding it (see `quickShortcutAction`).
 * - Presses are handled one at a time, in order. A press that arrives while another runs
 *   waits for it; extra presses beyond one waiting are dropped, and a held key (presses
 *   closer together than `HELD_PRESS_MS`) counts once.
 */

/** Presses closer together than this are one held chord (key auto-repeat), not new presses. */
export const HELD_PRESS_MS = 200;

/**
 * What one press does, from plain state.
 *
 * - Panel open, unsent panel text: `keep-panel-draft`. The panel stays, comes forward and
 *   focuses its composer. Hiding it would not delete the text (the panel window keeps its
 *   state while hidden), but the person would lose sight of it, so the switch waits until
 *   the draft is sent or cleared.
 * - Panel open, no unsent text: `panel-to-bubble` on the same conversation.
 * - Bubble open and Dinosaurio shown: `close`.
 * - Otherwise: `open` (this also covers a bubble left open on a minimized or off-screen
 *   pet: he is brought back and the composer focused, rather than closed unseen).
 *
 * @param {{ quickOpen: boolean, panelOpen: boolean, panelDraft: boolean, petShown: boolean }} state
 * @returns {"keep-panel-draft" | "panel-to-bubble" | "close" | "open"}
 */
export function quickShortcutAction({ quickOpen, panelOpen, panelDraft, petShown }) {
  if (panelOpen) return panelDraft ? "keep-panel-draft" : "panel-to-bubble";
  if (quickOpen && petShown) return "close";
  return "open";
}

/**
 * @param {{
 *   state(): { quickOpen: boolean, panelOpen: boolean, panelDraft: boolean, petShown: boolean },
 *   summon(): Promise<{ ok: boolean }>,
 *   setPanelOpen(open: boolean): void,
 *   hidePanelWindow(): void,
 *   setQuickOpen(open: boolean): boolean,
 *   focusComposer(): void,
 *   releaseFocus(): void,
 *   keepPanelDraft(): void,
 *   isQuitting?: () => boolean,
 *   now?: () => number,
 *   heldMs?: number,
 *   log?: (message: string) => void,
 * }} deps
 */
export function createQuickBubbleShortcut(deps) {
  const {
    isQuitting = () => false,
    now = () => Date.now(),
    heldMs = HELD_PRESS_MS,
    log = () => {},
  } = deps;
  let running = null;
  let waiting = false;
  let lastPress = -Infinity;
  let disposed = false;

  async function open() {
    // Never the summon toggle: a shown cat stays shown, a hidden one comes back.
    // `summon` raises him without activating; focus is requested below, once the bubble is open.
    const summoned = await deps.summon();
    if (!summoned?.ok || isQuitting() || disposed) return "unavailable";
    if (!deps.setQuickOpen(true)) return "refused";
    deps.focusComposer();
    return "opened";
  }

  async function runOnce(mode) {
    if (isQuitting() || disposed) return "ignored";
    let action = quickShortcutAction(deps.state());
    // The tray's Quick Chat only opens: on an open bubble it brings him forward and refocuses.
    if (mode === "open" && action === "close") action = "open";
    switch (action) {
      case "close":
        deps.setQuickOpen(false);
        deps.releaseFocus();
        return "closed";
      case "keep-panel-draft":
        deps.keepPanelDraft();
        return "kept-panel-draft";
      case "panel-to-bubble": {
        const summoned = await deps.summon();
        if (!summoned?.ok || isQuitting() || disposed) return "unavailable";
        // Bubble first, then hide the panel: the pet window takes focus before the focused
        // panel disappears, so Windows does not hand the foreground to some other app.
        deps.setPanelOpen(false);
        if (!deps.setQuickOpen(true)) {
          deps.setPanelOpen(true);
          return "refused";
        }
        deps.focusComposer();
        deps.hidePanelWindow();
        return "switched";
      }
      default:
        return open();
    }
  }

  function run(mode) {
    running = (async () => {
      try {
        return await runOnce(mode);
      } catch (error) {
        log(`Quick Bubble shortcut failed: ${error?.message ?? error}`);
        return "failed";
      }
    })().finally(() => {
      running = null;
    });
    return running;
  }

  return {
    /**
     * One press of the shortcut (`toggle`), or the tray's Quick Chat item (`open`).
     * Resolves with what it did, for logs and tests.
     */
    press({ mode = "toggle" } = {}) {
      if (disposed) return Promise.resolve("ignored");
      if (mode === "toggle") {
        const at = now();
        const held = at - lastPress < heldMs;
        lastPress = at;
        if (held) return Promise.resolve("held");
      }
      if (!running) return run(mode);
      // One press may wait behind the one in flight; any more are the same intent repeated.
      if (waiting) return Promise.resolve("dropped");
      waiting = true;
      return running.then(() => {
        waiting = false;
        return run(mode);
      });
    },
    dispose() {
      disposed = true;
    },
  };
}
