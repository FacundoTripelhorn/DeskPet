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
  /** Idle with nothing open: a short walk along the bottom of the screen (src/desktop/pet-walk.mjs). */
  WALKING: "walking",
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

/** Which way he walks. The walk frames face right; walking left mirrors them. */
export const Facing = Object.freeze({ LEFT: "left", RIGHT: "right" });

/** @typedef {typeof Facing[keyof typeof Facing]} FacingValue */

/** Clips that only play while he rests, between long stretches of the resting pose. */
export const RestClip = Object.freeze({ REST: "rest", GROOM: "groom", STRETCH: "stretch", SLEEP: "sleep", WAKE: "wake" });

/** Small sitting gestures now and then while he is attentive (docs/interface.md 7.2). */
export const Accent = Object.freeze({ CONTENT: "content", TILT: "tilt", GLANCE: "glance", LOOK_UP: "look-up" });

/** @typedef {{ file: string, ms: number }} PetFrame */
/** @typedef {{ loop: boolean, loopFrom?: number, frames: PetFrame[] }} PetClip */

/** The approved art's pose names: a frame's file is `<pose>-<number>.png`. */
export const Pose = Object.freeze({
  REST: "rest", IDLE: "idle", LOOK: "look", BLINK: "blink", CONNECT: "connect", BOX: "box", WORK: "work", NEEDS: "needs",
  WALK: "walk", DONE: "done", STALLED: "stalled", UNPLUGGED: "unplugged", WARNING: "warning", GROOM: "groom",
  STRETCH: "stretch", LIE: "lie", SLEEP: "sleep",
});

/** How long each pose is held, in milliseconds. Idle pacing tunes these. */
export const Pace = Object.freeze({
  BLINK: 160, REST_HOLD: 2600, REST_HOLD_LONG: 3200, LOOK_HOLD: 2400, LOOK_HOLD_LONG: 3000, LISTEN_HOLD: 2200,
  CONNECT_STEP: 400, CONNECT_FULL: 600,
  BOX_SEE: 800, BOX_CROUCH: 350, BOX_JUMP: 300, BOX_SEARCH: 180, BOX_PEEK: 1300, BOX_DUCK: 300,
  TYPE: 220, MEOW: 450, MEOW_HOLD: 650, DONE_STEP: 350,
  STALL_REST: 1800, STALL_PERK: 600, STALL_BAT: 250, STALL_ROCK: 350, STALL_SETTLE: 700,
  SPARK: 150, SPARK_PAUSE: 500, SPARK_FLICK: 120, SPARK_HOLD: 900, WARNING_BOB: 450,
  GROOM_STEP: 240, STRETCH_STEP: 280, LIE_STEP: 360, SLEEP_STEP: 900, WAKE_STEP: 420,
  ACCENT_HOLD: 1500, CONTENT_HOLD: 1900, STEP: 420,
});

/**
 * How often he does something while idle. Each range is drawn again every time, so nothing
 * repeats on a beat: he rests for a long while before grooming, stretching or a nap, a nap lasts
 * several breaths, and he sits still between small gestures.
 */
export const IdlePacing = Object.freeze({
  REST_DWELL: Object.freeze({ min: 45_000, max: 120_000 }),
  SLEEP_LOOPS: Object.freeze({ min: 6, max: 12 }),
  ACCENT_GAP: Object.freeze({ min: 8_000, max: 20_000 }),
});

/** The frame name of a pose's numbered frame, such as `rest-1`. */
export function poseName(/** @type {string} */ pose, /** @type {number} */ number) {
  return `${pose}-${number}`;
}

/** @type {(pose: string, number: number, ms: number) => PetFrame} */
const frame = (pose, number, ms) => ({ file: `${poseName(pose, number)}.png`, ms });
/** @type {(pose: string, count: number, ms: number) => PetFrame[]} */
const run = (pose, count, ms) => Array.from({ length: count }, (_, index) => frame(pose, index + 1, ms));

const LOOK = frame(Pose.LOOK, 1, Pace.LOOK_HOLD);
const BLINK = frame(Pose.BLINK, 1, Pace.BLINK);
const NEEDS_FRAMES = [frame(Pose.NEEDS, 1, Pace.MEOW), frame(Pose.NEEDS, 2, Pace.MEOW_HOLD)];
const MEOWS = [...NEEDS_FRAMES, ...NEEDS_FRAMES];
const BOX_INTRO = [frame(Pose.BOX, 1, Pace.BOX_SEE), frame(Pose.BOX, 2, Pace.BOX_CROUCH), frame(Pose.BOX, 3, Pace.BOX_JUMP)];
const SEARCH_FRAMES = [frame(Pose.BOX, 4, Pace.BOX_SEARCH), frame(Pose.BOX, 5, Pace.BOX_SEARCH)];
const DONE_FRAMES = [...run(Pose.DONE, 3, Pace.DONE_STEP), frame(Pose.DONE, 2, Pace.DONE_STEP)];
const LYING_DOWN = [frame(Pose.LIE, 3, Pace.LIE_STEP), frame(Pose.LIE, 4, Pace.LIE_STEP)];
const STALL_BAT = [frame(Pose.STALLED, 3, Pace.STALL_BAT), frame(Pose.STALLED, 4, Pace.STALL_BAT)];

