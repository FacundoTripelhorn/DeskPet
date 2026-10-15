import { StrictMode, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { createRoot } from "react-dom/client";
import { Dinosaurio } from "./Dinosaurio";
import { useSnapshot } from "./use-snapshot";
import "./styles.css";

const api = window.deskpetPet;

function PetWindow() {
  const snapshot = useSnapshot(api);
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

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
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
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (current && !current.moved) void api?.openPanel();
  }

  const preview = snapshot?.speechPreview?.text ?? "";

  return (
    <div
      className={`pet-stage pet-${animation}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      {preview && (
        <button
          type="button"
          className="speech-bubble"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            void api.openPanel();
          }}
        >
          <span className="speech-bubble-text">{preview}</span>
        </button>
      )}
      <Dinosaurio animation={animation} />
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
