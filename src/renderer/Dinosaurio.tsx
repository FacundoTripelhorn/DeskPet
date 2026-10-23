import { useEffect, useRef, useState, type RefObject } from "react";
import { badgeAnchor } from "../pet/badge-anchor.mjs";
import { CLIPS, DESKTOP_SCALE, FRAME_HEIGHT, FRAME_WIDTH } from "../pet/catalog.mjs";
import { createPetPlayer } from "../pet/player.mjs";
import type { PetAnimation } from "./types";
import { SPRITE_URLS } from "./sprite-urls";

const spriteImages = new Map<string, HTMLImageElement>();
const spriteLoads = new Map<string, Promise<HTMLImageElement | null>>();
const spriteMissing = new Set<string>();

function loadSprite(file: string): Promise<HTMLImageElement | null> {
  const pending = spriteLoads.get(file);
  if (pending) return pending;
  const src = SPRITE_URLS[file];
  if (!src) {
    spriteMissing.add(file);
    const missing = Promise.resolve(null);
    spriteLoads.set(file, missing);
    return missing;
  }
  const load = new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image();
    image.onload = () => {
      spriteImages.set(file, image);
      resolve(image);
    };
    image.onerror = () => {
      spriteMissing.add(file);
      resolve(null);
    };
    image.src = src;
  });
  spriteLoads.set(file, load);
  return load;
}

export interface BadgeAnchor {
  x: number;
  y: number;
}

/**
 * Each frame's badge anchor (Issue #26), from that frame's own pixels, computed once per file.
 * Nothing pet-specific: any sprite set that loads gets the same rule (src/pet/badge-anchor.mjs).
 */
const anchors = new Map<string, BadgeAnchor>();
function anchorFor(file: string): BadgeAnchor {
  const known = anchors.get(file);
  if (known) return known;
  const image = spriteImages.get(file);
  let anchor = badgeAnchor({ width: FRAME_WIDTH, height: FRAME_HEIGHT, data: [] });
  if (image) {
    try {
      const scratch = document.createElement("canvas");
      scratch.width = image.naturalWidth;
      scratch.height = image.naturalHeight;
      const context = scratch.getContext("2d");
      if (context) {
        context.drawImage(image, 0, 0);
        anchor = badgeAnchor(context.getImageData(0, 0, scratch.width, scratch.height));
      }
    } catch {
      // A frame that cannot be read keeps the fallback corner.
    }
    anchors.set(file, anchor);
  }
  return anchor;
}

const frameFiles = [...new Set(Object.values(CLIPS).flatMap((clip) => clip.frames.map((frame) => frame.file)))];

export function Dinosaurio({
  animation,
  scale = DESKTOP_SCALE,
  canvasRef,
  label = "Dinosaurio, a golden cat",
  onAnchor,
}: {
  animation: PetAnimation;
  scale?: number;
  canvasRef?: RefObject<HTMLCanvasElement | null>;
  /** Accessible name; the pet window adds whether a reply is unread (Issue #26). */
  label?: string;
  /**
   * Called with the badge anchor of every frame drawn (Issue #26). The caller moves its own
   * element, so the page does not re-render on each frame.
   */
  onAnchor?: (anchor: BadgeAnchor) => void;
}) {
  const localRef = useRef<HTMLCanvasElement>(null);
  const playerRef = useRef<ReturnType<typeof createPetPlayer> | null>(null);
  const onAnchorRef = useRef(onAnchor);
  onAnchorRef.current = onAnchor;
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReducedMotion(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const canvas = localRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return undefined;
    context.imageSmoothingEnabled = false;
    let alive = true;
    const player = createPetPlayer({
      initialAgent: animation,
      reducedMotion,
      schedule: (fn: () => void, ms: number) => window.setTimeout(fn, ms),
      cancel: (id: number) => window.clearTimeout(id),
    });
    playerRef.current = player;
    const draw = (file: string) => {
      if (!alive) return;
      context.imageSmoothingEnabled = false;
      const image = spriteImages.get(file);
      if (!image) {
        if (spriteMissing.has(file)) context.clearRect(0, 0, FRAME_WIDTH, FRAME_HEIGHT);
        return;
      }
      context.clearRect(0, 0, FRAME_WIDTH, FRAME_HEIGHT);
      context.drawImage(image, 0, 0);
      onAnchorRef.current?.(anchorFor(file));
    };
    player.subscribe((frame: { file: string }) => draw(frame.file));
    void Promise.all(frameFiles.map((file) => loadSprite(file)))
      .then(() => {
        if (alive) draw(player.getState().file);
      })
      .catch(() => {
        if (alive) draw(player.getState().file);
      });
    return () => {
      alive = false;
      player.dispose();
      if (playerRef.current === player) playerRef.current = null;
    };
  }, [reducedMotion]);

  useEffect(() => {
    playerRef.current?.setAgentState(animation);
  }, [animation, reducedMotion]);

  function setRefs(node: HTMLCanvasElement | null) {
    localRef.current = node;
    if (canvasRef) canvasRef.current = node;
  }

  const pixelsWide = FRAME_WIDTH * scale;
  const pixelsHigh = FRAME_HEIGHT * scale;
  return (
    <canvas
      ref={setRefs}
      className="dino"
      width={FRAME_WIDTH}
      height={FRAME_HEIGHT}
      style={{ width: pixelsWide, height: pixelsHigh }}
      data-pet=""
      role="img"
      aria-label={label}
    />
  );
}
