/** Candidate sequences for visual review. The shipping catalog never imports these. */
import { Accent, CLIPS, PetAnimation, RestClip, Scene } from "./catalog.mjs";
import { scenes } from "./scenes.mjs";

const CONNECTING_STILL = 5;
const COMPLETED_STILL = 5;
const STALLED_LOOP = 13;
const STALLED_STILL = 1;
const ERROR_STILL = 1;
const HELLO_STILL = 2;
const THINK_STILL = 2;
const INSPECT_STILL = 2;
const KEY_STILL = 3;
const STOP_STILL = 3;
const WAITING_LOOP = 12;
const WAITING_STILL = 2;
const SLEEP_LOOP = 9;
const NOT_FOUND_STILL = 12;
const WORKING_LOOP = 6;
const WORKING_STILL = 6;

/** @type {Record<string, import("./catalog.mjs").PetClip>} */
export const REVIEW_CLIPS = {
  ...CLIPS,
  [PetAnimation.ATTENTIVE]: { loop: true, frames: scenes.ATTENTIVE },
  [Accent.CONTENT]: { loop: false, frames: scenes.CONTENT },
  [Accent.TILT]: { loop: false, frames: scenes.TILT },
  [Accent.GLANCE]: { loop: false, frames: scenes.GLANCE },
  [Accent.LOOK_UP]: { loop: false, frames: scenes.LOOK_UP },
  [RestClip.GROOM]: { loop: false, frames: scenes.GROOM },
  [PetAnimation.CONNECTING]: { loop: true, still: CONNECTING_STILL, frames: scenes.CONNECTING },
  [PetAnimation.COMPLETED]: { loop: false, still: COMPLETED_STILL, frames: scenes.COMPLETED },
  [PetAnimation.STALLED]: {
    loop: true,
    loopFrom: STALLED_LOOP,
    still: STALLED_STILL,
    frames: scenes.STALLED,
  },
  [PetAnimation.ERROR]: { loop: true, still: ERROR_STILL, frames: scenes.ERROR },
  [RestClip.KNEAD]: { loop: false, frames: scenes.KNEAD },
  [RestClip.YAWN]: { loop: false, frames: scenes.YAWN },
  [Scene.HELLO]: { loop: false, still: HELLO_STILL, frames: scenes.HELLO },
  [Scene.THINK]: { loop: false, still: THINK_STILL, frames: scenes.THINK },
  [Scene.INSPECT]: { loop: false, still: INSPECT_STILL, frames: scenes.INSPECT },
  [Scene.KEY]: { loop: false, still: KEY_STILL, frames: scenes.KEY },
  [Scene.STOP]: { loop: false, still: STOP_STILL, frames: scenes.STOP },
  [PetAnimation.WAITING]: {
    loop: true,
    loopFrom: WAITING_LOOP,
    still: WAITING_STILL,
    frames: scenes.WAITING,
  },
  [RestClip.EAT]: { loop: false, frames: scenes.EAT },
  [RestClip.REST]: { loop: true, frames: scenes.REST },
  [RestClip.SLEEP]: {
    loop: true,
    loopFrom: SLEEP_LOOP,
    frames: scenes.SLEEP,
  },
  [RestClip.WAKE]: { loop: false, frames: scenes.WAKE },
  [Scene.NOT_FOUND]: { loop: false, still: NOT_FOUND_STILL, frames: scenes.NOT_FOUND },
  [RestClip.STRETCH]: { loop: false, frames: scenes.STRETCH },
  [PetAnimation.WORKING]: {
    loop: true,
    loopFrom: WORKING_LOOP,
    still: WORKING_STILL,
    frames: scenes.WORKING,
  },
  [Scene.CLOSE]: { loop: false, frames: scenes.CLOSE },
  [RestClip.PLAY]: { loop: false, frames: scenes.PLAY },
};

/** What he may do after a long rest, each with its weight; never the same twice in a row. */
export const REVIEW_BEHAVIORS = [
  { clip: RestClip.GROOM, weight: 0.20 },
  { clip: RestClip.PLAY, weight: 0.13 },
  { clip: RestClip.EAT, weight: 0.08 },
  { clip: RestClip.KNEAD, weight: 0.12 },
  { clip: RestClip.YAWN, weight: 0.08 },
  { clip: RestClip.STRETCH, weight: 0.14 },
  { clip: RestClip.SLEEP, weight: 0.25 },
];
