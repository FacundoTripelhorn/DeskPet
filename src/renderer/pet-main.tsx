import { StrictMode, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { createRoot } from "react-dom/client";
import { BUBBLE_GAP, BUBBLE_WIDTH } from "../desktop/geometry.mjs";
import { FRAME_HEIGHT, FRAME_WIDTH } from "../pet/catalog.mjs";
import { Dinosaurio } from "./Dinosaurio";
import type { PetBridge, PetLayout } from "./types";
import { useSnapshot } from "./use-snapshot";
import "./styles.css";

const api = window.deskpetPet;

function readLayout(value: unknown): PetLayout {
  const bubble = (value as PetLayout | null)?.bubble;
  if (!bubble || (bubble.placement !== "above" && bubble.placement !== "below") || !Number.isFinite(bubble.offsetX)) {
    return { bubble: null };
  }
  return { bubble: { placement: bubble.placement, offsetX: Math.round(bubble.offsetX) } };
}

function usePetLayout(bridge: PetBridge | undefined): PetLayout {
  const [layout, setLayout] = useState<PetLayout>({ bubble: null });
  useEffect(() => bridge?.onLayout((next) => setLayout(readLayout(next))), [bridge]);
  return layout;
}

function PetWindow() {
  const snapshot = useSnapshot(api);
  const layout = usePetLayout(api);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const passing = useRef(true);
  const drag = useRef<{
    x: number;
    y: number;
    screenX: number;
    screenY: number;
    moved: boolean;
    hasOrigin: boolean;
  } | null>(null);

  if (!api) {
    return <p className="missing-preload">DeskPet preload is missing.</p>;
  }

  const animation = snapshot?.pet ?? "idle";

  function overCat(event: ReactPointerEvent<HTMLElement>): boolean {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(".speech-bubble")) return true;
    const canvas = canvasRef.current;
    if (!canvas) return false;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const x = Math.floor(((event.clientX - rect.left) * canvas.width) / rect.width);
    const y = Math.floor(((event.clientY - rect.top) * canvas.height) / rect.height);
    if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return false;
    const context = canvas.getContext("2d");
    if (!context) return false;
    return context.getImageData(x, y, 1, 1).data[3] > 24;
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
    if (current && !current.moved) void api?.openPanel();
  }

  const preview = snapshot?.speechPreview?.text ?? "";
  // The window is centered on the cat. The cat sits on its bottom edge unless the bubble is below it.
  const below = layout.bubble?.placement === "below";
  const catStyle: CSSProperties = below ? { marginLeft: -FRAME_WIDTH / 2, top: 0 } : { marginLeft: -FRAME_WIDTH / 2, bottom: 0 };
  const bubbleStyle: CSSProperties = {
    marginLeft: (layout.bubble?.offsetX ?? 0) - BUBBLE_WIDTH / 2,
    ...(below ? { top: FRAME_HEIGHT + BUBBLE_GAP } : { bottom: FRAME_HEIGHT + BUBBLE_GAP }),
  };

  return (
    <div
      className="pet-stage"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      {preview && (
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
      <div className="pet-cat" style={catStyle}>
        <Dinosaurio animation={animation} canvasRef={canvasRef} />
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
