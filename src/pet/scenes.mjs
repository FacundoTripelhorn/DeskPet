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

/** @param {Array<[string, number]>} sequence Source pose and hold for each visit. */
function frames(sequence) {
  return sequence.map(([pose, ms]) => ({ file: `${pose}.png`, ms }));
}

export const scenes = {
  ATTENTIVE: frames([
    ["look-1", T.MS_1180], ["head-1", T.MS_80], ["head-2", T.MS_60], ["head-3", T.MS_60],
    ["blink-1", T.MS_110], ["head-2", T.MS_80], ["head-1", T.MS_80], ["look-1", T.MS_830],
    ["head-5", T.MS_360], ["head-6", T.MS_420], ["head-5", T.MS_190], ["look-1", T.MS_800],
  ]),
  CONTENT: frames([
    ["look-1", T.MS_420], ["head-1", T.MS_100], ["head-2", T.MS_110], ["head-3", T.MS_100],
    ["blink-1", T.MS_180], ["head-4", T.MS_240], ["idle-2", T.MS_980], ["head-4", T.MS_240],
    ["blink-1", T.MS_140], ["head-3", T.MS_80], ["head-2", T.MS_100], ["head-1", T.MS_100],
    ["look-1", T.MS_380],
  ]),
  TILT: frames([
    ["look-1", T.MS_390], ["head-5", T.MS_180], ["head-6", T.MS_180], ["head-7", T.MS_190],
    ["idle-3", T.MS_780], ["head-7", T.MS_180], ["head-6", T.MS_180], ["head-5", T.MS_200],
    ["look-1", T.MS_510],
  ]),
  GLANCE: frames([
    ["look-1", T.MS_390], ["head-9", T.MS_260], ["head-10", T.MS_180], ["look-4", T.MS_520],
    ["head-10", T.MS_120], ["head-9", T.MS_210], ["look-1", T.MS_190], ["head-5", T.MS_140],
    ["head-11", T.MS_200], ["aside-1", T.MS_510], ["head-11", T.MS_130], ["head-5", T.MS_160],
    ["look-1", T.MS_490],
  ]),
  LOOK_UP: frames([
    ["look-1", T.MS_420], ["head-5", T.MS_120], ["head-6", T.MS_170], ["head-7", T.MS_160],
    ["head-12", T.MS_170], ["head-8", T.MS_200], ["idle-5", T.MS_670], ["head-8", T.MS_190],
    ["head-12", T.MS_170], ["head-7", T.MS_150], ["head-6", T.MS_160], ["head-5", T.MS_160],
    ["look-1", T.MS_490],
  ]),
  GROOM: frames([
    ["wash-1", T.MS_510], ["wash-2", T.MS_190], ["wash-3", T.MS_150], ["wash-5", T.MS_100],
    ["wash-4", T.MS_190], ["wash-5", T.MS_160], ["wash-4", T.MS_200], ["wash-5", T.MS_160],
    ["wash-6", T.MS_160], ["wash-7", T.MS_140], ["wash-8", T.MS_230], ["wash-7", T.MS_140],
    ["wash-6", T.MS_120], ["wash-5", T.MS_150], ["wash-4", T.MS_170], ["wash-5", T.MS_150],
    ["wash-6", T.MS_140], ["wash-7", T.MS_160], ["wash-8", T.MS_200], ["wash-7", T.MS_160],
    ["wash-6", T.MS_180], ["wash-5", T.MS_160], ["wash-3", T.MS_160], ["wash-2", T.MS_200],
    ["wash-1", T.MS_450],
  ]),
  CONNECTING: frames([
    ["connecting-1", T.MS_440], ["connecting-2", T.MS_260], ["connecting-3", T.MS_380], ["connecting-4", T.MS_440],
    ["connecting-5", T.MS_340], ["connecting-6", T.MS_580], ["connecting-7", T.MS_160], ["connecting-8", T.MS_330],
  ]),
  COMPLETED: frames([
    ["completed-1", T.MS_210], ["completed-2", T.MS_150], ["completed-3", T.MS_210], ["completed-4", T.MS_210],
    ["completed-5", T.MS_210], ["completed-6", T.MS_370], ["completed-7", T.MS_300], ["completed-8", T.MS_200],
    ["completed-9", T.MS_190], ["completed-10", T.MS_310], ["completed-11", T.MS_180], ["completed-12", T.MS_470],
  ]),
  STALLED: frames([
    ["hourglass-1", T.MS_850], ["hourglass-2", T.MS_430], ["hourglass-3", T.MS_380], ["hourglass-4", T.MS_460],
    ["hourglass-5", T.MS_220], ["hourglass-4", T.MS_380], ["hourglass-5", T.MS_190], ["hourglass-8", T.MS_370],
    ["hourglass-1", T.MS_420], ["hourglass-2", T.MS_320], ["hourglass-11", T.MS_370], ["hourglass-12", T.MS_400],
    ["hourglass-13", T.MS_380], ["hourglass-14", T.MS_540], ["hourglass-15", T.MS_760], ["hourglass-16", T.MS_880],
    ["hourglass-15", T.MS_640], ["hourglass-13", T.MS_390],
  ]),
  ERROR: frames([
    ["alert-1", T.MS_330], ["alert-2", T.MS_310], ["alert-3", T.MS_190], ["alert-4", T.MS_450],
    ["alert-5", T.MS_260], ["alert-6", T.MS_130], ["alert-7", T.MS_200], ["alert-8", T.MS_120],
    ["alert-9", T.MS_210], ["alert-1", T.MS_280], ["alert-11", T.MS_630],
  ]),
  KNEAD: frames([
    ["knead-4", T.MS_460], ["knead-1", T.MS_250], ["knead-2", T.MS_160], ["knead-3", T.MS_270],
    ["knead-4", T.MS_180], ["knead-1", T.MS_250], ["knead-2", T.MS_160], ["knead-3", T.MS_260],
    ["knead-4", T.MS_190], ["knead-1", T.MS_280], ["knead-2", T.MS_170], ["knead-3", T.MS_350],
    ["knead-4", T.MS_580],
  ]),
  YAWN: frames([
    ["yawn-1", T.MS_640], ["yawn-4", T.MS_260], ["yawn-2", T.MS_260], ["yawn-3", T.MS_560],
    ["yawn-2", T.MS_210], ["yawn-4", T.MS_680], ["yawn-1", T.MS_620],
  ]),
  HELLO: frames([
    ["hello-1", T.MS_380], ["hello-2", T.MS_150], ["hello-3", T.MS_260], ["hello-4", T.MS_320],
    ["hello-3", T.MS_260], ["hello-4", T.MS_390], ["hello-3", T.MS_200], ["hello-2", T.MS_160],
    ["hello-1", T.MS_540],
  ]),
  THINK: frames([
    ["think-1", T.MS_340], ["think-2", T.MS_180], ["think-3", T.MS_820], ["think-4", T.MS_580],
    ["think-3", T.MS_720], ["think-2", T.MS_160], ["think-1", T.MS_500],
  ]),
  INSPECT: frames([
    ["inspect-1", T.MS_450], ["inspect-2", T.MS_220], ["inspect-3", T.MS_610], ["inspect-4", T.MS_430],
    ["inspect-3", T.MS_350], ["inspect-4", T.MS_460], ["inspect-3", T.MS_280], ["inspect-2", T.MS_190],
    ["inspect-1", T.MS_390],
  ]),
  KEY: frames([
    ["key-1", T.MS_570], ["key-2", T.MS_400], ["key-3", T.MS_230], ["key-4", T.MS_1240],
    ["key-3", T.MS_240], ["key-4", T.MS_970],
  ]),
  STOP: frames([
    ["stop-1", T.MS_530], ["stop-2", T.MS_290], ["stop-3", T.MS_190], ["stop-4", T.MS_1480],
  ]),
  WAITING: frames([
    ["waiting-1", T.MS_480], ["waiting-2", T.MS_150], ["waiting-3", T.MS_180], ["waiting-4", T.MS_180],
    ["waiting-5", T.MS_250], ["waiting-6", T.MS_140], ["waiting-2", T.MS_140], ["waiting-1", T.MS_420],
    ["waiting-9", T.MS_190], ["waiting-10", T.MS_280], ["waiting-11", T.MS_160], ["waiting-1", T.MS_540],
    ["look-1", T.MS_1240], ["head-1", T.MS_90], ["head-2", T.MS_70], ["blink-1", T.MS_150],
    ["head-2", T.MS_70], ["head-1", T.MS_90], ["look-1", T.MS_700],
  ]),
  EAT: frames([
    ["meal-1", T.MS_520], ["meal-2", T.MS_200], ["meal-3", T.MS_160], ["meal-4", T.MS_150],
    ["meal-5", T.MS_380], ["meal-4", T.MS_170], ["meal-5", T.MS_380], ["meal-4", T.MS_180],
    ["meal-5", T.MS_300], ["meal-4", T.MS_120], ["meal-3", T.MS_170], ["meal-6", T.MS_230],
    ["meal-7", T.MS_230], ["meal-6", T.MS_130], ["meal-7", T.MS_330], ["meal-8", T.MS_840],
  ]),
  REST: frames([
    ["nap-1", T.MS_2850], ["nap-2", T.MS_110], ["nap-3", T.MS_150], ["nap-2", T.MS_100],
    ["nap-1", T.MS_2500],
  ]),
  SLEEP: frames([
    ["nap-1", T.MS_420], ["nap-2", T.MS_650], ["nap-3", T.MS_480], ["nap-4", T.MS_190],
    ["nap-5", T.MS_540], ["nap-6", T.MS_210], ["nap-7", T.MS_330], ["nap-8", T.MS_550],
    ["nap-9", T.MS_380], ["nap-10", T.MS_500], ["nap-11", T.MS_740], ["nap-10", T.MS_510],
    ["nap-12", T.MS_850],
  ]),
  WAKE: frames([
    ["nap-13", T.MS_650], ["nap-14", T.MS_440], ["nap-15", T.MS_300], ["nap-16", T.MS_720],
  ]),
  NOT_FOUND: frames([
    ["rug-1", T.MS_340], ["rug-2", T.MS_240], ["rug-3", T.MS_180], ["rug-4", T.MS_280],
    ["rug-5", T.MS_180], ["rug-6", T.MS_180], ["rug-7", T.MS_580], ["rug-6", T.MS_130],
    ["rug-8", T.MS_230], ["rug-9", T.MS_300], ["rug-10", T.MS_320], ["rug-11", T.MS_230],
    ["rug-12", T.MS_1250],
  ]),
  STRETCH: frames([
    ["bed-1", T.MS_630], ["bed-2", T.MS_280], ["bed-3", T.MS_140], ["bed-4", T.MS_130],
    ["bed-5", T.MS_140], ["bed-6", T.MS_560], ["bed-7", T.MS_160], ["bed-6", T.MS_350],
    ["bed-8", T.MS_240], ["bed-9", T.MS_160], ["bed-10", T.MS_160], ["bed-11", T.MS_310],
    ["bed-12", T.MS_520], ["bed-11", T.MS_240], ["bed-13", T.MS_210], ["bed-14", T.MS_190],
    ["bed-15", T.MS_310], ["bed-16", T.MS_880],
  ]),
  WORKING: frames([
    ["laptop-2", T.MS_320], ["laptop-3", T.MS_160], ["laptop-4", T.MS_140], ["laptop-5", T.MS_110],
    ["laptop-6", T.MS_110], ["laptop-7", T.MS_130], ["laptop-8", T.MS_210], ["laptop-9", T.MS_220],
    ["laptop-10", T.MS_290], ["laptop-12", T.MS_180], ["laptop-9", T.MS_200], ["laptop-8", T.MS_190],
    ["laptop-11", T.MS_140], ["laptop-12", T.MS_260], ["laptop-9", T.MS_200], ["laptop-10", T.MS_420],
  ]),
  CLOSE: frames([
    ["laptop-13", T.MS_210], ["laptop-14", T.MS_160], ["laptop-15", T.MS_140], ["laptop-16", T.MS_800],
  ]),
  PLAY: frames([
    ["yarn-1", T.MS_610], ["yarn-2", T.MS_300], ["yarn-in-0", T.MS_40], ["yarn-in-1", T.MS_40],
    ["yarn-in-2", T.MS_40], ["yarn-in-3", T.MS_40], ["yarn-in-4", T.MS_40], ["yarn-3", T.MS_50],
    ["yarn-in-5", T.MS_50], ["yarn-in-6", T.MS_50], ["yarn-4", T.MS_220], ["yarn-5", T.MS_230],
    ["yarn-6", T.MS_110], ["yarn-7", T.MS_180], ["yarn-8", T.MS_240], ["yarn-9", T.MS_480],
    ["yarn-8", T.MS_190], ["yarn-10", T.MS_230], ["yarn-11", T.MS_300], ["yarn-12", T.MS_100],
    ["yarn-13", T.MS_50], ["yarn-out-0", T.MS_40], ["yarn-out-1", T.MS_40], ["yarn-out-2", T.MS_40],
    ["yarn-out-3", T.MS_40], ["yarn-14", T.MS_320], ["yarn-15", T.MS_290], ["yarn-16", T.MS_560],
  ]),
};
