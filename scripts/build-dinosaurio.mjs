/**
 * Builds the app's Dinosaurio assets from the approved art in docs/design/dinosaurio/.
 *
 *   node scripts/build-dinosaurio.mjs
 *
 * For every frame the catalog plays it writes the approved 2× file unchanged as
 * `<name>@2x.png` and the 1× frame made from it as `<name>.png` (docs/interface.md 7.1).
 * It copies the header, History and bubble faces unchanged, and makes the tray icon's
 * 16, 20 and 32 px sizes from each 2× tray face (7.3). Then it rewrites
 * src/renderer/sprite-urls.ts. Only assets the manifest marks approved are used; anything
 * else stops the build and changes nothing. No dependency beyond Node.
 */
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CLIPS, RETINA_SUFFIX } from "../src/pet/catalog.mjs";
import { Face, PortraitUse, TRAY_SIZES, facesFor, portraitFile, trayFile } from "../src/pet/portraits.mjs";
import { decodePng, encodePng } from "./png-rgba.mjs";
import { downsampleHalf, resizeSquare } from "./resample.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ART_DIR = path.join(root, "docs/design/dinosaurio");
export const SPRITE_DIR = path.join(root, "src/pet/sprites/dinosaurio");
export const PORTRAIT_DIR = path.join(root, "src/pet/portraits");
const URLS_PATH = path.join(root, "src/renderer/sprite-urls.ts");
const TRAY_ICONS_PATH = path.join(root, "src/main/tray-icons.ts");
export const APPROVED = "approved";

/** @typedef {{ status?: string }} ArtEntry */
/** @typedef {Record<string, ArtEntry | undefined>} ArtSection */
/** @typedef {{ frames: ArtSection, portraits: ArtSection }} ArtManifest */

/**
 * The approved art's manifest, checked where it is read: both sections are objects of entries
 * whose status, when present, is text.
 * @returns {ArtManifest}
 */
