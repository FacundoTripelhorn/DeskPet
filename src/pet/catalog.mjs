import { ArchiveTime, CableTime, SearchTime, SprintTime } from "./scene-timing.mjs";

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
  HISTORY: "history",
  /** Idle with nothing open: a short walk along the bottom of the screen (src/desktop/pet-walk.mjs). */
  WALKING: "walking",
  RUNNING: "running",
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

/** @typedef {typeof PetAnimation.WALKING | typeof PetAnimation.RUNNING} Gait */

/** @param {string} name */
export function isGait(name) {
  return name === PetAnimation.WALKING || name === PetAnimation.RUNNING;
}

/** Which way he walks. The walk frames face right; walking left mirrors them. */
export const Facing = Object.freeze({ LEFT: "left", RIGHT: "right" });

/** @typedef {typeof Facing[keyof typeof Facing]} FacingValue */

/** Clips that only play while he rests, between long stretches of the resting pose. */
export const RestClip = Object.freeze({ REST: "rest", KNEAD: "knead", YAWN: "yawn", GROOM: "groom", PLAY: "play", EAT: "eat", STRETCH: "stretch", SLEEP: "sleep", WAKE: "wake" });

/** Small sitting gestures now and then while he is attentive (docs/interface.md 7.2). */
export const Accent = Object.freeze({ CONTENT: "content", TILT: "tilt", GLANCE: "glance", LOOK_UP: "look-up" });

/** @typedef {{ file: string, ms: number }} PetFrame */
/** @typedef {{ loop: boolean, loopFrom?: number, still?: number, frames: PetFrame[] }} PetClip */

/** One-shot presentations independent of the provider state. */
export const Scene = Object.freeze({
  HELLO: "hello", THINK: "think", INSPECT: "inspect", KEY: "key", STOP: "stop", NOT_FOUND: "not-found", CLOSE: "close",
});

/** The approved art's pose names: a frame's file is `<pose>-<number>.png`. */
export const Pose = Object.freeze({
  REST: "rest", IDLE: "idle", LOOK: "look", BLINK: "blink", CONNECT: "connect", SEARCH: "search", WORK: "work", MEOW: "meow",
  ARCHIVE: "archive", WALK: "walk", SPRINT: "sprint", DONE: "done", STALLED: "stalled", CABLE: "cable", WARNING: "warning", GROOM: "groom", PLAY: "play", EAT: "eat",
  STRETCH: "stretch", LIE: "lie", SLEEP: "sleep",
});

/** How long each pose is held, in milliseconds. Idle pacing tunes these. */
export const Pace = Object.freeze({
  BLINK: 160, REST_HOLD: 2600, REST_HOLD_LONG: 3200, LOOK_HOLD: 2400, LOOK_HOLD_LONG: 3000, LISTEN_HOLD: 2200,
  CONNECT_STEP: 400, CONNECT_FULL: 600,
  TYPE: 220, MEOW: 450, MEOW_HOLD: 650, DONE_STEP: 350,
  STALL_REST: 1800, STALL_PERK: 600, STALL_BAT: 250, STALL_ROCK: 350, STALL_SETTLE: 700,
  WARNING_BOB: 450,
  WATCH: 530, REACH: 230, SWAT: 140, FOLLOW: 440, BITE: 360, LICK: 540, DRINK: 480,
  GROOM_STEP: 240, STRETCH_STEP: 280, LIE_STEP: 360, SLEEP_STEP: 900, WAKE_STEP: 420,
  ACCENT_HOLD: 1500, CONTENT_HOLD: 1900, STEP: 180, CONTACT: 200,
});

/**
 * How often he does something while idle. Each range is drawn again every time, so nothing
 * repeats on a beat: he rests for a long while before a short activity or a nap, a nap lasts
 * several breaths, and he sits still between small gestures.
 */
