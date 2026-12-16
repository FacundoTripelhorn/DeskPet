import { useEffect, useRef, type Dispatch, type RefObject } from "react";
import type { PanelBridge } from "./bridge";
import { EscapeStep, OPEN_VIEW_ACTION, PanelAction, escapeStep, type PanelActionName, type PanelViewState } from "./panel-view.mjs";

/** The parts of End session the keyboard needs: an open confirmation takes Escape first. */
interface EndSessionKeys {
  isOpen(): boolean;
  close(): void;
}

interface PanelCommands {
  api: PanelBridge | undefined;
  panelView: PanelViewState;
  dispatchView: Dispatch<PanelActionName>;
  endSession: EndSessionKeys;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  contextTriggerRef: RefObject<HTMLButtonElement | null>;
  /** The Quick Bubble shortcut kept the panel because the composer holds unsent text. */
  onDraftKept: () => void;
}

/**
 * Commands that reach the panel from outside its own buttons: "Review" and "History" from the
 * tray, the Quick Bubble or the desktop, the shortcut that kept the panel for a draft, and the
 * window's keys (Ctrl+K opens History; Escape closes the innermost thing). None of them answers
 * an approval.
 */
export function usePanelCommands(commands: PanelCommands): void {
  const latest = useRef(commands);
  latest.current = commands;
  const { api } = commands;

  // "Review" from the tray, the Quick Bubble or the desktop shows the waiting card,
  // so whatever covers the conversation closes. Nothing is answered.
  useEffect(() => {
    if (!api) return undefined;
    return api.onShowRequest(() => latest.current.dispatchView(PanelAction.REVEAL_CONVERSATION));
  }, [api]);

  useEffect(() => {
    if (!api) return undefined;
    return api.onOpenView((view) => latest.current.dispatchView(OPEN_VIEW_ACTION[view]));
  }, [api]);

  useEffect(() => {
    if (!api) return undefined;
    // The shortcut wanted the Quick Bubble but this composer holds unsent text: show the text,
    // put the caret at its end, and say why the panel stayed.
    return api.onKeepDraft(() => {
      latest.current.dispatchView(PanelAction.REVEAL_CONVERSATION);
      latest.current.onDraftKept();
      requestAnimationFrame(() => {
        const box = latest.current.composerRef.current;
        if (!box) return;
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
      });
    });
  }, [api]);

  useEffect(() => {
    if (!api) return undefined;
    const onKey = (event: KeyboardEvent) => handlePanelKey(event, latest.current, api);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [api]);
}

/** Ctrl+K opens History; Escape closes the innermost thing, and on the bare chat, the panel. */
function handlePanelKey(event: KeyboardEvent, commands: PanelCommands, api: PanelBridge): void {
  const { dispatchView, endSession, composerRef, contextTriggerRef, panelView } = commands;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    dispatchView(PanelAction.OPEN_HISTORY);
    return;
  }
  if (event.key !== "Escape") return;
  if (endSession.isOpen()) {
    event.preventDefault();
    endSession.close();
    composerRef.current?.focus();
    return;
  }
  const step = escapeStep(panelView);
  if (step === EscapeStep.CONTEXT_MENU) {
    event.preventDefault();
    dispatchView(PanelAction.CLOSE_CONTEXT_MENU);
    contextTriggerRef.current?.focus();
  } else if (step === EscapeStep.VIEW) dispatchView(PanelAction.CLOSE_VIEW);
  else void api.closePanel();
}
