import { FRAMES, PALETTE, PIXEL_WIDTH } from "./dinosaurio-pixels.mjs";
import type { PetAnimation } from "./types";

const palette: Record<string, string> = PALETTE;

export function Dinosaurio({ animation }: { animation: PetAnimation }) {
  const rows = (FRAMES[animation] ?? FRAMES.idle) as string[];
  return (
    <svg
      className="dino"
      data-pet=""
      viewBox={`0 0 ${PIXEL_WIDTH} ${rows.length}`}
      role="img"
      aria-label="Dinosaurio, temporary pixel art of a golden cat"
    >
      {rows.flatMap((row: string, y: number) => [...row].flatMap((cell: string, x: number) => {
        const fill = palette[cell];
        if (cell === "." || !fill) return [];
        return <rect key={`${animation}-${x}-${y}`} x={x} y={y} width={1} height={1} fill={fill} />;
      }))}
    </svg>
  );
}
