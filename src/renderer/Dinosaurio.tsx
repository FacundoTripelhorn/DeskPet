import { useEffect, useRef, useState, type RefObject } from "react";
import { CLIPS, DESKTOP_SCALE, FRAME_HEIGHT, FRAME_WIDTH } from "../pet/catalog.mjs";
import { createPetPlayer } from "../pet/player.mjs";
import { anchorFor, frameImage, frameMissing, loadFrame, type BadgeAnchor } from "./sprite-cache";
import type { PetAnimation } from "./types";

export type { BadgeAnchor } from "./sprite-cache";

const SCALE_CHECK_MS = 1_000;
const DEFAULT_RATIO = 1;
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const frameFiles = [...new Set(Object.values(CLIPS).flatMap((clip) => clip.frames.map((frame) => frame.file)))];

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => window.matchMedia(REDUCED_MOTION).matches);
  useEffect(() => {
    const media = window.matchMedia(REDUCED_MOTION);
    const onChange = () => setReduced(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

/** The display's device pixel ratio, following moves between monitors and zoom changes. */
function usePixelRatio(): number {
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

/**
 * The approved rendering rule (docs/interface.md 7.1): the canvas has one backing pixel per
 * device pixel; the 1× frame is drawn below a 1.5 ratio and the 2× frame from it, scaled to the
 * frame's size with smoothing on. At 100 % and 200 % that is each frame's exact pixels.
 */
function drawFrame(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D, image: HTMLCanvasElement, mirrored: boolean) {
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
  // Walking left: the right-facing frames flipped around the frame's centre.
  if (mirrored) context.setTransform(-1, 0, 0, 1, canvas.width, 0);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  context.setTransform(1, 0, 0, 1, 0, 0);
}

interface Surface {
  cue?: string | null;
  conversationId?: string;
  attentive?: boolean;
  historyId?: string | null;
}

interface PetCanvas extends Surface {
  canvas: RefObject<HTMLCanvasElement | null>;
  animation: PetAnimation;
  onAnchor: RefObject<((anchor: BadgeAnchor) => void) | undefined>;
  mirrored: RefObject<boolean>;
  ratio: number;
}

/** Plays the pet's frames into the canvas; React does not re-render per frame. */
function usePetPlayer({ canvas: canvasRef, animation, onAnchor, mirrored, ratio, attentive, historyId, cue, conversationId }: PetCanvas) {
  const playerRef = useRef<ReturnType<typeof createPetPlayer> | null>(null);
  const reducedMotion = useReducedMotion();
  const density = useRef(ratio);
  const repaint = useRef<(() => void) | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return undefined;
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
      const image = frameImage(file, density.current);
      if (!image) {
        if (frameMissing(file)) context.clearRect(0, 0, canvas.width, canvas.height);
        return;
      }
      drawFrame(canvas, context, image, mirrored.current);
      onAnchor.current?.(anchorFor(file, mirrored.current));
    };
    repaint.current = () => draw(player.getState().file);
    player.subscribe((frame: { file: string }) => draw(frame.file));
    void Promise.all(frameFiles.map((file) => loadFrame(file))).finally(() => draw(player.getState().file));
    return () => {
      alive = false;
      repaint.current = null;
      player.dispose();
      if (playerRef.current === player) playerRef.current = null;
    };
  }, [reducedMotion]);

  // Resetting the canvas backing store clears its pixels. Repaint the existing frame,
  // keeping the scheduled timer, idle dwell and completed one-shot intact.
  useEffect(() => {
    density.current = ratio;
    repaint.current?.();
  }, [ratio]);

  useEffect(() => {
    playerRef.current?.setAgentState(animation, { attentive, historyId, cue, conversationId });
  }, [animation, reducedMotion, attentive, historyId, cue, conversationId]);
}

export function Dinosaurio({
  animation,
  scale = DESKTOP_SCALE,
  canvasRef,
  label = "Dinosaurio, a golden cat",
  onAnchor,
  mirrored = false,
  attentive,
  historyId,
  cue,
  conversationId,
}: Surface & {
  animation: PetAnimation;
  scale?: number;
  canvasRef?: RefObject<HTMLCanvasElement | null>;
  /** Accessible name; the pet window adds whether a reply is unread. */
  label?: string;
  /**
   * Called with the badge anchor of every frame drawn. The caller moves its own
   * element, so the page does not re-render on each frame.
   */
  onAnchor?: (anchor: BadgeAnchor) => void;
  /** Drawn flipped left to right: he is walking left. Applies from the next frame drawn. */
  mirrored?: boolean;
}) {
  const localRef = useRef<HTMLCanvasElement>(null);
  const onAnchorRef = useRef(onAnchor);
  onAnchorRef.current = onAnchor;
  const mirroredRef = useRef(mirrored);
  mirroredRef.current = mirrored;
  const ratio = usePixelRatio();
  usePetPlayer({ canvas: localRef, animation, onAnchor: onAnchorRef, mirrored: mirroredRef, ratio, attentive, historyId, cue, conversationId });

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
      width={Math.round(pixelsWide * ratio)}
      height={Math.round(pixelsHigh * ratio)}
      style={{ width: pixelsWide, height: pixelsHigh }}
      data-pet=""
      role="img"
      aria-label={label}
    />
  );
}
