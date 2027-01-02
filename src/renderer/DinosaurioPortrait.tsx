import { useEffect, useRef } from "react";
import { paintCharacter } from "./pet-palette";
import { densitySuffix } from "../pet/catalog.mjs";
import { usePixelRatio } from "./pixel-ratio";
import { Face, PORTRAIT_SIZE, PortraitUse, RowFace, portraitFile } from "../pet/portraits.mjs";
import { PORTRAIT_URLS } from "./sprite-urls";

export type FaceName = (typeof Face)[keyof typeof Face];
export type PortraitUseName = (typeof PortraitUse)[keyof typeof PortraitUse];

/**
 * One of Dinosaurio's approved close-up faces at exactly its size (docs/interface.md 7.3); the
 * @2x file serves screens from a 1.5 ratio, as the rendering rule does for his frames. The chosen
 * file is loaded as a plain source, so the canvas keeps all of its pixels. `decorative` drops the accessible name where the words around it already say what it is.
 */
export function DinosaurioPortrait({ use = PortraitUse.HEAD, face = Face.NEUTRAL, decorative = false }: (
  | { use?: PortraitUseName; face?: FaceName }
  | { use: typeof PortraitUse.ROW; face: (typeof RowFace)[keyof typeof RowFace] }
) & { decorative?: boolean }) {
  const { width, height } = PORTRAIT_SIZE[use];
  const source = PORTRAIT_URLS[portraitFile(use, face, densitySuffix(usePixelRatio()))];
  const portrait = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const image = new Image();
    const draw = () => {
      if (portrait.current) paintCharacter(portrait.current, image);
    };
    image.onload = draw;
    image.src = source;
    return () => { image.onload = null; };
  }, [source]);
  return (
    <span
      className={`panel-portrait portrait-${use}`}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : "Dinosaurio, golden cat with yellow eyes"}
    >
      <canvas ref={portrait} className="panel-portrait-face" style={{ width, height }} aria-hidden="true" />
    </span>
  );
}
