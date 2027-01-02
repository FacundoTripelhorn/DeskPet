import { Pose, poseName } from "./poses.mjs";

/** Holds in milliseconds shared across the character sheet. */
const T = Object.freeze({
  MS_40: 40, MS_50: 50, MS_60: 60, MS_70: 70, MS_80: 80, MS_90: 90,
  MS_100: 100, MS_110: 110, MS_120: 120, MS_130: 130, MS_140: 140, MS_150: 150,
  MS_160: 160, MS_170: 170, MS_180: 180, MS_190: 190, MS_200: 200, MS_210: 210,
  MS_220: 220, MS_230: 230, MS_240: 240, MS_250: 250, MS_260: 260, MS_270: 270,
  MS_280: 280, MS_290: 290, MS_300: 300, MS_310: 310, MS_320: 320, MS_330: 330,
  MS_340: 340, MS_350: 350, MS_360: 360, MS_370: 370, MS_380: 380, MS_390: 390,
  MS_400: 400, MS_420: 420, MS_430: 430, MS_440: 440, MS_450: 450, MS_460: 460,
  MS_470: 470, MS_480: 480, MS_490: 490, MS_500: 500, MS_510: 510, MS_520: 520,
  MS_530: 530, MS_540: 540, MS_550: 550, MS_560: 560, MS_570: 570, MS_580: 580,
  MS_610: 610, MS_620: 620, MS_630: 630, MS_640: 640, MS_650: 650, MS_670: 670,
  MS_680: 680, MS_700: 700, MS_720: 720, MS_740: 740, MS_760: 760, MS_780: 780,
  MS_800: 800, MS_820: 820, MS_830: 830, MS_840: 840, MS_850: 850, MS_880: 880,
  MS_970: 970, MS_980: 980, MS_1180: 1180, MS_1240: 1240, MS_1250: 1250, MS_1480: 1480,
  MS_2500: 2500, MS_2850: 2850,
});

/** @param {Array<[string, number, number]>} sequence Pose, drawing number and hold for each visit. */
function frames(sequence) {
  return sequence.map(([pose, number, ms]) => ({ file: `${poseName(pose, number)}.png`, ms }));
}

