import { useEffect, useState } from "react";
import { DockEdge } from "../desktop/dock-layout.mjs";
import type { PanelBridge } from "./bridge";
import type { PanelShellLayout, PanelTailLayout } from "./types";

/*
 * How the panel draws its shell, from the main process: floating beside Dinosaurio with its tail
 * on him, or docked to a screen edge (docs/interface.md 6.12) with no tail and no radius on the
 * screen side. Only main knows where the windows are; anything malformed is dropped.
 */

const EDGES: ReadonlySet<unknown> = new Set(Object.values(DockEdge));

function readTail(value: unknown): PanelTailLayout | null {
  const tail = value as Partial<PanelTailLayout> | null | undefined;
  if (!tail || !EDGES.has(tail.edge) || !Number.isFinite(tail.top)) return null;
  return { edge: tail.edge!, top: tail.top! };
}

function readShell(value: unknown): PanelShellLayout {
  const shell = value as Partial<PanelShellLayout> | null | undefined;
  const docked = EDGES.has(shell?.docked) ? shell!.docked! : null;
  return { tail: docked ? null : readTail(shell?.tail), docked };
}

export function usePanelShell(api: PanelBridge | undefined): PanelShellLayout {
  const [shell, setShell] = useState<PanelShellLayout>({ tail: null, docked: null });
  useEffect(() => api?.onLayout((next) => setShell(readShell(next))), [api]);
  return shell;
}

/** The 14x24 decorative tail that points at Dinosaurio while the panel floats. */
export function PanelTail({ tail }: { tail: PanelTailLayout }) {
  return (
    <span className={`panel-tail panel-tail-${tail.edge}`} style={{ top: tail.top }} aria-hidden="true">
      <svg width="14" height="24" viewBox="0 0 14 24" aria-hidden="true">
        <path d="M14 0C10 7 5 10 0 12c5 2 10 5 14 12Z" />
      </svg>
    </span>
  );
}
