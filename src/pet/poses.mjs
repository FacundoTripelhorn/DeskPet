/**
 * The pose names of the drawings the app plays: a frame's file is `<pose>-<number>.png`
 * (docs/DINOSAURIO.md). Both the catalog and the scene tables name their drawings with these.
 */
export const Pose = Object.freeze({
  ALERT: "alert",
  ARCHIVE: "archive",
  ASIDE: "aside",
  BED: "bed",
  BLINK: "blink",
  CABLE: "cable",
  COMPLETED: "completed",
  CONNECTING: "connecting",
  HEAD: "head",
  HELLO: "hello",
  HOURGLASS: "hourglass",
  IDLE: "idle",
  INSPECT: "inspect",
  KEY: "key",
  KNEAD: "knead",
  LAPTOP: "laptop",
  LOOK: "look",
  MEAL: "meal",
  NAP: "nap",
  RUG: "rug",
  SEARCH: "search",
  SPRINT: "sprint",
  STOP: "stop",
  THINK: "think",
  WAITING: "waiting",
  WALK: "walk",
  WASH: "wash",
  YARN: "yarn",
  YARN_IN: "yarn-in",
  YARN_OUT: "yarn-out",
  YAWN: "yawn",
});

/** The frame name of a pose's numbered frame, such as `nap-1`. */
export function poseName(
  /** @type {string} */ pose,
  /** @type {number} */ number,
) {
  return `${pose}-${number}`;
}
