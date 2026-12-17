/**
 * Dinosaurio animation metadata (docs/interface.md 7.2). Pixel files live in ./sprites/dinosaurio,
 * built from the approved art by scripts/build-dinosaurio.mjs: `<name>.png` at 1× and
 * `<name>@2x.png` at 2×. Agent state is not the same thing as a visual behaviour: only working
 * shows the laptop, and it is never a rest behaviour.
 *
 * To add an animation, see docs/DINOSAURIO.md. How long each pose lasts belongs to idle pacing.
 */

export const FRAME_WIDTH = 208;
export const FRAME_HEIGHT = 109;
export const DESKTOP_SCALE = 1;

/** What the desktop pet shows; the main process picks it from session events (src/app/pet-state.mjs). */
export const PetAnimation = Object.freeze({
  IDLE: "idle",
  /** Idle while the panel or a bubble is open: he sits and looks at you. */
  ATTENTIVE: "attentive",
  CONNECTING: "connecting",
  /** The folder picker is open: he searches a box for the folder. */
  FOLDER: "folder",
  WORKING: "working",
  WAITING: "waiting",
  COMPLETED: "completed",
  STALLED: "stalled",
  DISCONNECTED: "disconnected",
  ERROR: "error",
});
export const PET_ANIMATIONS = Object.values(PetAnimation);

/** Clips that only play while he rests, between loops of the resting pose. */
export const RestClip = Object.freeze({ REST: "rest", GROOM: "groom", STRETCH: "stretch", SLEEP: "sleep" });

/** @typedef {{ file: string, ms: number }} PetFrame */
/** @typedef {{ loop: boolean, loopFrom?: number, frames: PetFrame[] }} PetClip */

/** @type {(name: string, ms: number) => PetFrame} */
const frame = (name, ms) => ({ file: `${name}.png`, ms });
/** @type {(name: string, from: number, to: number, ms: number) => PetFrame[]} */
const run = (name, from, to, ms) => Array.from({ length: to - from + 1 }, (_, index) => frame(`${name}-${from + index}`, ms));

const BLINK_MS = 160;
const NEEDS_FRAMES = [frame("needs-1", 450), frame("needs-2", 650)];
const SEARCH_FRAMES = [frame("box-4", 180), frame("box-5", 180)];
const DONE_FRAMES = [frame("done-1", 350), frame("done-2", 350), frame("done-3", 350), frame("done-2", 350)];

/** @type {Record<string, PetClip>} */
export const CLIPS = {
  [RestClip.REST]: {
    loop: true,
    frames: [frame("rest-1", 2600), frame("rest-2", BLINK_MS), frame("rest-1", 3200), frame("rest-2", BLINK_MS)],
  },
  [PetAnimation.ATTENTIVE]: {
    loop: true,
    frames: [frame("look-1", 2400), frame("blink-1", BLINK_MS), frame("look-1", 3000), frame("blink-1", BLINK_MS)],
  },
  [PetAnimation.CONNECTING]: {
    loop: true,
    frames: [frame("connect-1", 400), frame("connect-2", 400), frame("connect-3", 600)],
  },
  // He sees the box, jumps in, then searches and peeks out with a folder for as long as it lasts.
  [PetAnimation.FOLDER]: {
    loop: true,
    loopFrom: 3,
    frames: [
      frame("box-1", 800), frame("box-2", 350), frame("box-3", 300),
      ...SEARCH_FRAMES, ...SEARCH_FRAMES, ...SEARCH_FRAMES,
      frame("box-6", 1300), frame("box-7", 300),
    ],
  },
  [PetAnimation.WORKING]: {
    loop: true,
    frames: run("work", 1, 4, 220),
  },
  // A silent meow, twice, then he listens: the meow is not a loop.
  [PetAnimation.WAITING]: {
    loop: true,
    loopFrom: 4,
    frames: [...NEEDS_FRAMES, ...NEEDS_FRAMES, frame("look-1", 2200), frame("blink-1", BLINK_MS)],
  },
  [PetAnimation.COMPLETED]: {
    loop: false,
    frames: [...DONE_FRAMES, ...DONE_FRAMES],
  },
  [PetAnimation.STALLED]: {
    loop: true,
    frames: [
      frame("stalled-1", 1800), frame("stalled-2", 600), frame("stalled-3", 250), frame("stalled-4", 250),
      frame("stalled-3", 250), frame("stalled-4", 350), frame("stalled-2", 700),
    ],
  },
  [PetAnimation.DISCONNECTED]: {
    loop: true,
    frames: [frame("unplugged-1", 150), frame("unplugged-2", 500), frame("unplugged-1", 120), frame("unplugged-2", 900)],
  },
  [PetAnimation.ERROR]: {
    loop: true,
    frames: [frame("warning-1", 450), frame("warning-2", 450)],
  },
  [RestClip.GROOM]: {
    loop: false,
    frames: run("groom", 1, 4, 240),
  },
  [RestClip.STRETCH]: {
    loop: false,
    frames: run("stretch", 1, 4, 280),
  },
  // He lies down, then sleeps; one sleep cycle, then back to resting.
  [RestClip.SLEEP]: {
    loop: true,
    loopFrom: 2,
    frames: [frame("lie-3", 360), frame("lie-4", 360), ...run("sleep", 1, 4, 720)],
  },
};

/** Rest behaviours, each with its chance of following a loop of the resting pose. */
export const REST_BEHAVIORS = [
  { clip: RestClip.REST, weight: 0.7 },
  { clip: RestClip.GROOM, weight: 0.12 },
  { clip: RestClip.STRETCH, weight: 0.1 },
  { clip: RestClip.SLEEP, weight: 0.08 },
];

/** Clips he shows while idle: the footprint the window's body box must cover. */
export const IDLE_CLIPS = [...REST_BEHAVIORS.map((behavior) => behavior.clip), PetAnimation.ATTENTIVE];

/** @param {string} agent */
export function clipForAgent(agent) {
  if (agent === PetAnimation.IDLE || !Object.hasOwn(CLIPS, agent)) return RestClip.REST;
  return agent;
}

/** The suffix of every 2× file, frames and portraits alike. */
export const RETINA_SUFFIX = "@2x";

/** The 2× file of a frame. */
export function retinaFile(/** @type {string} */ file) {
  return file.replace(/\.png$/, `${RETINA_SUFFIX}.png`);
}
