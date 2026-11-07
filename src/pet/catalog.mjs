/**
 * Dinosaurio animation metadata. Pixel files live in ./sprites/dinosaurio.
 * Agent state is not the same thing as a visual behavior: working is the only
 * clip that may show the computer, and it is not in the rest pool.
 *
 * To add an animation, see docs/DINOSAURIO.md.
 */

export const FRAME_WIDTH = 208;
export const FRAME_HEIGHT = 109;
export const DESKTOP_SCALE = 1;
export const HEADER_MARK_WIDTH = 44;

export function headerMarkBox(frameWidth = FRAME_WIDTH, frameHeight = FRAME_HEIGHT) {
  const width = HEADER_MARK_WIDTH;
  const height = (width * frameHeight) / frameWidth;
  return { width, height, scale: width / frameWidth };
}

/** @typedef {{ file: string, ms: number }} PetFrame */
/** @typedef {{ loop: boolean, frames: PetFrame[] }} PetClip */

/** @type {(file: string, ms: number) => PetFrame} */
const frame = (file, ms) => ({ file, ms });
/** @type {(name: string, count: number, ms: number) => PetFrame[]} */
const sequence = (name, count, ms) => Array.from({ length: count }, (_, index) => frame(`${name}-${index + 1}.png`, ms));

export const CLIPS = {
  idle: {
    loop: true,
    frames: sequence("idle", 9, 280),
  },
  working: {
    loop: true,
    frames: [
      frame("work-1.png", 520),
      frame("work-2.png", 280),
      frame("work-1.png", 480),
      frame("work-2.png", 240),
    ],
  },
  waiting: {
    loop: true,
    frames: [frame("wait-1.png", 800)],
  },
  completed: {
    loop: false,
    frames: [frame("done-1.png", 640)],
  },
  error: {
    loop: true,
    frames: [frame("error-1.png", 480)],
  },
  walk: {
    loop: false,
    frames: [...sequence("walk", 3, 140), ...sequence("walk", 3, 140)],
  },
  stretch: {
    loop: false,
    frames: [
      frame("stretch-1.png", 280),
      frame("stretch-2.png", 460),
    ],
  },
  groom: {
    loop: false,
    frames: sequence("groom", 4, 240),
  },
  sleep: {
    loop: true,
    frames: sequence("sleep", 4, 720),
  },
  look: {
    loop: false,
    frames: sequence("look", 5, 260),
  },
  run: {
    loop: false,
    frames: sequence("run", 4, 110),
  },
  jump: {
    loop: false,
    frames: sequence("jump", 3, 160),
  },
  lie: {
    loop: false,
    frames: sequence("lie", 3, 360),
  },
  interact: {
    loop: false,
    frames: sequence("interact", 4, 220),
  },
  think: {
    loop: false,
    frames: [frame("think-1.png", 700)],
  },
  emote: {
    loop: false,
    frames: sequence("emote", 4, 180),
  },
};

export const AGENT_STATES = ["idle", "working", "waiting", "completed", "error"];

/** Behaviors that may play only while the agent is not working or waiting. */
export const REST_BEHAVIORS = ["idle", "groom", "stretch", "walk", "sleep", "look"];

/** @param {string} agent */
export function clipForAgent(agent) {
  if (agent === "working" || agent === "waiting" || agent === "completed" || agent === "error") return agent;
  return "idle";
}
