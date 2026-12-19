/** Per-drawing holds in milliseconds. Shared holds keep a repeated action at the same pace. */
export const ArchiveTime = Object.freeze({
  OPEN_DRAWER: 540,
  FIND_CARD: 240,
  LIFT_CARD: 210,
  TURN_CARD: 260,
  CHECK_CARD: 390,
  PULL_CARD: 200,
  PRESENT_CARD: 430,
  HOLD_CARD: 1050,
});

export const SprintTime = Object.freeze({
  STRIDE: 50,
  BOUND: 80,
  LAND: 60,
});

export const SearchTime = Object.freeze({
  NOTICE: 400,
  CROUCH: 130,
  READY: 220,
  LIFT: 100,
  JUMP: 50,
  DROP: 60,
  TURN: 140,
  REACH: 160,
  LOOK: 380,
  INSPECT: 230,
  DIG: 190,
  PEEK: 310,
  SHIFT: 120,
  CHECK: 240,
  PULL: 250,
  RAISE: 180,
  ADJUST: 110,
  TURN_BACK: 170,
  RUMMAGE: 200,
  DISCOVER: 360,
  EXTRACT: 210,
  TURN_HEAD: 150,
  SHOW_FOLDER: 1180,
});

export const CableTime = Object.freeze({
  NOTICE: 520,
  LEAN: 160,
  GRAB: 200,
  TUG: 130,
  RELEASE: 140,
  PULL: 100,
  TENSE: 120,
  SHAKE: 110,
  BITE: 150,
  SNAP: 80,
  SPARK: 90,
  RECOIL: 440,
  INSPECT: 500,
  STARTLE: 560,
  BLINK: 220,
  WATCH: 840,
  PAUSE: 280,
  SETTLE: 940,
});
