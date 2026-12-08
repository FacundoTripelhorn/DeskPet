import { useEffect, useState } from "react";
import type { PetBridge, PetLayout, QuickLayout } from "./types";

/*
 * The pet window's layout, sent by the main process: where the speech bubble and the Quick Bubble
 * go around Dinosaurio. Anything malformed is dropped rather than trusted.
 */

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

export function usePetLayout(bridge: PetBridge | undefined): PetLayout {
  const [layout, setLayout] = useState<PetLayout>({ bubble: null, quick: null });
  useEffect(() => bridge?.onLayout((next) => setLayout(readLayout(next))), [bridge]);
  return layout;
}
