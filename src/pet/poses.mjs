/**
 * The pose names of the character sheet: a drawing's file is `<pose>-<number>.png` (docs/DINOSAURIO.md).
 * The catalog, the scene tables and the eye regions all name their drawings with these.
 */
export const Pose = Object.freeze({
  ALERT: "alert", ARCHIVE: "archive", ASIDE: "aside", BED: "bed", BLINK: "blink", BOX: "box", CABLE: "cable",
  COMPLETED: "completed", CONNECT: "connect", CONNECTING: "connecting", DONE: "done", EAT: "eat",
  ERROR: "error", GROOM: "groom", HEAD: "head", HELLO: "hello", HOURGLASS: "hourglass", IDLE: "idle",
  INSPECT: "inspect", JUMP: "jump", KEY: "key", KNEAD: "knead", LAPTOP: "laptop", LIE: "lie", LOOK: "look",
  MEAL: "meal", MEOW: "meow", NAP: "nap", NEEDS: "needs", PLAY: "play", REST: "rest", RUG: "rug", RUN: "run",
  SEARCH: "search", SLEEP: "sleep", SPRINT: "sprint", STALLED: "stalled", STOP: "stop", STRETCH: "stretch",
  THINK: "think", UNPLUGGED: "unplugged", WAITING: "waiting", WALK: "walk", WARNING: "warning", WASH: "wash",
  WORK: "work", YARN: "yarn", YARN_IN: "yarn-in", YARN_OUT: "yarn-out", YAWN: "yawn",
});

/** The frame name of a pose's numbered frame, such as `nap-1`. */
export function poseName(
  /** @type {string} */ pose,
  /** @type {number} */ number,
) {
  return `${pose}-${number}`;
}