export const scenes = {
  ATTENTIVE: frames([
    [Pose.LOOK, 1, T.MS_1180], [Pose.HEAD, 1, T.MS_80], [Pose.HEAD, 2, T.MS_60], [Pose.HEAD, 3, T.MS_60],
    [Pose.BLINK, 1, T.MS_110], [Pose.HEAD, 2, T.MS_80], [Pose.HEAD, 1, T.MS_80], [Pose.LOOK, 1, T.MS_830],
    [Pose.HEAD, 5, T.MS_360], [Pose.HEAD, 6, T.MS_420], [Pose.HEAD, 5, T.MS_190], [Pose.LOOK, 1, T.MS_800],
  ]),
  CONTENT: frames([
    [Pose.LOOK, 1, T.MS_420], [Pose.HEAD, 1, T.MS_100], [Pose.HEAD, 2, T.MS_110], [Pose.HEAD, 3, T.MS_100],
    [Pose.BLINK, 1, T.MS_180], [Pose.HEAD, 4, T.MS_240], [Pose.IDLE, 2, T.MS_980], [Pose.HEAD, 4, T.MS_240],
    [Pose.BLINK, 1, T.MS_140], [Pose.HEAD, 3, T.MS_80], [Pose.HEAD, 2, T.MS_100], [Pose.HEAD, 1, T.MS_100],
    [Pose.LOOK, 1, T.MS_380],
  ]),
  TILT: frames([
    [Pose.LOOK, 1, T.MS_390], [Pose.HEAD, 5, T.MS_180], [Pose.HEAD, 6, T.MS_180], [Pose.HEAD, 7, T.MS_190],
    [Pose.IDLE, 3, T.MS_780], [Pose.HEAD, 7, T.MS_180], [Pose.HEAD, 6, T.MS_180], [Pose.HEAD, 5, T.MS_200],
    [Pose.LOOK, 1, T.MS_510],
  ]),
  GLANCE: frames([
    [Pose.LOOK, 1, T.MS_390], [Pose.HEAD, 9, T.MS_260], [Pose.HEAD, 10, T.MS_180], [Pose.LOOK, 4, T.MS_520],
    [Pose.HEAD, 10, T.MS_120], [Pose.HEAD, 9, T.MS_210], [Pose.LOOK, 1, T.MS_190], [Pose.HEAD, 5, T.MS_140],
    [Pose.HEAD, 11, T.MS_200], [Pose.ASIDE, 1, T.MS_510], [Pose.HEAD, 11, T.MS_130], [Pose.HEAD, 5, T.MS_160],
    [Pose.LOOK, 1, T.MS_490],
  ]),
  LOOK_UP: frames([
    [Pose.LOOK, 1, T.MS_420], [Pose.HEAD, 5, T.MS_120], [Pose.HEAD, 6, T.MS_170], [Pose.HEAD, 7, T.MS_160],
    [Pose.HEAD, 12, T.MS_170], [Pose.HEAD, 8, T.MS_200], [Pose.IDLE, 5, T.MS_670], [Pose.HEAD, 8, T.MS_190],
    [Pose.HEAD, 12, T.MS_170], [Pose.HEAD, 7, T.MS_150], [Pose.HEAD, 6, T.MS_160], [Pose.HEAD, 5, T.MS_160],
    [Pose.LOOK, 1, T.MS_490],
  ]),
  GROOM: frames([
    [Pose.WASH, 1, T.MS_510], [Pose.WASH, 2, T.MS_190], [Pose.WASH, 3, T.MS_150], [Pose.WASH, 5, T.MS_100],
    [Pose.WASH, 4, T.MS_190], [Pose.WASH, 5, T.MS_160], [Pose.WASH, 4, T.MS_200], [Pose.WASH, 5, T.MS_160],
    [Pose.WASH, 6, T.MS_160], [Pose.WASH, 7, T.MS_140], [Pose.WASH, 8, T.MS_230], [Pose.WASH, 7, T.MS_140],
    [Pose.WASH, 6, T.MS_120], [Pose.WASH, 5, T.MS_150], [Pose.WASH, 4, T.MS_170], [Pose.WASH, 5, T.MS_150],
    [Pose.WASH, 6, T.MS_140], [Pose.WASH, 7, T.MS_160], [Pose.WASH, 8, T.MS_200], [Pose.WASH, 7, T.MS_160],
    [Pose.WASH, 6, T.MS_180], [Pose.WASH, 5, T.MS_160], [Pose.WASH, 3, T.MS_160], [Pose.WASH, 2, T.MS_200],
    [Pose.WASH, 1, T.MS_450],
  ]),
  CONNECTING: frames([
    [Pose.CONNECTING, 1, T.MS_440], [Pose.CONNECTING, 2, T.MS_260], [Pose.CONNECTING, 3, T.MS_380],
    [Pose.CONNECTING, 4, T.MS_440], [Pose.CONNECTING, 5, T.MS_340], [Pose.CONNECTING, 6, T.MS_580],
    [Pose.CONNECTING, 7, T.MS_160], [Pose.CONNECTING, 8, T.MS_330],
  ]),
  COMPLETED: frames([
    [Pose.COMPLETED, 1, T.MS_210], [Pose.COMPLETED, 2, T.MS_150], [Pose.COMPLETED, 3, T.MS_210],
    [Pose.COMPLETED, 4, T.MS_210], [Pose.COMPLETED, 5, T.MS_210], [Pose.COMPLETED, 6, T.MS_370],
    [Pose.COMPLETED, 7, T.MS_300], [Pose.COMPLETED, 8, T.MS_200], [Pose.COMPLETED, 9, T.MS_190],
    [Pose.COMPLETED, 10, T.MS_310], [Pose.COMPLETED, 11, T.MS_180], [Pose.COMPLETED, 12, T.MS_470],
  ]),
  STALLED: frames([
    [Pose.HOURGLASS, 1, T.MS_850], [Pose.HOURGLASS, 2, T.MS_430], [Pose.HOURGLASS, 3, T.MS_380],
    [Pose.HOURGLASS, 4, T.MS_460], [Pose.HOURGLASS, 5, T.MS_220], [Pose.HOURGLASS, 4, T.MS_380],
    [Pose.HOURGLASS, 5, T.MS_190], [Pose.HOURGLASS, 8, T.MS_370], [Pose.HOURGLASS, 1, T.MS_420],
    [Pose.HOURGLASS, 2, T.MS_320], [Pose.HOURGLASS, 11, T.MS_370], [Pose.HOURGLASS, 12, T.MS_400],
    [Pose.HOURGLASS, 13, T.MS_380], [Pose.HOURGLASS, 14, T.MS_540], [Pose.HOURGLASS, 15, T.MS_760],
    [Pose.HOURGLASS, 16, T.MS_880], [Pose.HOURGLASS, 15, T.MS_640], [Pose.HOURGLASS, 13, T.MS_390],
  ]),
  ERROR: frames([
    [Pose.ALERT, 1, T.MS_330], [Pose.ALERT, 2, T.MS_310], [Pose.ALERT, 3, T.MS_190], [Pose.ALERT, 4, T.MS_450],
    [Pose.ALERT, 5, T.MS_260], [Pose.ALERT, 6, T.MS_130], [Pose.ALERT, 7, T.MS_200], [Pose.ALERT, 8, T.MS_120],
    [Pose.ALERT, 9, T.MS_210], [Pose.ALERT, 1, T.MS_280], [Pose.ALERT, 11, T.MS_630],
  ]),
  KNEAD: frames([
    [Pose.KNEAD, 4, T.MS_460], [Pose.KNEAD, 1, T.MS_250], [Pose.KNEAD, 2, T.MS_160], [Pose.KNEAD, 3, T.MS_270],
    [Pose.KNEAD, 4, T.MS_180], [Pose.KNEAD, 1, T.MS_250], [Pose.KNEAD, 2, T.MS_160], [Pose.KNEAD, 3, T.MS_260],
    [Pose.KNEAD, 4, T.MS_190], [Pose.KNEAD, 1, T.MS_280], [Pose.KNEAD, 2, T.MS_170], [Pose.KNEAD, 3, T.MS_350],
    [Pose.KNEAD, 4, T.MS_580],
  ]),
  YAWN: frames([
    [Pose.YAWN, 1, T.MS_640], [Pose.YAWN, 4, T.MS_260], [Pose.YAWN, 2, T.MS_260], [Pose.YAWN, 3, T.MS_560],
    [Pose.YAWN, 2, T.MS_210], [Pose.YAWN, 4, T.MS_680], [Pose.YAWN, 1, T.MS_620],
  ]),
  HELLO: frames([
    [Pose.HELLO, 1, T.MS_380], [Pose.HELLO, 2, T.MS_150], [Pose.HELLO, 3, T.MS_260], [Pose.HELLO, 4, T.MS_320],
    [Pose.HELLO, 3, T.MS_260], [Pose.HELLO, 4, T.MS_390], [Pose.HELLO, 3, T.MS_200], [Pose.HELLO, 2, T.MS_160],
    [Pose.HELLO, 1, T.MS_540],
  ]),
  THINK: frames([
    [Pose.THINK, 1, T.MS_340], [Pose.THINK, 2, T.MS_180], [Pose.THINK, 3, T.MS_820], [Pose.THINK, 4, T.MS_580],
    [Pose.THINK, 3, T.MS_720], [Pose.THINK, 2, T.MS_160], [Pose.THINK, 1, T.MS_500],
  ]),
  INSPECT: frames([
    [Pose.INSPECT, 1, T.MS_450], [Pose.INSPECT, 2, T.MS_220], [Pose.INSPECT, 3, T.MS_610],
    [Pose.INSPECT, 4, T.MS_430], [Pose.INSPECT, 3, T.MS_350], [Pose.INSPECT, 4, T.MS_460],
    [Pose.INSPECT, 3, T.MS_280], [Pose.INSPECT, 2, T.MS_190], [Pose.INSPECT, 1, T.MS_390],
  ]),
  KEY: frames([
    [Pose.KEY, 1, T.MS_570], [Pose.KEY, 2, T.MS_400], [Pose.KEY, 3, T.MS_230], [Pose.KEY, 4, T.MS_1240],
    [Pose.KEY, 3, T.MS_240], [Pose.KEY, 4, T.MS_970],
  ]),
  STOP: frames([
    [Pose.STOP, 1, T.MS_530], [Pose.STOP, 2, T.MS_290], [Pose.STOP, 3, T.MS_190], [Pose.STOP, 4, T.MS_1480],
  ]),
  WAITING: frames([
    [Pose.WAITING, 1, T.MS_480], [Pose.WAITING, 2, T.MS_150], [Pose.WAITING, 3, T.MS_180],
    [Pose.WAITING, 4, T.MS_180], [Pose.WAITING, 5, T.MS_250], [Pose.WAITING, 6, T.MS_140],
    [Pose.WAITING, 2, T.MS_140], [Pose.WAITING, 1, T.MS_420], [Pose.WAITING, 9, T.MS_190],
    [Pose.WAITING, 10, T.MS_280], [Pose.WAITING, 11, T.MS_160], [Pose.WAITING, 1, T.MS_540],
    [Pose.LOOK, 1, T.MS_1240], [Pose.HEAD, 1, T.MS_90], [Pose.HEAD, 2, T.MS_70], [Pose.BLINK, 1, T.MS_150],
    [Pose.HEAD, 2, T.MS_70], [Pose.HEAD, 1, T.MS_90], [Pose.LOOK, 1, T.MS_700],
  ]),
  EAT: frames([
    [Pose.MEAL, 1, T.MS_520], [Pose.MEAL, 2, T.MS_200], [Pose.MEAL, 3, T.MS_160], [Pose.MEAL, 4, T.MS_150],
    [Pose.MEAL, 5, T.MS_380], [Pose.MEAL, 4, T.MS_170], [Pose.MEAL, 5, T.MS_380], [Pose.MEAL, 4, T.MS_180],
    [Pose.MEAL, 5, T.MS_300], [Pose.MEAL, 4, T.MS_120], [Pose.MEAL, 3, T.MS_170], [Pose.MEAL, 6, T.MS_230],
    [Pose.MEAL, 7, T.MS_230], [Pose.MEAL, 6, T.MS_130], [Pose.MEAL, 7, T.MS_330], [Pose.MEAL, 8, T.MS_840],
  ]),
  REST: frames([
    [Pose.NAP, 1, T.MS_2850], [Pose.NAP, 2, T.MS_110], [Pose.NAP, 3, T.MS_150], [Pose.NAP, 2, T.MS_100],
    [Pose.NAP, 1, T.MS_2500],
  ]),
  SLEEP: frames([
    [Pose.NAP, 1, T.MS_420], [Pose.NAP, 2, T.MS_650], [Pose.NAP, 3, T.MS_480], [Pose.NAP, 4, T.MS_190],
    [Pose.NAP, 5, T.MS_540], [Pose.NAP, 6, T.MS_210], [Pose.NAP, 7, T.MS_330], [Pose.NAP, 8, T.MS_550],
    [Pose.NAP, 9, T.MS_380], [Pose.NAP, 10, T.MS_500], [Pose.NAP, 11, T.MS_740], [Pose.NAP, 10, T.MS_510],
    [Pose.NAP, 12, T.MS_850],
  ]),
  WAKE: frames([
    [Pose.NAP, 13, T.MS_650], [Pose.NAP, 14, T.MS_440], [Pose.NAP, 15, T.MS_300], [Pose.NAP, 16, T.MS_720],
  ]),
  NOT_FOUND: frames([
    [Pose.RUG, 1, T.MS_340], [Pose.RUG, 2, T.MS_240], [Pose.RUG, 3, T.MS_180], [Pose.RUG, 4, T.MS_280],
    [Pose.RUG, 5, T.MS_180], [Pose.RUG, 6, T.MS_180], [Pose.RUG, 7, T.MS_580], [Pose.RUG, 6, T.MS_130],
    [Pose.RUG, 8, T.MS_230], [Pose.RUG, 9, T.MS_300], [Pose.RUG, 10, T.MS_320], [Pose.RUG, 11, T.MS_230],
    [Pose.RUG, 12, T.MS_1250],
  ]),
  STRETCH: frames([
    [Pose.BED, 1, T.MS_630], [Pose.BED, 2, T.MS_280], [Pose.BED, 3, T.MS_140], [Pose.BED, 4, T.MS_130],
    [Pose.BED, 5, T.MS_140], [Pose.BED, 6, T.MS_560], [Pose.BED, 7, T.MS_160], [Pose.BED, 6, T.MS_350],
    [Pose.BED, 8, T.MS_240], [Pose.BED, 9, T.MS_160], [Pose.BED, 10, T.MS_160], [Pose.BED, 11, T.MS_310],
    [Pose.BED, 12, T.MS_520], [Pose.BED, 11, T.MS_240], [Pose.BED, 13, T.MS_210], [Pose.BED, 14, T.MS_190],
    [Pose.BED, 15, T.MS_310], [Pose.BED, 16, T.MS_880],
  ]),
  WORKING: frames([
    [Pose.LAPTOP, 2, T.MS_320], [Pose.LAPTOP, 3, T.MS_160], [Pose.LAPTOP, 4, T.MS_140],
    [Pose.LAPTOP, 5, T.MS_110], [Pose.LAPTOP, 6, T.MS_110], [Pose.LAPTOP, 7, T.MS_130],
    [Pose.LAPTOP, 8, T.MS_210], [Pose.LAPTOP, 9, T.MS_220], [Pose.LAPTOP, 10, T.MS_290],
    [Pose.LAPTOP, 12, T.MS_180], [Pose.LAPTOP, 9, T.MS_200], [Pose.LAPTOP, 8, T.MS_190],
    [Pose.LAPTOP, 11, T.MS_140], [Pose.LAPTOP, 12, T.MS_260], [Pose.LAPTOP, 9, T.MS_200],
    [Pose.LAPTOP, 10, T.MS_420],
  ]),
  CLOSE: frames([
    [Pose.LAPTOP, 13, T.MS_210], [Pose.LAPTOP, 14, T.MS_160], [Pose.LAPTOP, 15, T.MS_140],
    [Pose.LAPTOP, 16, T.MS_800],
  ]),
  PLAY: frames([
    [Pose.YARN, 1, T.MS_610], [Pose.YARN, 2, T.MS_300], [Pose.YARN_IN, 0, T.MS_40], [Pose.YARN_IN, 1, T.MS_40],
    [Pose.YARN_IN, 2, T.MS_40], [Pose.YARN_IN, 3, T.MS_40], [Pose.YARN_IN, 4, T.MS_40], [Pose.YARN, 3, T.MS_50],
    [Pose.YARN_IN, 5, T.MS_50], [Pose.YARN_IN, 6, T.MS_50], [Pose.YARN, 4, T.MS_220], [Pose.YARN, 5, T.MS_230],
    [Pose.YARN, 6, T.MS_110], [Pose.YARN, 7, T.MS_180], [Pose.YARN, 8, T.MS_240], [Pose.YARN, 9, T.MS_480],
    [Pose.YARN, 8, T.MS_190], [Pose.YARN, 10, T.MS_230], [Pose.YARN, 11, T.MS_300], [Pose.YARN, 12, T.MS_100],
    [Pose.YARN, 13, T.MS_50], [Pose.YARN_OUT, 0, T.MS_40], [Pose.YARN_OUT, 1, T.MS_40],
    [Pose.YARN_OUT, 2, T.MS_40], [Pose.YARN_OUT, 3, T.MS_40], [Pose.YARN, 14, T.MS_320],
    [Pose.YARN, 15, T.MS_290], [Pose.YARN, 16, T.MS_560],
  ]),
};
