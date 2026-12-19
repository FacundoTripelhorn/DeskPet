import { applyEyePalette } from "../pet/eye-palette.mjs";

/** Decode at the source density once. Canvas redraws and monitor changes reuse this result. */
export function paintCharacter(canvas: HTMLCanvasElement, image: HTMLImageElement, frame?: string) {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Unable to draw Dinosaurio");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  applyEyePalette(pixels.data, canvas.width, { frame });
  context.putImageData(pixels, 0, 0);
}