export const IdlePacing = Object.freeze({
  REST_DWELL: Object.freeze({ min: 45_000, max: 120_000 }),
  WAKE_STRETCH_CHANCE: 0.35,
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

/** A scene can hold the same drawing for different durations on each visit.
 * @param {string} pose
 * @param {Array<[number, number]>} timings Pairs of drawing number and duration in ms.
 */
function sequence(pose, timings) {
  return timings.map(([number, ms]) => frame(pose, number, ms));
}

const LOOK = frame(Pose.LOOK, 1, Pace.LOOK_HOLD);
const BLINK = frame(Pose.BLINK, 1, Pace.BLINK);
const NEEDS_FRAMES = [frame(Pose.MEOW, 1, Pace.MEOW), frame(Pose.IDLE, 1, Pace.MEOW_HOLD)];
const MEOWS = [...NEEDS_FRAMES, ...NEEDS_FRAMES];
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
  // A saved conversation opens. The last drawing holds the retrieved card.
  [PetAnimation.HISTORY]: {
    loop: false,
    still: 7,
    frames: sequence(Pose.ARCHIVE, [
      [1, ArchiveTime.OPEN_DRAWER], [2, ArchiveTime.FIND_CARD], [3, ArchiveTime.LIFT_CARD],
      [4, ArchiveTime.TURN_CARD], [5, ArchiveTime.CHECK_CARD], [6, ArchiveTime.PULL_CARD],
      [7, ArchiveTime.PRESENT_CARD], [8, ArchiveTime.HOLD_CARD],
    ]),
  },
  // The walk frames face right; walking left mirrors them (src/renderer/Dinosaurio.tsx).
  [PetAnimation.WALKING]: {
    loop: true,
    frames: sequence(Pose.WALK, [
      [1, Pace.CONTACT], [2, Pace.STEP], [3, Pace.STEP],
      [5, Pace.CONTACT], [6, Pace.STEP], [4, Pace.STEP],
    ]),
  },
  [PetAnimation.RUNNING]: {
    loop: true,
    frames: sequence(Pose.SPRINT, [
      [1, SprintTime.STRIDE], [2, SprintTime.STRIDE], [3, SprintTime.STRIDE],
      [4, SprintTime.BOUND], [5, SprintTime.LAND], [6, SprintTime.LAND],
      [7, SprintTime.STRIDE], [8, SprintTime.STRIDE], [9, SprintTime.STRIDE],
      [10, SprintTime.LAND], [11, SprintTime.STRIDE], [12, SprintTime.STRIDE],
    ]),
  },
  [PetAnimation.CONNECTING]: {
    loop: true,
    frames: [...run(Pose.CONNECT, 2, Pace.CONNECT_STEP), frame(Pose.CONNECT, 3, Pace.CONNECT_FULL)],
  },
  // He sees the box, jumps in, then searches and peeks out with a folder for as long as it lasts.
  [PetAnimation.FOLDER]: {
    loop: true,
    loopFrom: 17,
    still: 45, // He has found the folder.
    frames: sequence(Pose.SEARCH, [
      [1, SearchTime.NOTICE], [2, SearchTime.CROUCH], [3, SearchTime.READY],
      [4, SearchTime.LIFT], [5, SearchTime.JUMP], [6, SearchTime.JUMP],
      [7, SearchTime.JUMP], [8, SearchTime.JUMP], [9, SearchTime.JUMP],
      [10, SearchTime.JUMP], [11, SearchTime.JUMP], [12, SearchTime.DROP],
      [13, SearchTime.LIFT], [14, SearchTime.LIFT], [15, SearchTime.TURN],
      [16, SearchTime.READY], [17, SearchTime.REACH], [18, SearchTime.LOOK],
      [19, SearchTime.REACH], [20, SearchTime.INSPECT], [21, SearchTime.TURN],
      [22, SearchTime.DIG], [23, SearchTime.PEEK], [22, SearchTime.SHIFT],
      [24, SearchTime.REACH], [25, SearchTime.RUMMAGE], [24, SearchTime.SHIFT],
      [19, SearchTime.TURN], [26, SearchTime.CHECK], [19, SearchTime.TURN],
      [18, SearchTime.SHIFT], [27, SearchTime.PULL], [28, SearchTime.RAISE],
      [29, SearchTime.TURN], [30, SearchTime.TURN], [31, SearchTime.PULL],
      [30, SearchTime.ADJUST], [31, SearchTime.RAISE], [30, SearchTime.SHIFT],
      [29, SearchTime.TURN_BACK], [32, SearchTime.REACH], [33, SearchTime.DISCOVER],
      [34, SearchTime.EXTRACT], [35, SearchTime.TURN], [36, SearchTime.TURN_HEAD],
      [37, SearchTime.SHOW_FOLDER], [36, SearchTime.TURN_HEAD], [35, SearchTime.TURN],
      [34, SearchTime.CROUCH], [33, SearchTime.REACH],
    ]),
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
    loopFrom: 15,
    still: 20, // The cable has already snapped.
    frames: sequence(Pose.CABLE, [
      [1, CableTime.NOTICE], [2, CableTime.LEAN], [3, CableTime.GRAB],
      [4, CableTime.TUG], [5, CableTime.RELEASE], [4, CableTime.PULL],
      [6, CableTime.LEAN], [7, CableTime.TENSE], [8, CableTime.PULL],
      [9, CableTime.SHAKE], [10, CableTime.BITE], [11, CableTime.PULL],
      [12, CableTime.SNAP], [13, CableTime.SNAP], [14, CableTime.SPARK],
      [15, CableTime.RECOIL], [16, CableTime.INSPECT], [15, CableTime.RELEASE],
      [17, CableTime.STARTLE], [18, CableTime.BLINK], [19, CableTime.WATCH],
      [18, CableTime.SNAP], [20, CableTime.PAUSE], [18, CableTime.PULL],
      [19, CableTime.SETTLE], [18, CableTime.RELEASE],
    ]),
  },
  [PetAnimation.ERROR]: {
    loop: true,
    frames: run(Pose.WARNING, 2, Pace.WARNING_BOB),
  },
  [RestClip.GROOM]: {
    loop: false,
    frames: run(Pose.GROOM, 4, Pace.GROOM_STEP),
  },
  [RestClip.PLAY]: {
    loop: false,
    frames: sequence(Pose.PLAY, [[1, Pace.WATCH], [2, Pace.REACH], [3, Pace.SWAT], [4, Pace.FOLLOW]]),
  },
  [RestClip.EAT]: {
    loop: false,
    frames: sequence(Pose.EAT, [
      [1, Pace.BITE], [2, Pace.BITE], [1, Pace.BITE], [2, Pace.BITE], [3, Pace.LICK], [4, Pace.DRINK], [3, Pace.LICK],
    ]),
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
  { clip: RestClip.GROOM, weight: 0.32 },
  { clip: RestClip.PLAY, weight: 0.13 },
  { clip: RestClip.EAT, weight: 0.08 },
  { clip: RestClip.STRETCH, weight: 0.22 },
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
  PetAnimation.ATTENTIVE, ...ACCENTS.map((accent) => accent.clip), PetAnimation.WALKING, PetAnimation.RUNNING,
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
