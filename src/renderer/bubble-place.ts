import type { CSSProperties } from "react";
import { PET_CAT_TOP, QUICK_WIDTH } from "../desktop/geometry.mjs";
import { FRAME_HEIGHT } from "../pet/catalog.mjs";
import type { BubblePlace } from "./types";

/** The CSS variable that puts a bubble's pointer over Dinosaurio's body. */
const POINTER_X = "--qb-pointer-x";

export type BubblePlaceStyle = CSSProperties & Record<typeof POINTER_X, string>;

/**
 * Pins a bubble with a pointer (the Quick Bubble or a desktop bubble) where main placed it.
 * `inset` is measured from the cat's frame, which sits PET_CAT_TOP from the window's top, so the
 * bubble is right whatever order the layout and the snapshot arrive in.
 */
export function bubblePlaceStyle(place: BubblePlace): BubblePlaceStyle {
  return {
    marginLeft: place.offsetX - QUICK_WIDTH / 2,
    ...(place.placement === "above"
      ? { bottom: `calc(100% - ${PET_CAT_TOP + FRAME_HEIGHT - place.inset}px)` }
      : { top: PET_CAT_TOP + place.inset }),
    [POINTER_X]: `${place.pointerX}px`,
  };
}
