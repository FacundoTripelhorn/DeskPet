// Written by scripts/build-dinosaurio.mjs. Do not edit by hand.

import tray0 from "../pet/portraits/tray-neutral-16.png";
import tray1 from "../pet/portraits/tray-neutral-20.png";
import tray2 from "../pet/portraits/tray-neutral-32.png";
import tray3 from "../pet/portraits/tray-curious-16.png";
import tray4 from "../pet/portraits/tray-curious-20.png";
import tray5 from "../pet/portraits/tray-curious-32.png";
import tray6 from "../pet/portraits/tray-happy-16.png";
import tray7 from "../pet/portraits/tray-happy-20.png";
import tray8 from "../pet/portraits/tray-happy-32.png";
import tray9 from "../pet/portraits/tray-grumpy-16.png";
import tray10 from "../pet/portraits/tray-grumpy-20.png";
import tray11 from "../pet/portraits/tray-grumpy-32.png";
import tray12 from "../pet/portraits/tray-surprised-16.png";
import tray13 from "../pet/portraits/tray-surprised-20.png";
import tray14 from "../pet/portraits/tray-surprised-32.png";
import tray15 from "../pet/portraits/tray-sleepy-16.png";
import tray16 from "../pet/portraits/tray-sleepy-20.png";
import tray17 from "../pet/portraits/tray-sleepy-32.png";

export const TRAY_ICONS: Record<string, Record<number, string>> = {
  "neutral": { 16: tray0, 20: tray1, 32: tray2 },
  "curious": { 16: tray3, 20: tray4, 32: tray5 },
  "happy": { 16: tray6, 20: tray7, 32: tray8 },
  "grumpy": { 16: tray9, 20: tray10, 32: tray11 },
  "surprised": { 16: tray12, 20: tray13, 32: tray14 },
  "sleepy": { 16: tray15, 20: tray16, 32: tray17 },
};
