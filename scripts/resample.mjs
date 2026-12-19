/**
 * Resampling for Dinosaurio's assets, on premultiplied alpha so transparent pixels never
 * bleed their colour into the edge (docs/interface.md 7.1 and 7.3).
 */

/** @typedef {{ width: number, height: number, rgba: Uint8Array | Buffer }} RgbaImage */

const CHANNELS = 4;
const ALPHA = 3;
const MAX = 255;
const LANCZOS_LOBES = 3;

/**
 * The 1× frame: each pixel is the 2×2 area average of the 2× frame.
 * @param {RgbaImage} image
 * @returns {{ width: number, height: number, rgba: Buffer }}
 */
export function downsampleHalf(image) {
  const width = Math.floor(image.width / 2);
  const height = Math.floor(image.height / 2);
  const rgba = Buffer.alloc(width * height * CHANNELS);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const sum = [0, 0, 0, 0];
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const i = ((2 * y + dy) * image.width + 2 * x + dx) * CHANNELS;
        const alpha = image.rgba[i + ALPHA];
        for (let c = 0; c < ALPHA; c += 1) sum[c] += image.rgba[i + c] * alpha;
        sum[ALPHA] += alpha;
      }
      writePixel(rgba, (y * width + x) * CHANNELS, sum, sum[ALPHA] / 4);
    }
  }
  return { width, height, rgba };
}

/**
 * Store one pixel from premultiplied sums and its alpha.
 * @param {Buffer} out
 * @param {number} offset
 * @param {number[]} premultiplied colour sums, each weighted by its alpha
 * @param {number} alpha
 */
function writePixel(out, offset, premultiplied, alpha) {
  const weight = premultiplied[ALPHA];
  const a = clamp(Math.round(alpha));
  out[offset + ALPHA] = a;
  if (a === 0 || weight <= 0) return;
  for (let c = 0; c < ALPHA; c += 1) out[offset + c] = clamp(Math.round(premultiplied[c] / weight));
}

/** @param {number} value */
function clamp(value) {
  return Math.min(MAX, Math.max(0, value));
}

/** @param {number} x */
function lanczos(x) {
  if (x === 0) return 1;
  if (Math.abs(x) >= LANCZOS_LOBES) return 0;
  const px = Math.PI * x;
  return (LANCZOS_LOBES * Math.sin(px) * Math.sin(px / LANCZOS_LOBES)) / (px * px);
}

/**
 * Weights of the source samples for each destination sample along one axis.
 * @param {number} from source length
 * @param {number} to destination length
 */
function axisWeights(from, to) {
  const scale = from / to;
  const support = LANCZOS_LOBES * Math.max(1, scale);
  const stretch = Math.max(1, scale);
  return Array.from({ length: to }, (_, d) => {
    const centre = (d + 0.5) * scale - 0.5;
    const taps = [];
    for (let s = Math.ceil(centre - support); s <= Math.floor(centre + support); s += 1) {
      const w = lanczos((s - centre) / stretch);
      if (w !== 0) taps.push({ s: Math.min(from - 1, Math.max(0, s)), w });
    }
    const total = taps.reduce((sum, tap) => sum + tap.w, 0);
    return taps.map((tap) => ({ s: tap.s, w: tap.w / total }));
  });
}

/**
 * Premultiplied float planes of an image placed in the middle of a transparent square.
 * @param {RgbaImage} image
 */
function centredSquare(image) {
  const side = Math.max(image.width, image.height);
  const ox = Math.floor((side - image.width) / 2);
  const oy = Math.floor((side - image.height) / 2);
  const planes = new Float64Array(side * side * CHANNELS);
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const i = (y * image.width + x) * CHANNELS;
      const o = ((y + oy) * side + x + ox) * CHANNELS;
      const alpha = image.rgba[i + ALPHA] / MAX;
      for (let c = 0; c < ALPHA; c += 1) planes[o + c] = image.rgba[i + c] * alpha;
      planes[o + ALPHA] = image.rgba[i + ALPHA];
    }
  }
  return { side, planes };
}

/**
 * A square icon of `size` pixels: the image centred on a square, then Lanczos-3 on
 * premultiplied alpha, one axis at a time.
 * @param {RgbaImage} image
 * @param {number} size
 */
export function resizeSquare(image, size) {
  const { side, planes } = centredSquare(image);
  const weights = axisWeights(side, size);
  const rows = new Float64Array(side * size * CHANNELS);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < size; x += 1) {
      for (const { s, w } of weights[x]) {
        for (let c = 0; c < CHANNELS; c += 1) rows[(y * size + x) * CHANNELS + c] += planes[(y * side + s) * CHANNELS + c] * w;
      }
    }
  }
  const rgba = Buffer.alloc(size * size * CHANNELS);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const sum = [0, 0, 0, 0];
      for (const { s, w } of weights[y]) {
        for (let c = 0; c < CHANNELS; c += 1) sum[c] += rows[(s * size + x) * CHANNELS + c] * w;
      }
      const alpha = clamp(sum[ALPHA]);
      const o = (y * size + x) * CHANNELS;
      rgba[o + ALPHA] = Math.round(alpha);
      if (Math.round(alpha) === 0) continue;
      for (let c = 0; c < ALPHA; c += 1) rgba[o + c] = clamp(Math.round((sum[c] * MAX) / alpha));
    }
  }
  return { width: size, height: size, rgba };
}