export function readManifest() {
  /** @type {unknown} */
  const parsed = JSON.parse(readFileSync(path.join(ART_DIR, "manifest.json"), "utf8"));
  if (!isRecord(parsed)) throw new Error("The art manifest is not an object.");
  return { frames: artSection(parsed.frames), portraits: artSection(parsed.portraits) };
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param {unknown} value @returns {ArtSection} */
function artSection(value) {
  if (!isRecord(value)) throw new Error("An art manifest section is not an object.");
  /** @type {ArtSection} */
  const section = {};
  for (const [name, entry] of Object.entries(value)) {
    if (!isRecord(entry) || (entry.status !== undefined && typeof entry.status !== "string")) {
      throw new Error(`The art manifest entry ${name} is malformed.`);
    }
    section[name] = { status: typeof entry.status === "string" ? entry.status : undefined };
  }
  return section;
}

/**
 * Every frame name the catalog plays, in first-use order.
 * @returns {string[]}
 */
export function catalogFrames() {
  const names = Object.values(CLIPS).flatMap((clip) => clip.frames.map((frame) => frame.file.replace(/\.png$/, "")));
  return [...new Set(names)];
}

/**
 * The 1× file for a 2× PNG, as PNG bytes (the area average on premultiplied alpha).
 * @param {Buffer} buffer
 * @returns {Buffer}
 */
export function oneX(buffer) {
  const image = decodePng(buffer);
  const half = downsampleHalf(image);
  return encodePng(half.width, half.height, half.rgba);
}

/**
 * A tray size from a 2× tray face, as PNG bytes: centred on a square, then Lanczos.
 * @param {Buffer} buffer
 * @param {number} size
 * @returns {Buffer}
 */
export function traySize(buffer, size) {
  const image = decodePng(buffer);
  const out = resizeSquare(image, size);
  return encodePng(size, size, out.rgba);
}

/**
 * Every frame and face the build would ship that the manifest does not mark approved, so the
 * build can refuse before it changes any file.
 * @param {ArtManifest} manifest
 * @param {string[]} frames
 * @returns {string[]}
 */
export function unapprovedArt(manifest, frames) {
  const missing = (/** @type {ArtSection} */ section, /** @type {string[]} */ names) =>
    names.filter((name) => section[name]?.status !== APPROVED);
  return [...missing(manifest.frames, frames), ...missing(manifest.portraits, facesFor(PortraitUse.ROW))];
}

/** @param {string} dir */
function emptyDir(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
}

/** @param {string[]} frames */
function writeFrames(frames) {
  emptyDir(SPRITE_DIR);
  for (const name of frames) {
    const source = path.join(ART_DIR, "frames", `${name}.png`);
    copyFileSync(source, path.join(SPRITE_DIR, `${name}${RETINA_SUFFIX}.png`));
    writeFileSync(path.join(SPRITE_DIR, `${name}.png`), oneX(readFileSync(source)));
  }
}

function writePortraits() {
  emptyDir(PORTRAIT_DIR);
  for (const use of Object.values(PortraitUse)) {
    for (const face of facesFor(use)) {
      for (const suffix of ["", RETINA_SUFFIX]) {
        const file = portraitFile(use, face, suffix);
        copyFileSync(path.join(ART_DIR, "portraits", file), path.join(PORTRAIT_DIR, file));
      }
    }
  }
  for (const face of Object.values(Face)) {
    const tray = readFileSync(path.join(ART_DIR, "portraits", portraitFile(PortraitUse.TRAY, face, RETINA_SUFFIX)));
    for (const size of TRAY_SIZES) writeFileSync(path.join(PORTRAIT_DIR, trayFile(face, size)), traySize(tray, size));
  }
}

const RENDERER_USES = [PortraitUse.HEAD, PortraitUse.ROW, PortraitUse.BUBBLE];

const HEADER = "// Written by scripts/build-dinosaurio.mjs. Do not edit by hand.";
export const FRAME_TABLES = [
  { module: "frames-standard", suffix: "" },
  { module: "frames-retina", suffix: RETINA_SUFFIX },
];

/** One import table per scale, so each generated module stays small.
 * @param {string[]} frames
 * @param {string} suffix
 */
export function frameUrlsSource(frames, suffix) {
  const lines = [HEADER, ""];
  const entries = [];
  for (const [index, name] of frames.entries()) {
    const file = `${name}${suffix}.png`;
    lines.push(`import sprite${index} from "../pet/sprites/dinosaurio/${file}";`);
    entries.push(`  "${file}": sprite${index},`);
  }
  return [...lines, "", "export const FRAMES: Record<string, string> = {", ...entries, "};", ""].join("\n");
}

/** The renderer's import table for approved portraits and both frame sizes. */
export function spriteUrlsSource() {
  const lines = [HEADER, ""];
  const portraitEntries = [];
  const spriteEntries = FRAME_TABLES.map(({ module }, index) => {
    lines.push(`import { FRAMES as frames${index} } from "./${module}";`);
    return `  ...frames${index},`;
  });
  let index = 0;
  for (const use of RENDERER_USES) {
    for (const face of facesFor(use)) {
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

/**
 * The main process's tray table: every face at every tray size.
 * @returns {string}
 */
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

/** Writes every asset and both tables; stops before writing if any asset is not approved. */
export function build() {
  const manifest = readManifest();
  const frames = catalogFrames();
  const refused = unapprovedArt(manifest, frames);
  if (refused.length > 0) throw new Error(`Not approved art, nothing written: ${refused.join(", ")}.`);
  writeFrames(frames);
  writePortraits();
  for (const { module, suffix } of FRAME_TABLES) {
    writeFileSync(path.join(path.dirname(URLS_PATH), `${module}.ts`), frameUrlsSource(frames, suffix));
  }
  writeFileSync(URLS_PATH, spriteUrlsSource());
  writeFileSync(TRAY_ICONS_PATH, trayIconsSource());
  const written = readdirSync(SPRITE_DIR).length + readdirSync(PORTRAIT_DIR).length;
  process.stdout.write(`Wrote ${frames.length} frames and ${facesFor(PortraitUse.ROW).length} faces (${written} files).\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) build();
