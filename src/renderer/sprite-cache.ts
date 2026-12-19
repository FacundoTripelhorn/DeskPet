import { paintCharacter } from "./pet-palette";
import { badgeAnchor, mirrorImage } from "../pet/badge-anchor.mjs";
import { FRAME_HEIGHT, FRAME_WIDTH, retinaFile } from "../pet/catalog.mjs";
import { SPRITE_URLS } from "./sprite-urls";

/** Below this device pixel ratio the 1× frame is drawn, from it the 2× (docs/interface.md 7.1). */
export const RETINA_FROM_RATIO = 1.5;

const images = new Map<string, HTMLImageElement>();
const drawn = new Map<string, HTMLCanvasElement>();
const loads = new Map<string, Promise<HTMLImageElement | null>>();
const missing = new Set<string>();

function load(file: string): Promise<HTMLImageElement | null> {
  const pending = loads.get(file);
  if (pending) return pending;
  const src = SPRITE_URLS[file];
  const next = src
    ? new Promise<HTMLImageElement | null>((resolve) => {
      const image = new Image();
      image.onload = () => {
        images.set(file, image);
        resolve(image);
      };
      image.onerror = () => {
        missing.add(file);
        resolve(null);
      };
      image.src = src;
    })
    : Promise.resolve(null);
  if (!src) missing.add(file);
  loads.set(file, next);
  return next;
}

/** Load a frame at both densities; resolves once both have loaded or failed. */
export function loadFrame(file: string): Promise<unknown> {
  return Promise.all([load(file), load(retinaFile(file))]);
}

/** The image to draw for a frame at this ratio, falling back to the other density. */
export function frameImage(file: string, ratio: number): HTMLCanvasElement | undefined {
  const wanted = ratio < RETINA_FROM_RATIO ? file : retinaFile(file);
  const key = images.has(wanted) ? wanted : images.has(file) ? file : retinaFile(file);
  const image = images.get(key);
  if (!image) return undefined;
  const cached = drawn.get(key);
  if (cached) return cached;
  const canvas = document.createElement("canvas");
  paintCharacter(canvas, image, file.replace(/\.png$/, ""));
  drawn.set(key, canvas);
  return canvas;
}

/** Whether neither density of a frame could be loaded. */
export function frameMissing(file: string): boolean {
  return missing.has(file) && missing.has(retinaFile(file));
}

export interface BadgeAnchor {
  x: number;
  y: number;
}

/**
 * Each frame's badge anchor, from that frame's own 1× pixels, computed once per file.
 * Nothing pet-specific: any sprite set that loads gets the same rule (src/pet/badge-anchor.mjs).
 */
const anchors = new Map<string, BadgeAnchor>();
const MIRRORED_KEY = ":mirrored";
export function anchorFor(file: string, mirrored = false): BadgeAnchor {
  const key = mirrored ? `${file}${MIRRORED_KEY}` : file;
  const known = anchors.get(key);
  if (known) return known;
  const image = images.get(file);
  let anchor = badgeAnchor({ width: FRAME_WIDTH, height: FRAME_HEIGHT, data: [] });
  if (image) {
    try {
      const scratch = document.createElement("canvas");
      scratch.width = image.naturalWidth;
      scratch.height = image.naturalHeight;
      const context = scratch.getContext("2d");
      if (context) {
        context.drawImage(image, 0, 0);
        const pixels = context.getImageData(0, 0, scratch.width, scratch.height);
        anchor = badgeAnchor(mirrored ? mirrorImage(pixels) : pixels);
      }
    } catch (error) {
      // A frame that cannot be read keeps the fallback corner; say so once.
      console.warn(`Badge anchor for ${file} unavailable: ${error instanceof Error ? error.name : "unknown"}`);
    }
    anchors.set(key, anchor);
  }
  return anchor;
}
