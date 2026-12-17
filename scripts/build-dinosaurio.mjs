/**
 * Builds the app's Dinosaurio assets from the approved art in docs/design/dinosaurio/.
 *
 *   node scripts/build-dinosaurio.mjs
 *
 * For every frame the catalog plays it writes the approved 2× file unchanged as
 * `<name>@2x.png` and the 1× frame made from it as `<name>.png` (docs/interface.md 7.1).
 * It copies the header, History and bubble faces unchanged, and makes the tray icon's
 * 16, 20 and 32 px sizes from each @2x tray face (7.3). Then it rewrites
 * src/renderer/sprite-urls.ts. Only assets the manifest marks approved are used; anything
 * else stops the build and changes nothing. No dependency beyond Node.
 */
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CLIPS, RETINA_SUFFIX } from "../src/pet/catalog.mjs";
import { Face, PortraitUse, TRAY_SIZES, portraitFile, trayFile } from "../src/pet/portraits.mjs";
import { decodePng, encodePng } from "./png-rgba.mjs";
import { downsampleHalf, resizeSquare } from "./resample.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ART_DIR = path.join(root, "docs/design/dinosaurio");
export const SPRITE_DIR = path.join(root, "src/pet/sprites/dinosaurio");
export const PORTRAIT_DIR = path.join(root, "src/pet/portraits");
const URLS_PATH = path.join(root, "src/renderer/sprite-urls.ts");
const TRAY_ICONS_PATH = path.join(root, "src/main/tray-icons.ts");
export const APPROVED = "approved";

/** The approved art's manifest. */
export function readManifest() {
  return JSON.parse(readFileSync(path.join(ART_DIR, "manifest.json"), "utf8"));
}

/** Every frame name the catalog plays, in first-use order. */
export function catalogFrames() {
  const names = Object.values(CLIPS).flatMap((clip) => clip.frames.map((frame) => frame.file.replace(/\.png$/, "")));
  return [...new Set(names)];
}

/** The 1× file for a 2× PNG, as PNG bytes (the area average on premultiplied alpha). */
export function oneX(buffer) {
  const image = decodePng(buffer);
  const half = downsampleHalf(image);
  return encodePng(half.width, half.height, half.rgba);
}

/** A tray size from a @2x tray face, as PNG bytes: centred on a square, then Lanczos. */
export function traySize(buffer, size) {
  const image = decodePng(buffer);
  const out = resizeSquare(image, size);
  return encodePng(size, size, out.rgba);
}

function requireApproved(section, name) {
  const entry = section[name];
  if (entry?.status !== APPROVED) throw new Error(`${name} is not approved art (status: ${entry?.status ?? "missing"}).`);
}

function emptyDir(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
}

function writeFrames(manifest, frames) {
  emptyDir(SPRITE_DIR);
  for (const name of frames) {
    requireApproved(manifest.frames, name);
    const source = path.join(ART_DIR, "frames", `${name}.png`);
    copyFileSync(source, path.join(SPRITE_DIR, `${name}${RETINA_SUFFIX}.png`));
    writeFileSync(path.join(SPRITE_DIR, `${name}.png`), oneX(readFileSync(source)));
  }
}

function writePortraits(manifest) {
  emptyDir(PORTRAIT_DIR);
  const faces = Object.values(Face);
  for (const face of faces) {
    requireApproved(manifest.portraits, face);
    for (const use of Object.values(PortraitUse)) {
      for (const suffix of ["", RETINA_SUFFIX]) {
        const file = portraitFile(use, face, suffix);
        copyFileSync(path.join(ART_DIR, "portraits", file), path.join(PORTRAIT_DIR, file));
      }
    }
    const tray = readFileSync(path.join(ART_DIR, "portraits", portraitFile(PortraitUse.TRAY, face, RETINA_SUFFIX)));
    for (const size of TRAY_SIZES) writeFileSync(path.join(PORTRAIT_DIR, trayFile(face, size)), traySize(tray, size));
  }
}

const RENDERER_USES = [PortraitUse.HEAD, PortraitUse.ROW, PortraitUse.BUBBLE];

/** The renderer's import table: every frame at 1× and 2×, and every face it shows. */
export function spriteUrlsSource(frames) {
  const lines = ["// Written by scripts/build-dinosaurio.mjs. Do not edit by hand.", ""];
  const spriteEntries = [];
  const portraitEntries = [];
  let index = 0;
  for (const name of frames) {
    for (const suffix of ["", RETINA_SUFFIX]) {
      const file = `${name}${suffix}.png`;
      lines.push(`import sprite${index} from "../pet/sprites/dinosaurio/${file}";`);
      spriteEntries.push(`  "${file}": sprite${index},`);
      index += 1;
    }
  }
  index = 0;
  for (const use of RENDERER_USES) {
    for (const face of Object.values(Face)) {
      for (const suffix of ["", RETINA_SUFFIX]) {
        const file = portraitFile(use, face, suffix);
        lines.push(`import portrait${index} from "../pet/portraits/${file}";`);
        portraitEntries.push(`  "${file}": portrait${index},`);
        index += 1;
      }
    }
  }
  return [
    ...lines,
    "",
    "export const SPRITE_URLS: Record<string, string> = {",
    ...spriteEntries,
    "};",
    "",
    "export const PORTRAIT_URLS: Record<string, string> = {",
    ...portraitEntries,
    "};",
    "",
  ].join("\n");
}

/** The main process's tray table: every face at every tray size. */
export function trayIconsSource() {
  const lines = ["// Written by scripts/build-dinosaurio.mjs. Do not edit by hand.", ""];
  const entries = [];
  let index = 0;
  for (const face of Object.values(Face)) {
    const sizes = [];
    for (const size of TRAY_SIZES) {
      lines.push(`import tray${index} from "../pet/portraits/${trayFile(face, size)}";`);
      sizes.push(`${size}: tray${index}`);
      index += 1;
    }
    entries.push(`  "${face}": { ${sizes.join(", ")} },`);
  }
  return [...lines, "", "export const TRAY_ICONS: Record<string, Record<number, string>> = {", ...entries, "};", ""].join("\n");
}

export function build() {
  const manifest = readManifest();
  const frames = catalogFrames();
  for (const name of frames) requireApproved(manifest.frames, name);
  writeFrames(manifest, frames);
  writePortraits(manifest);
  writeFileSync(URLS_PATH, spriteUrlsSource(frames));
  writeFileSync(TRAY_ICONS_PATH, trayIconsSource());
  const written = readdirSync(SPRITE_DIR).length + readdirSync(PORTRAIT_DIR).length;
  process.stdout.write(`Wrote ${frames.length} frames and ${Object.values(Face).length} faces (${written} files).\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) build();
