import { useEffect, useState } from "react";

const SCALE_CHECK_MS = 1_000;
const DEFAULT_RATIO = 1;

/** The display's device pixel ratio, following moves between monitors and zoom changes. */
export function usePixelRatio(): number {
  const [ratio, setRatio] = useState(() => window.devicePixelRatio || DEFAULT_RATIO);
  useEffect(() => {
    const media = window.matchMedia(`(resolution: ${ratio}dppx)`);
    // Chromium may skip the media event when only the scale changes. A static
    // reduced-motion pose has no frame callback on which to discover the new ratio.
    const check = () => {
      if (document.hidden) return;
      const current = window.devicePixelRatio || DEFAULT_RATIO;
      if (current !== ratio) setRatio(current);
    };
    media.addEventListener("change", check);
    document.addEventListener("visibilitychange", check);
    const timer = window.setInterval(check, SCALE_CHECK_MS);
    check();
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      media.removeEventListener("change", check);
    };
  }, [ratio]);
  return ratio;
}
