/**
 * Dinosaurio animation metadata. Pixel files live in ./sprites/dinosaurio.
 * Agent state is not the same thing as a visual behavior: working is the only
 * clip that may show the computer, and it is not in the rest pool.
 *
 * To add an animation, see docs/DINOSAURIO.md.
 */

export const FRAME_WIDTH = 296;
export const FRAME_HEIGHT = 199;
export const DESKTOP_SCALE = 1;

const frame = (file, ms) => ({ file, ms });

export const CLIPS = {
  idle: {
    loop: true,
    frames: [
      frame("idle-sit.png", 720),
      frame("idle-breath.png", 480),
      frame("idle-sit.png", 360),
      frame("idle-blink.png", 120),
      frame("idle-sit.png", 520),
      frame("idle-ear.png", 160),
      frame("idle-sit.png", 400),
      frame("idle-tail-a.png", 280),
      frame("idle-tail-b.png", 280),
      frame("idle-sit.png", 640),
    ],
  },
  working: {
    loop: true,
    frames: [
      frame("work-look.png", 560),
      frame("work-type.png", 320),
      frame("work-look.png", 480),
      frame("work-blink.png", 140),
    ],
  },
  waiting: {
    loop: true,
    frames: [
      frame("wait-up.png", 680),
      frame("wait-blink.png", 140),
      frame("wait-glance.png", 420),
      frame("wait-up.png", 640),
    ],
  },
  completed: {
    loop: false,
    frames: [
      frame("done-rise.png", 180),
      frame("done-high.png", 260),
      frame("done-settle.png", 280),
    ],
  },
  error: {
    loop: true,
    frames: [
      frame("err-flat.png", 420),
      frame("err-squint.png", 280),
      frame("err-flick.png", 240),
      frame("err-aside.png", 360),
    ],
  },
  walk: {
    loop: false,
    frames: [
      frame("walk-1.png", 150),
      frame("walk-2.png", 150),
      frame("walk-3.png", 150),
      frame("walk-4.png", 150),
      frame("walk-1.png", 150),
      frame("walk-2.png", 150),
      frame("walk-3.png", 150),
      frame("walk-4.png", 150),
    ],
  },
  stretch: {
    loop: false,
    frames: [
      frame("stretch-1.png", 240),
      frame("stretch-2.png", 420),
      frame("stretch-3.png", 280),
    ],
  },
  groom: {
    loop: false,
    frames: [
      frame("groom-1.png", 260),
      frame("groom-2.png", 220),
      frame("groom-3.png", 280),
      frame("groom-2.png", 200),
    ],
  },
  sleep: {
    loop: true,
    frames: [
      frame("sleep-1.png", 860),
      frame("sleep-2.png", 860),
    ],
  },
};

export const AGENT_STATES = ["idle", "working", "waiting", "completed", "error"];

/** Behaviors that may play only while the agent is not working or waiting. */
export const REST_BEHAVIORS = ["idle", "groom", "stretch", "walk", "sleep"];

export function clipForAgent(agent) {
  if (agent === "working" || agent === "waiting" || agent === "completed" || agent === "error") return agent;
  return "idle";
}
