/** Offline art review. Read only the design sources. Never write to the app's assets. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LiveStatus } from "../src/app/live-status.mjs";
import { badgeAnchor, BADGE_SIZE } from "../src/pet/badge-anchor.mjs";
import { FRAME_WIDTH, FRAME_HEIGHT, PetAnimation, RETINA_SUFFIX } from "../src/pet/catalog.mjs";
import { applyEyePalette } from "../src/pet/eye-palette.mjs";
import { portraitFile, PortraitUse } from "../src/pet/portraits.mjs";
import { REVIEW_CLIPS } from "../src/pet/review-catalog.mjs";
import { ART_DIR, oneX } from "./build-dinosaurio.mjs";
import { decodePng, encodePng } from "./png-rgba.mjs";

const OUTPUT = join(import.meta.dirname, "../dist");
const PAGE = "Dinosaurio.html";
const TOKENS = new URL("../src/renderer/tokens.css", import.meta.url);
const PNG_URL = "data:image/png;base64,";
const FACE_DIR = join(ART_DIR, "portraits");
const POSES = join(ART_DIR, "frames");

/** @param {Buffer} source @param {string} [frame] */
function picture(source, frame) {
  const { width, height, rgba } = decodePng(source);
  applyEyePalette(rgba, width, { frame });
  return PNG_URL + encodePng(width, height, rgba).toString("base64");
}

/** @param {string} file */
function drawing(file) {
  const source = readFileSync(join(POSES, file));
  const { width, height, rgba } = decodePng(oneX(source));
  const { x, y } = badgeAnchor({ width, height, data: rgba });
  return { src: picture(source, file.replace(/\.png$/, "")), x: x / FRAME_WIDTH, y: y / FRAME_HEIGHT };
}

function reviewData() {
  const files = new Set(Object.values(REVIEW_CLIPS).flatMap(({ frames }) => frames.map(({ file }) => file)));
  const pictures = Object.fromEntries([...files].map((file) => [file, drawing(file)]));
  const faces = Object.values(LiveStatus).map((status) => {
    const source = readFileSync(join(FACE_DIR, portraitFile(PortraitUse.ROW, status, RETINA_SUFFIX)));
    return { status, src: picture(source) };
  });
  return { pictures, faces, clips: REVIEW_CLIPS, waiting: PetAnimation.WAITING };
}

const tokens = readFileSync(TOKENS, "utf8").replace(/@font-face\s*\{[^}]*\}/g, "");
const style = `
${tokens}
*{box-sizing:border-box}
body{margin:0 auto;max-width:720px;padding:22px 16px;background:var(--dp-bg);color:var(--dp-text);font:16px var(--dp-font-ui)}
article{background:var(--dp-surface);border:1px solid var(--dp-line);border-radius:22px;padding:18px}
header,nav,footer{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
h1,h2{margin:12px 0}h1{font-size:30px}h2{font-size:20px;margin-top:26px}
output,small{color:var(--dp-text-subtle);font-size:14px;font-variant-numeric:tabular-nums}
button,select{border:1px solid var(--dp-line);border-radius:10px;background:var(--dp-chip);font:inherit;color:inherit;padding:10px;cursor:pointer}
button:hover,button:focus-visible,select:focus-visible{outline:2px solid var(--dp-state)}
button:active,#play{background:var(--dp-fur);color:var(--dp-on-fur)}
#stage{position:relative;max-width:560px;margin:0 auto 22px;aspect-ratio:${FRAME_WIDTH}/${FRAME_HEIGHT}}
#cat{display:block;width:100%}#badge{position:absolute;background:var(--dp-fur);color:var(--dp-on-fur);font-weight:700;text-align:center;
width:${BADGE_SIZE / FRAME_WIDTH * 100}%;aspect-ratio:1;border-radius:50%;font-size:clamp(14px,4vw,27px);align-content:center}
@media(max-width:480px){nav{display:grid;grid-template-columns:1fr 1fr}header select{max-width:100%}}
input{width:100%;margin:20px 0;accent-color:var(--dp-state)}
#faces{display:grid;grid-template-columns:repeat(auto-fit,minmax(105px,1fr));gap:10px}
figure{margin:0;padding:12px 4px;background:var(--dp-surface);border-radius:14px;text-align:center}
figcaption{font-size:14px;margin-top:6px;text-transform:capitalize}
`;

const data = JSON.stringify(reviewData()).replaceAll("<", "\\u003c");
const script = readFileSync(new URL("./review-controls.mjs", import.meta.url), "utf8");
const html = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DeskPet · Dinosaurio</title><style>${style}</style>
<header><h1>Dinosaurio</h1><small>DeskPet · Art review</small></header>
<article>
<header><select aria-label="Animation" id="clip"></select><output id="info"></output></header>
<div id="stage"><img id="cat" alt="Dinosaurio"><span id="badge" hidden>!</span></div>
<nav><button id="back">Previous</button><button id="play">Play</button><button id="next">Next</button>
<select aria-label="Speed" id="speed"><option value="1">1×</option><option value=".5">½×</option><option value=".25">¼×</option></select></nav>
<input aria-label="Frame" type="range" min="0" value="0" id="seek">
<footer><small id="file"></small><button id="replay">Replay</button></footer>
</article><h2>Active sessions</h2><div id="faces"></div>
<script type="application/json" id="data">${data}</script><script type="module">${script}</script></html>`;
mkdirSync(OUTPUT, { recursive: true });
writeFileSync(join(OUTPUT, PAGE), html);
