import { StrictMode, useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { BUBBLE_GAP, BUBBLE_WIDTH, PET_CAT_TOP } from "../desktop/geometry.mjs";
import { badgeDescription, badgeLabel } from "../pet/badge-anchor.mjs";
import { FRAME_HEIGHT, FRAME_WIDTH } from "../pet/catalog.mjs";
import { needsYouDescription, shortCommand } from "./approval-view.mjs";
import { Dinosaurio, type BadgeAnchor } from "./Dinosaurio";
import { QuickBubble } from "./QuickBubble";
import { catClickAction, createBlurGuard, shouldDismissOnKey, shouldDismissOnPointer, shouldPassThrough } from "./quick-bubble.mjs";
import type { PetBridge, PetLayout, QuickLayout } from "./types";
import { useSnapshot } from "./use-snapshot";
import "./styles.css";

const api = window.deskpetPet;

function readQuick(value: unknown): QuickLayout | null {
  const quick = value as Partial<QuickLayout> | null | undefined;
  if (!quick || (quick.placement !== "above" && quick.placement !== "below")) return null;
  const numbers = [quick.offsetX, quick.pointerX, quick.inset, quick.maxHeight];
  if (!numbers.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  return {
    placement: quick.placement,
    offsetX: Math.round(quick.offsetX!),
    pointerX: Math.round(quick.pointerX!),
    inset: Math.round(quick.inset!),
    maxHeight: Math.round(quick.maxHeight!),
  };
}

function readLayout(value: unknown): PetLayout {
  const layout = value as PetLayout | null;
  const bubble = layout?.bubble;
  const quick = readQuick(layout?.quick);
  if (!bubble || (bubble.placement !== "above" && bubble.placement !== "below") || !Number.isFinite(bubble.offsetX)) {
    return { bubble: null, quick };
  }
  return { bubble: { placement: bubble.placement, offsetX: Math.round(bubble.offsetX) }, quick };
}

function usePetLayout(bridge: PetBridge | undefined): PetLayout {
  const [layout, setLayout] = useState<PetLayout>({ bubble: null, quick: null });
  useEffect(() => bridge?.onLayout((next) => setLayout(readLayout(next))), [bridge]);
  return layout;
}

function PetWindow() {
  const snapshot = useSnapshot(api);
  const layout = usePetLayout(api);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const passing = useRef(true);
  // The unsent text lives here, not in the bubble, so closing and reopening it keeps the draft.
  const [draft, setDraft] = useState("");
  // True only between an explicit gesture (the person's click on Dinosaurio, or main's request after
  // the global Quick Bubble shortcut) and the composer taking focus.
  const [focusRequest, setFocusRequest] = useState(false);
  const openedAt = useRef(0);
  // Whether the bubble was open on the last render, so a pending focus request is dropped only
  // when the bubble really closes, not on the first render before any snapshot has arrived.
  const wasOpen = useRef(false);
  const quickOpen = snapshot?.quickBubbleOpen === true;
  // Issue #26 (approved design E): the unread badge rides the pet's outline. The anchor comes
  // from each drawn frame and is applied to the element directly, so no frame re-renders the page.
  const badgeRef = useRef<HTMLSpanElement | null>(null);
  const anchorRef = useRef<BadgeAnchor | null>(null);
  const placeBadge = useCallback(() => {
    const badge = badgeRef.current;
    const anchor = anchorRef.current;
    if (!badge || !anchor) return;
    badge.style.left = `${anchor.x}px`;
    badge.style.top = `${anchor.y}px`;
  }, []);
  const onAnchor = useCallback((anchor: BadgeAnchor) => {
    anchorRef.current = anchor;
    placeBadge();
  }, [placeBadge]);
  const setBadge = useCallback((node: HTMLSpanElement | null) => {
    badgeRef.current = node;
    placeBadge();
  }, [placeBadge]);
  const onFocusDone = useCallback(() => setFocusRequest(false), []);
  // Main sends this only after the controller confirmed the bubble opened for the shortcut, so
  // focus is never inferred from a snapshot. A bubble closing clears a pending request (the effect
  // below). At startup the request can arrive before the first snapshot says the bubble is open, so
  // the initial closed render keeps it; every open is itself an explicit gesture.
  // flushSync commits the request in this task, so the composer's layout effect focuses it now.
  // A plain state update from an IPC callback is default priority, and right after the bubble's
  // own commit React could leave it waiting for an unrelated later event, so the box stayed
  // unfocused although the request had arrived.
  useEffect(() => api?.onFocusComposer(function requestComposerFocus() {
    flushSync(() => setFocusRequest(true));
  }), []);
  const drag = useRef<{
    x: number;
    y: number;
    screenX: number;
    screenY: number;
    moved: boolean;
    hasOrigin: boolean;
  } | null>(null);


  useEffect(() => {
    if (!quickOpen) {
      if (wasOpen.current) setFocusRequest(false);
      wasOpen.current = false;
      return undefined;
    }
    wasOpen.current = true;
    openedAt.current = Date.now();
    // Dismissal never cancels work: it only hides the bubble. Stop is its own button.
    const dismiss = () => void api?.setQuickBubble(false);
    const onKey = (event: KeyboardEvent) => {
      if (shouldDismissOnKey(event)) dismiss();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const insideBubble = Boolean(target?.closest(".quick-bubble"));
      const overCat = target === canvasRef.current && overCatAt(event.clientX, event.clientY);
      if (shouldDismissOnPointer({ insideBubble, overCat })) dismiss();
    };
    // The window is click-through outside the bubble and cat, so a click on the desktop or another
    // app lands there and takes focus away from this window. A blur right after opening is the focus
    // handoff, so the guard re-checks when the grace ends instead of dropping it.
    const guard = createBlurGuard({
      openedAt: openedAt.current,
      now: () => Date.now(),
      hasFocus: () => document.hasFocus(),
      dismiss,
      setTimer: (callback: () => void, ms: number) => window.setTimeout(callback, ms),
      clearTimer: (id: unknown) => window.clearTimeout(id as number),
    });
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("blur", guard.onBlur);
    window.addEventListener("focus", guard.onFocus);
    return () => {
      guard.dispose();
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("blur", guard.onBlur);
      window.removeEventListener("focus", guard.onFocus);
    };
  }, [quickOpen]);

  // The stage ignores pointer events itself, so a pointer that leaves the bubble or the cat for the
  // transparent margin around them is targeted at the page, not at the stage. Track it on the document
  // so the window turns click-through again, and again when the pointer leaves the window.
  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const insideBubble = Boolean(target?.closest(".speech-bubble, .quick-bubble"));
      const overCat = target === canvasRef.current && overCatAt(event.clientX, event.clientY);
      setPassthrough(shouldPassThrough({ insideBubble, overCat, dragging: drag.current !== null }));
    };
    const onLeave = () => {
      if (!drag.current) setPassthrough(true);
    };
    document.addEventListener("pointermove", onMove, true);
    document.documentElement.addEventListener("pointerleave", onLeave);
    return () => {
      document.removeEventListener("pointermove", onMove, true);
      document.documentElement.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  // When the bubble goes away, its area must not keep catching clicks until the next mouse move.
  useEffect(() => {
    if (quickOpen || drag.current) return;
    if (!passing.current) {
      passing.current = true;
      api?.setPassthrough(true);
    }
  }, [quickOpen]);

  if (!api) {
    return <p className="missing-preload">DeskPet preload is missing.</p>;
  }

  const animation = snapshot?.pet ?? "idle";

  function overCatAt(clientX: number, clientY: number): boolean {
    const canvas = canvasRef.current;
    if (!canvas) return false;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const x = Math.floor(((clientX - rect.left) * canvas.width) / rect.width);
    const y = Math.floor(((clientY - rect.top) * canvas.height) / rect.height);
    if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return false;
    const context = canvas.getContext("2d");
    if (!context) return false;
    return context.getImageData(x, y, 1, 1).data[3] > 24;
  }

  function overCat(event: ReactPointerEvent<HTMLElement>): boolean {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(".speech-bubble, .quick-bubble")) return true;
    return overCatAt(event.clientX, event.clientY);
  }

  function setPassthrough(next: boolean) {
    if (passing.current === next) return;
    passing.current = next;
    api?.setPassthrough(next);
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !overCat(event)) return;
    setPassthrough(false);
    canvasRef.current?.setPointerCapture(event.pointerId);
    const origin = snapshot?.petPosition;
    drag.current = {
      x: origin?.x ?? 0,
      y: origin?.y ?? 0,
      screenX: event.screenX,
      screenY: event.screenY,
      moved: false,
      hasOrigin: origin != null,
    };
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current) setPassthrough(!overCat(event));
    if (!current?.hasOrigin) return;
    const dx = event.screenX - current.screenX;
    const dy = event.screenY - current.screenY;
    if (!current.moved && Math.hypot(dx, dy) < 5) return;
    current.moved = true;
    void api?.movePet({ x: current.x + dx, y: current.y + dy });
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const current = drag.current;
    drag.current = null;
    if (canvasRef.current?.hasPointerCapture(event.pointerId)) {
      canvasRef.current.releasePointerCapture(event.pointerId);
    }
    if (current && !current.moved) onCatClick();
  }

  /** A press on Dinosaurio that did not become a drag. Only this explicit click may open and focus the bubble. */
  function onCatClick() {
    const click = catClickAction(quickOpen, snapshot?.panelOpen === true);
    if (click.action === "close-panel") {
      void api?.closePanel();
      return;
    }
    if (click.action === "panel") {
      void api?.openPanel();
      return;
    }
    setFocusRequest(click.focusComposer);
    void api?.setQuickBubble(true).then((result) => {
      if (!result.ok) setFocusRequest(false);
    }, () => setFocusRequest(false));
  }

  const preview = snapshot?.speechPreview?.text ?? "";
  // Issue #26: finished replies nobody has seen yet, counted across every conversation. The badge
  // stays after the preview expires and whether previews are on or off, until they are read. It
  // steps aside while the Quick Bubble is open: the bubble sits where it would be and already
  // shows the waiting reply.
  const unreadTotal = snapshot?.unread?.total ?? 0;
  // Issue #19 (approved D2): while a command waits, the same badge reads "!" in the state colour.
  const needsCount = snapshot?.needsYou?.count ?? 0;
  const badge = needsCount > 0 ? "!" : badgeLabel(unreadTotal);
  const description = [needsYouDescription(needsCount), badgeDescription(unreadTotal)].filter(Boolean).join(" ") || null;
  // Issue #19 (approved D1): with the panel and the Quick Bubble closed, a "Needs you" bubble.
  // It opens the panel on the request; it cannot answer it.
  const needsBubble = snapshot?.needsYou?.desktop === true && !quickOpen ? (snapshot.approvals[0]?.command ?? "") : null;
  const quick = quickOpen ? layout.quick : null;
  // The window never resizes for a bubble (Issue #42): it is centered on the cat and keeps his
  // frame PET_CAT_TOP from its top. So he is pinned with constants, correct from the first frame
  // and whatever order the layout and snapshot arrive in. Bubbles are placed from his frame.
  const catStyle: CSSProperties = { marginLeft: -FRAME_WIDTH / 2, top: PET_CAT_TOP };
  const bubbleStyle: CSSProperties = {
    marginLeft: (layout.bubble?.offsetX ?? 0) - BUBBLE_WIDTH / 2,
    ...(layout.bubble?.placement === "below"
      ? { top: PET_CAT_TOP + FRAME_HEIGHT + BUBBLE_GAP }
      : { bottom: `calc(100% - ${PET_CAT_TOP - BUBBLE_GAP}px)` }),
  };

  return (
    <div
      className="pet-stage"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      {needsBubble !== null ? (
        <button
          type="button"
          className="speech-bubble speech-needs"
          style={bubbleStyle}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            void api.reviewRequest();
          }}
        >
          <span className="speech-bubble-text">
            <strong>Needs you</strong> · Run <code>{shortCommand(needsBubble, 40)}</code>?
          </span>
          <span className="speech-needs-open">Open to answer ›</span>
        </button>
      ) : preview && (
        <button
          type="button"
          className="speech-bubble"
          style={bubbleStyle}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            void api.openPanel();
          }}
        >
          <span className="speech-bubble-text">{preview}</span>
        </button>
      )}
      {quick && snapshot && (
        <QuickBubble
          snapshot={snapshot}
          layout={quick}
          bridge={api}
          draft={draft}
          setDraft={setDraft}
          focusRequest={focusRequest}
          onFocusDone={onFocusDone}
          onPanel={() => void api.openPanel()}
        />
      )}
      <div className="pet-cat" style={catStyle}>
        <Dinosaurio
          animation={animation}
          canvasRef={canvasRef}
          label={description ? `Dinosaurio, a golden cat. ${description}` : undefined}
          onAnchor={onAnchor}
        />
        {/* Decoration only (the count is in his accessible name): never clickable, so drags and
            click-through work as before. */}
        {badge && !quickOpen && <span ref={setBadge} className={needsCount > 0 ? "pet-badge pet-badge-needs" : "pet-badge"} aria-hidden="true">{badge}</span>}
      </div>
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <PetWindow />
    </StrictMode>,
  );
}
