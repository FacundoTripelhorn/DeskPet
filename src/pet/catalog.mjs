import { ArchiveTime, CableTime, SearchTime, SprintTime } from "./scene-timing.mjs";
import { scenes } from "./scenes.mjs";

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

/** How long each walking pose is held, in milliseconds. */
export const Pace = Object.freeze({ STEP: 180, CONTACT: 200 });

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

/** A scene can hold the same drawing for different durations on each visit.
 * @param {string} pose
 * @param {Array<[number, number]>} timings Pairs of drawing number and duration in ms.
 */
function sequence(pose, timings) {
  return timings.map(([number, ms]) => frame(pose, number, ms));
}

/** Where a looping scene starts again, and the drawing reduced motion holds. */
const SceneIndex = Object.freeze({
  CONNECTING_STILL: 5, COMPLETED_STILL: 5, STALLED_LOOP: 13, STALLED_STILL: 1, ERROR_STILL: 1,
  HELLO_STILL: 2, THINK_STILL: 2, INSPECT_STILL: 2, KEY_STILL: 3, STOP_STILL: 3,
  WAITING_LOOP: 12, WAITING_STILL: 2, SLEEP_LOOP: 9, NOT_FOUND_STILL: 12, WORKING_LOOP: 6, WORKING_STILL: 6,
  /** The retrieved card. */
  HISTORY_STILL: 7,
  /** The search after the jump; he has found the folder. */
  FOLDER_LOOP: 17, FOLDER_STILL: 45,
  /** The reaction after the break; the cable has already snapped. */
  DISCONNECTED_LOOP: 15, DISCONNECTED_STILL: 20,
});

/** @type {Record<string, PetClip>} */
export const CLIPS = {
  [RestClip.REST]: { loop: true, frames: scenes.REST },
  [PetAnimation.ATTENTIVE]: { loop: true, frames: scenes.ATTENTIVE },
  // A saved conversation opens. The last drawing holds the retrieved card.
  [PetAnimation.HISTORY]: {
    loop: false,
    still: SceneIndex.HISTORY_STILL,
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
  // He sees the box, jumps in, then searches and peeks out with a folder for as long as it lasts.
  [PetAnimation.FOLDER]: {
    loop: true,
    loopFrom: SceneIndex.FOLDER_LOOP,
    still: SceneIndex.FOLDER_STILL,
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
  [PetAnimation.DISCONNECTED]: {
    loop: true,
    loopFrom: SceneIndex.DISCONNECTED_LOOP,
    still: SceneIndex.DISCONNECTED_STILL,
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
  [PetAnimation.CONNECTING]: { loop: true, still: SceneIndex.CONNECTING_STILL, frames: scenes.CONNECTING },
  // He opens the laptop once, then types for as long as the turn runs.
  [PetAnimation.WORKING]: {
    loop: true,
    loopFrom: SceneIndex.WORKING_LOOP,
    still: SceneIndex.WORKING_STILL,
    frames: scenes.WORKING,
  },
  // A silent meow, then he listens: only the live badge shows the exclamation mark.
  [PetAnimation.WAITING]: {
    loop: true,
    loopFrom: SceneIndex.WAITING_LOOP,
    still: SceneIndex.WAITING_STILL,
    frames: scenes.WAITING,
  },
  [PetAnimation.COMPLETED]: { loop: false, still: SceneIndex.COMPLETED_STILL, frames: scenes.COMPLETED },
  [PetAnimation.STALLED]: {
    loop: true,
    loopFrom: SceneIndex.STALLED_LOOP,
    still: SceneIndex.STALLED_STILL,
    frames: scenes.STALLED,
  },
  [PetAnimation.ERROR]: { loop: true, still: SceneIndex.ERROR_STILL, frames: scenes.ERROR },
  [RestClip.KNEAD]: { loop: false, frames: scenes.KNEAD },
  [RestClip.YAWN]: { loop: false, frames: scenes.YAWN },
  [RestClip.GROOM]: { loop: false, frames: scenes.GROOM },
  [RestClip.PLAY]: { loop: false, frames: scenes.PLAY },
  [RestClip.EAT]: { loop: false, frames: scenes.EAT },
  [RestClip.STRETCH]: { loop: false, frames: scenes.STRETCH },
  // He lies down, then sleeps for several breaths (IdlePacing), then wakes and rests again.
  [RestClip.SLEEP]: { loop: true, loopFrom: SceneIndex.SLEEP_LOOP, frames: scenes.SLEEP },
  [RestClip.WAKE]: { loop: false, frames: scenes.WAKE },
  [Accent.CONTENT]: { loop: false, frames: scenes.CONTENT },
  [Accent.TILT]: { loop: false, frames: scenes.TILT },
  [Accent.GLANCE]: { loop: false, frames: scenes.GLANCE },
  [Accent.LOOK_UP]: { loop: false, frames: scenes.LOOK_UP },
  [Scene.HELLO]: { loop: false, still: SceneIndex.HELLO_STILL, frames: scenes.HELLO },
  [Scene.THINK]: { loop: false, still: SceneIndex.THINK_STILL, frames: scenes.THINK },
  [Scene.INSPECT]: { loop: false, still: SceneIndex.INSPECT_STILL, frames: scenes.INSPECT },
  [Scene.KEY]: { loop: false, still: SceneIndex.KEY_STILL, frames: scenes.KEY },
  [Scene.STOP]: { loop: false, still: SceneIndex.STOP_STILL, frames: scenes.STOP },
  [Scene.NOT_FOUND]: { loop: false, still: SceneIndex.NOT_FOUND_STILL, frames: scenes.NOT_FOUND },
  [Scene.CLOSE]: { loop: false, frames: scenes.CLOSE },
};

/** What he may do after a long rest, each with its weight; never the same twice in a row. */
export const REST_BEHAVIORS = [
  { clip: RestClip.GROOM, weight: 0.20 },
  { clip: RestClip.PLAY, weight: 0.13 },
  { clip: RestClip.EAT, weight: 0.08 },
  { clip: RestClip.KNEAD, weight: 0.12 },
  { clip: RestClip.YAWN, weight: 0.08 },
  { clip: RestClip.STRETCH, weight: 0.14 },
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

/** Below this device pixel ratio the 1× art is drawn, from it the 2× (docs/interface.md 7.1). */
export const RETINA_FROM_RATIO = 1.5;

/** The file suffix of the density to draw at a device pixel ratio: "" for 1×, the retina suffix for 2×. */
export function densitySuffix(/** @type {number} */ ratio) {
  return ratio < RETINA_FROM_RATIO ? "" : RETINA_SUFFIX;
}

/** The 2× file of a frame. */
export function retinaFile(/** @type {string} */ file) {
  return file.replace(/\.png$/, `${RETINA_SUFFIX}.png`);
}
