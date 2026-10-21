#!/usr/bin/env node
/**
 * Frame-by-frame check that Dinosaurio never jumps (Issue #42), for a screen recording.
 *
 *   node scripts/check-pet-frames.mjs recording.mp4 [--crop x,y,w,h]
 *
 * Record the desktop at 30 or 60 FPS while opening and closing the Quick Bubble (click and
 * Ctrl+Alt+Shift+B), e.g. `ffmpeg -f gdigrab -framerate 60 -i desktop -t 20 recording.mp4`
 * on Windows, then run this. It needs `ffmpeg` and `ffprobe` on PATH (no npm dependency).
 *
 * Per frame it finds the largest connected blob of Dinosaurio's fur colour (UI elements in the
 * same orange are small and ignored) and its bottom edge, his ground line. His idle poses change
 * his outline but keep his feet on that line; a jump moves the whole sprite. Any frame whose
 * ground line is more than `TOLERANCE` px off the recording's usual line, or with no cat, is
 * reported, and the exit code is 1. Keep him in an idle state while recording (no running reply),
 * and use --crop to keep other orange things out of the frame.
 */
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const TOLERANCE = 8;
/** Fewer fur pixels than this (in the analysed, half-size frame) counts as no cat. */
export const MIN_CAT_PIXELS = 300;

export function isFur(r, g, b) {
  return r >= 170 && g >= 110 && g <= 215 && b < 135 && r - b > 85 && r > g;
}

/**
 * The largest 8-connected fur blob in an RGB frame, as `{ pixels, box: [x0, y0, x1, y1] }`,
 * or null when there is none.
 */
export function largestFurBlob(rgb, width, height) {
  const mask = new Uint8Array(width * height);
  for (let i = 0, p = 0; p < mask.length; p += 1, i += 3) {
    if (isFur(rgb[i], rgb[i + 1], rgb[i + 2])) mask[p] = 1;
  }
  const seen = new Uint8Array(mask.length);
  const stack = new Int32Array(mask.length);
  let best = null;
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue;
    let top = 0;
    stack[top++] = start;
    seen[start] = 1;
    let pixels = 0;
    let x0 = width, y0 = height, x1 = -1, y1 = -1;
    while (top > 0) {
      const p = stack[--top];
      pixels += 1;
      const x = p % width;
      const y = (p - x) / width;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const q = ny * width + nx;
          if (mask[q] && !seen[q]) {
            seen[q] = 1;
            stack[top++] = q;
          }
        }
      }
    }
    if (!best || pixels > best.pixels) best = { pixels, box: [x0, y0, x1, y1] };
  }
  return best;
}

/**
 * Given one blob (or null) per frame, the usual ground line and every frame that is off it.
 * `scale` converts analysed pixels back to recording pixels for the report.
 */
export function findJumps(blobs, { tolerance = TOLERANCE, minPixels = MIN_CAT_PIXELS, scale = 1 } = {}) {
  const bottoms = blobs.filter((blob) => blob && blob.pixels >= minPixels).map((blob) => blob.box[3]).sort((a, b) => a - b);
  if (bottoms.length === 0) return { ground: null, jumps: blobs.map((_, frame) => ({ frame, kind: "missing" })) };
  const ground = bottoms[Math.floor(bottoms.length / 2)];
  const jumps = [];
  blobs.forEach((blob, frame) => {
    if (!blob || blob.pixels < minPixels) jumps.push({ frame, kind: "missing" });
    else if (Math.abs(blob.box[3] - ground) * scale > tolerance) jumps.push({ frame, kind: "off-ground", by: (blob.box[3] - ground) * scale });
  });
  return { ground: ground * scale, jumps };
}

function probe(file) {
  const out = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,avg_frame_rate", "-of", "json", file], { encoding: "utf8" });
  if (out.status !== 0) throw new Error(`ffprobe failed: ${out.stderr || out.error?.message}`);
  const stream = JSON.parse(out.stdout).streams?.[0];
  if (!stream) throw new Error("No video stream.");
  const [num, den] = String(stream.avg_frame_rate).split("/").map(Number);
  return { width: stream.width, height: stream.height, fps: den ? num / den : num };
}

async function main(argv) {
  const file = argv.find((arg) => !arg.startsWith("--"));
  const cropAt = argv.indexOf("--crop");
  if (!file) {
    console.error("Usage: node scripts/check-pet-frames.mjs recording.mp4 [--crop x,y,w,h]");
    return 2;
  }
  const info = probe(file);
  let [cx, cy, cw, ch] = [0, 0, info.width, info.height];
  if (cropAt !== -1) [cx, cy, cw, ch] = argv[cropAt + 1].split(",").map(Number);
  // Analyse at half size: plenty for a ~100 px cat, and four times faster.
  const width = Math.floor(cw / 2);
  const height = Math.floor(ch / 2);
  const ffmpeg = spawn("ffmpeg", ["-v", "error", "-i", file, "-vf", `crop=${cw}:${ch}:${cx}:${cy},scale=${width}:${height}:flags=neighbor`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { stdio: ["ignore", "pipe", "inherit"] });
  const frameBytes = width * height * 3;
  const blobs = [];
  let pending = Buffer.alloc(0);
  for await (const chunk of ffmpeg.stdout) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length >= frameBytes) {
      blobs.push(largestFurBlob(pending.subarray(0, frameBytes), width, height));
      pending = pending.subarray(frameBytes);
    }
  }
  const { ground, jumps } = findJumps(blobs, { scale: 2 });
  const at = (frame) => `${(frame / (info.fps || 30)).toFixed(3)}s (frame ${frame})`;
  console.log(`${blobs.length} frames at ${info.fps.toFixed(1)} FPS; Dinosaurio's ground line y=${ground} (in the analysed region).`);
  for (const jump of jumps) console.log(`  ${at(jump.frame)}: ${jump.kind === "missing" ? "cat missing" : `${jump.by > 0 ? "+" : ""}${jump.by}px off his ground line`}`);
  console.log(jumps.length === 0 ? "No jumps: he stayed put in every frame." : `${jumps.length} frame(s) with a jump.`);
  return jumps.length === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (error) => {
    console.error(error.message);
    process.exit(2);
  });
}