/** @type {Record<string, PetClip>} */
export const CLIPS = {
  [RestClip.REST]: {
    loop: true,
    frames: [
      frame(Pose.REST, 1, Pace.REST_HOLD), frame(Pose.REST, 2, Pace.BLINK),
      frame(Pose.REST, 1, Pace.REST_HOLD_LONG), frame(Pose.REST, 2, Pace.BLINK),
    ],
  },
  [PetAnimation.ATTENTIVE]: {
    loop: true,
    frames: [LOOK, BLINK, frame(Pose.LOOK, 1, Pace.LOOK_HOLD_LONG), BLINK],
  },
  // The walk frames face right; walking left mirrors them (src/renderer/Dinosaurio.tsx).
  [PetAnimation.WALKING]: {
    loop: true,
    frames: run(Pose.WALK, 4, Pace.STEP),
  },
  [PetAnimation.CONNECTING]: {
    loop: true,
    frames: [...run(Pose.CONNECT, 2, Pace.CONNECT_STEP), frame(Pose.CONNECT, 3, Pace.CONNECT_FULL)],
  },
  // He sees the box, jumps in, then searches and peeks out with a folder for as long as it lasts.
  [PetAnimation.FOLDER]: {
    loop: true,
    loopFrom: BOX_INTRO.length,
    frames: [
      ...BOX_INTRO, ...SEARCH_FRAMES, ...SEARCH_FRAMES, ...SEARCH_FRAMES,
      frame(Pose.BOX, 6, Pace.BOX_PEEK), frame(Pose.BOX, 7, Pace.BOX_DUCK),
    ],
  },
  [PetAnimation.WORKING]: {
    loop: true,
    frames: run(Pose.WORK, 4, Pace.TYPE),
  },
  // A silent meow, twice, then he listens: the meow is not a loop.
  [PetAnimation.WAITING]: {
    loop: true,
    loopFrom: MEOWS.length,
    frames: [...MEOWS, frame(Pose.LOOK, 1, Pace.LISTEN_HOLD), BLINK],
  },
  [PetAnimation.COMPLETED]: {
    loop: false,
    frames: [...DONE_FRAMES, ...DONE_FRAMES],
  },
  [PetAnimation.STALLED]: {
    loop: true,
    frames: [
      frame(Pose.STALLED, 1, Pace.STALL_REST), frame(Pose.STALLED, 2, Pace.STALL_PERK), ...STALL_BAT,
      frame(Pose.STALLED, 3, Pace.STALL_BAT), frame(Pose.STALLED, 4, Pace.STALL_ROCK), frame(Pose.STALLED, 2, Pace.STALL_SETTLE),
    ],
  },
  [PetAnimation.DISCONNECTED]: {
    loop: true,
    frames: [
      frame(Pose.UNPLUGGED, 1, Pace.SPARK), frame(Pose.UNPLUGGED, 2, Pace.SPARK_PAUSE),
      frame(Pose.UNPLUGGED, 1, Pace.SPARK_FLICK), frame(Pose.UNPLUGGED, 2, Pace.SPARK_HOLD),
    ],
  },
  [PetAnimation.ERROR]: {
    loop: true,
    frames: run(Pose.WARNING, 2, Pace.WARNING_BOB),
  },
  [RestClip.GROOM]: {
    loop: false,
    frames: run(Pose.GROOM, 4, Pace.GROOM_STEP),
  },
  [RestClip.STRETCH]: {
    loop: false,
    frames: run(Pose.STRETCH, 4, Pace.STRETCH_STEP),
  },
  // He lies down, then sleeps for several breaths (IdlePacing), then wakes and rests again.
  [RestClip.SLEEP]: {
    loop: true,
    loopFrom: LYING_DOWN.length,
    frames: [...LYING_DOWN, ...run(Pose.SLEEP, 4, Pace.SLEEP_STEP)],
  },
  [RestClip.WAKE]: {
    loop: false,
    frames: [frame(Pose.LIE, 4, Pace.WAKE_STEP), frame(Pose.LIE, 3, Pace.WAKE_STEP)],
  },
  [Accent.CONTENT]: { loop: false, frames: [frame(Pose.IDLE, 2, Pace.CONTENT_HOLD)] },
  [Accent.TILT]: { loop: false, frames: [frame(Pose.IDLE, 3, Pace.ACCENT_HOLD)] },
  [Accent.GLANCE]: { loop: false, frames: [frame(Pose.IDLE, 4, Pace.ACCENT_HOLD)] },
  [Accent.LOOK_UP]: { loop: false, frames: [frame(Pose.IDLE, 5, Pace.ACCENT_HOLD)] },
};

/** What he may do after a long rest, each with its weight; never the same twice in a row. */
export const REST_BEHAVIORS = [
  { clip: RestClip.GROOM, weight: 0.45 },
  { clip: RestClip.STRETCH, weight: 0.3 },
  { clip: RestClip.SLEEP, weight: 0.25 },
];

/** His sitting gestures while attentive, each with its weight; never the same twice in a row. */
export const ACCENTS = [
  { clip: Accent.GLANCE, weight: 0.35 },
  { clip: Accent.TILT, weight: 0.25 },
  { clip: Accent.CONTENT, weight: 0.25 },
  { clip: Accent.LOOK_UP, weight: 0.15 },
];

/** Clips he shows while idle: the footprint the window's body box must cover. */
export const IDLE_CLIPS = [
  RestClip.REST, RestClip.WAKE, ...REST_BEHAVIORS.map((behavior) => behavior.clip),
  PetAnimation.ATTENTIVE, ...ACCENTS.map((accent) => accent.clip), PetAnimation.WALKING,
];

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
