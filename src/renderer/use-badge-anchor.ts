import { useCallback, useRef } from "react";
import type { BadgeAnchor } from "./Dinosaurio";

/**
 * Approved design E: the unread badge rides the pet's outline. The anchor comes from each drawn
 * frame and is applied to the element directly, so no frame re-renders the page.
 */
export function useBadgeAnchor() {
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
  return { onAnchor, setBadge };
}
