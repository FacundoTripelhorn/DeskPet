import { useEffect, useRef, type RefObject } from "react";
import { CLIPS, DESKTOP_SCALE, FRAME_HEIGHT, FRAME_WIDTH } from "../pet/catalog.mjs";
import { createPetPlayer } from "../pet/player.mjs";
import type { PetAnimation } from "./types";
import { SPRITE_URLS } from "./sprite-urls";

const images = new Map<string, HTMLImageElement>();

function loadSprite(file: string): Promise<HTMLImageElement> {
  const cached = images.get(file);
  if (cached) return Promise.resolve(cached);
  const src = SPRITE_URLS[file];
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      images.set(file, image);
      resolve(image);
    };
    image.onerror = () => reject(new Error(`Missing Dinosaurio frame ${file}`));
    image.src = src;
  });
}

const frameFiles = [...new Set(Object.values(CLIPS).flatMap((clip) => clip.frames.map((frame) => frame.file)))];

export function Dinosaurio({
  animation,
  scale = DESKTOP_SCALE,
  canvasRef,
}: {
  animation: PetAnimation;
  scale?: number;
  canvasRef?: RefObject<HTMLCanvasElement | null>;
}) {
  const localRef = useRef<HTMLCanvasElement>(null);
  const playerRef = useRef<ReturnType<typeof createPetPlayer> | null>(null);

  useEffect(() => {
    const canvas = localRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return undefined;
    context.imageSmoothingEnabled = false;
    let alive = true;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const player = createPetPlayer({
      initialAgent: animation,
      reducedMotion,
      schedule: (fn: () => void, ms: number) => window.setTimeout(fn, ms),
      cancel: (id: number) => window.clearTimeout(id),
    });
    playerRef.current = player;
    const draw = (file: string) => {
      const image = images.get(file);
      if (!image || !alive) return;
      context.imageSmoothingEnabled = false;
      context.clearRect(0, 0, FRAME_WIDTH, FRAME_HEIGHT);
      context.drawImage(image, 0, 0);
    };
    player.subscribe((frame: { file: string }) => draw(frame.file));
    void Promise.all(frameFiles.map((file) => loadSprite(file))).then(() => {
      if (alive) draw(player.getState().file);
    });
    return () => {
      alive = false;
      player.dispose();
      if (playerRef.current === player) playerRef.current = null;
    };
  }, [animation]);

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
      aria-label="Dinosaurio, a golden cat"
    />
  );
}
