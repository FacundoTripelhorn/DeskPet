/** Browser controls for the generated, offline review page. No preload or IPC. */
/** @typedef {import("../src/pet/catalog.mjs").PetClip} PetClip */
/** @typedef {{src:string,x:number,y:number}} Picture */
/** @param {string} id */
function element(id) {
  const node = document.getElementById(id);
  if (!node) throw new Error("Missing review control " + id);
  return node;
}

/** @type {{ clips: Record<string, PetClip>, pictures: Record<string, Picture>, faces: {status: string, src: string}[], waiting: string }} */
const { clips, pictures, faces, waiting } = JSON.parse(element("data").textContent ?? "");
const select = /** @type {HTMLSelectElement} */ (element("clip"));
const seek = /** @type {HTMLInputElement} */ (element("seek"));
const speed = /** @type {HTMLSelectElement} */ (element("speed"));
const cat = /** @type {HTMLImageElement} */ (element("cat"));
const badge = element("badge");
const play = element("play");
const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
const FIRST = 0;
const PERCENT = 100;
const START = "knead";
const PNG_URL = "data:image/png;base64,";
const PNG_TYPE = "image/png";

/** The embedded drawings are shown only as PNG bytes, through a blob URL, never as page markup.
 * @param {string} source a base64 PNG data URL written by the review build
 */
function imageUrl(source) {
  if (!source.startsWith(PNG_URL)) throw new Error("Not a PNG drawing");
  const bytes = Uint8Array.from(atob(source.slice(PNG_URL.length)), (character) => character.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type: PNG_TYPE }));
}

const images = new Map(Object.entries(pictures).map(([file, image]) => [file, imageUrl(image.src)]));
const title = (/** @type {string} */ name) => name.replaceAll("-", " ").replace(/^./, (letter) => letter.toUpperCase());
let position = FIRST;
/** @type {number | undefined} */
let timer;
let playing = false;

for (const name of Object.keys(clips).sort()) select.add(new Option(title(name), name));
for (const face of faces) {
  const card = document.createElement("figure");
  const icon = new Image();
  icon.src = imageUrl(face.src);
  icon.alt = "";
  const caption = document.createElement("figcaption");
  caption.textContent = title(face.status);
  card.append(icon, caption);
  element("faces").append(card);
}

function tick() {
  const clip = clips[select.value];
  if (position + 1 < clip.frames.length) position++;
  else if (clip.loop) position = clip.loopFrom ?? FIRST;
  else playing = false;
  draw();
}

function draw() {
  window.clearTimeout(timer);
  const clip = clips[select.value];
  const { file, ms } = clip.frames[position];
  const image = pictures[file];
  cat.src = images.get(file) ?? "";
  badge.hidden = select.value !== waiting;
  badge.style.left = image.x * PERCENT + "%";
  badge.style.top = image.y * PERCENT + "%";
  seek.max = String(clip.frames.length - 1);
  seek.value = String(position);
  element("info").textContent = `${position + 1} / ${clip.frames.length} · ${ms} ms`;
  element("file").textContent = file;
  play.textContent = playing ? "Pause" : "Play";
  if (playing) timer = window.setTimeout(tick, ms / Number(speed.value));
}

/** @param {boolean} auto */
function reset(auto) {
  playing = auto;
  position = auto ? FIRST : clips[select.value].still ?? FIRST;
  draw();
}

/** @param {number} index */
function show(index) {
  playing = false;
  const length = clips[select.value].frames.length;
  position = (index + length) % length;
  draw();
}

select.value = START;
select.onchange = () => reset(!reduce.matches);
reduce.onchange = () => reset(!reduce.matches);
seek.oninput = () => show(Number(seek.value));
speed.onchange = draw;
element("next").onclick = () => show(position + 1);
element("back").onclick = () => show(position - 1);
element("replay").onclick = () => reset(true);
play.onclick = () => {
  if (!playing && position === clips[select.value].frames.length - 1) position = FIRST;
  playing = !playing;
  draw();
};
reset(!reduce.matches);
