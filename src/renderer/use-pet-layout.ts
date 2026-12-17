import { useEffect, useState } from "react";
import type { BubblePlace, PetBridge, PetLayout, QuickLayout } from "./types";

/*
 * The pet window's layout, sent by the main process: where the desktop bubbles and the Quick Bubble
 * go around Dinosaurio. Anything malformed is dropped rather than trusted.
 */

const finite = (values: unknown[]) => values.every((n) => typeof n === "number" && Number.isFinite(n));

function readPlace(value: unknown): BubblePlace | null {
  const place = value as Partial<BubblePlace> | null | undefined;
  if (!place || (place.placement !== "above" && place.placement !== "below")) return null;
  if (!finite([place.offsetX, place.pointerX, place.inset])) return null;
  return {
    placement: place.placement,
    offsetX: Math.round(place.offsetX!),
    pointerX: Math.round(place.pointerX!),
    inset: Math.round(place.inset!),
  };
}

function readQuick(value: unknown): QuickLayout | null {
  const place = readPlace(value);
  const maxHeight = (value as Partial<QuickLayout> | null | undefined)?.maxHeight;
  if (!place || !finite([maxHeight])) return null;
  return { ...place, maxHeight: Math.round(maxHeight!) };
}

function readLayout(value: unknown): PetLayout {
  const layout = value as PetLayout | null;
  return { bubble: readPlace(layout?.bubble), quick: readQuick(layout?.quick) };
}

export function usePetLayout(bridge: PetBridge | undefined): PetLayout {
  const [layout, setLayout] = useState<PetLayout>({ bubble: null, quick: null });
  useEffect(() => bridge?.onLayout((next) => setLayout(readLayout(next))), [bridge]);
  return layout;
}
