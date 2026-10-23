import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { decodePng } from "../../scripts/png-rgba.mjs";
import { CAT_BODY, PET_CAT_TOP, UNREAD_MARK } from "../desktop/geometry.mjs";
import { trayTooltip } from "../desktop/shortcut.mjs";
import { CLIPS, FRAME_HEIGHT, FRAME_WIDTH } from "../pet/catalog.mjs";

/* Issue #26: the unread marker and the routes that read replies, checked at their boundaries. */

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..");
const read = (...parts) => readFileSync(path.join(root, ...parts), "utf8");
const main = read("src", "main", "index.ts");
const tray = read("src", "main", "tray.ts");
const petPreload = read("src", "preload", "pet.ts");
const panelPreload = read("src", "preload", "panel.ts");
const petMain = read("src", "renderer", "pet-main.tsx");
const panelMain = read("src", "renderer", "panel-main.tsx");
const bubble = read("src", "renderer", "QuickBubble.tsx");
const css = read("src", "renderer", "styles.css");

const route = (channel) => {
  const start = main.indexOf(`channel: "${channel}"`);
  assert.ok(start > 0, `${channel} is routed`);
  return main.slice(start, main.indexOf("\n    },", start));
};
const rule = (selector) => {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `${selector} is styled`);
  return css.slice(start, css.indexOf("}", start));
};

test("the marker box is clear of every opaque pixel in every frame he plays, with a margin", () => {
  const MARGIN = 2;
  const files = [...new Set(Object.values(CLIPS).flatMap((clip) => clip.frames.map((frame) => frame.file)))];
  assert.ok(files.length > 20);
  for (const file of files) {
    const { width, height, rgba } = decodePng(readFileSync(path.join(root, "src", "pet", "sprites", "dinosaurio", file)));
    assert.equal(width, FRAME_WIDTH);
    assert.equal(height, FRAME_HEIGHT);
    for (let y = UNREAD_MARK.y - MARGIN; y < UNREAD_MARK.y + UNREAD_MARK.size + MARGIN; y += 1) {
      for (let x = UNREAD_MARK.x - MARGIN; x < UNREAD_MARK.x + UNREAD_MARK.size + MARGIN; x += 1) {
        assert.ok(rgba[(y * width + x) * 4 + 3] <= 24, `${file} has an opaque pixel under the marker at ${x},${y}`);
      }
    }
  }
});

test("the marker sits beside his head, inside the frame and below the Quick Bubble's pointer", () => {
  assert.ok(UNREAD_MARK.x >= 0 && UNREAD_MARK.x + UNREAD_MARK.size <= FRAME_WIDTH);
  assert.ok(UNREAD_MARK.y >= CAT_BODY.y, "the bubble above ends at CAT_BODY's top");
  assert.ok(UNREAD_MARK.y + UNREAD_MARK.size <= CAT_BODY.y + CAT_BODY.height / 3, "head height, not his body");
  assert.ok(Object.isFrozen(UNREAD_MARK));
  // Placed from the same constants that pin the cat (Issue #42), so it never moves him.
  assert.match(petMain, /marginLeft: UNREAD_MARK\.x - FRAME_WIDTH \/ 2,\s+top: PET_CAT_TOP \+ UNREAD_MARK\.y/);
  assert.ok(PET_CAT_TOP > 0);
});

test("the marker is decoration: separate from the sprite, never clickable, never focusable", () => {
  assert.match(petMain, /<span className="pet-unread" style=\{unreadStyle\} aria-hidden="true" \/>/);
  assert.doesNotMatch(petMain.slice(petMain.indexOf('className="pet-unread"') - 200, petMain.indexOf('className="pet-unread"') + 120), /onClick|onPointer|tabIndex/);
  assert.match(rule(".pet-unread"), /pointer-events: none;/);
  // Passthrough still comes only from the bubble and the cat's pixels.
  assert.match(petMain, /closest\("\.speech-bubble, \.quick-bubble"\)/);
  assert.doesNotMatch(petMain, /closest\([^)]*pet-unread/);
  // It says the same thing in words for assistive tech.
  assert.match(petMain, /A reply is waiting to be read\./);
});

test("the marker follows unread state only: not previews, not the bubble timeout", () => {
  assert.match(petMain, /const unread = \(snapshot\?\.unread\?\.total \?\? 0\) > 0;/);
  assert.doesNotMatch(petMain, /desktopPreviews/);
  assert.match(petMain, /\{unread && <span className="pet-unread"/);
});

test("the marker has no motion to reduce, honors forced colors, and never pulses", () => {
  const section = css.slice(css.indexOf("/* Unread replies (Issue #26"), css.indexOf("/* Quick Bubble (Issue #17"));
  assert.ok(section.length > 0);
  // It only becomes visible after a beat: no fade, no movement, no loop.
  assert.match(rule(".pet-unread"), /animation: pet-unread-in 0s linear 450ms both;/);
  const keyframes = section.slice(section.indexOf("@keyframes pet-unread-in"), section.indexOf(".unread-dot"));
  assert.match(keyframes, /from \{ visibility: hidden; \}\s+to \{ visibility: visible; \}/);
  assert.doesNotMatch(keyframes, /opacity|scale|transform|translate/);
  assert.doesNotMatch(section, /infinite|alternate|transition/);
  const forced = section.slice(section.indexOf("@media (forced-colors: active)"));
  assert.match(forced, /\.pet-unread/);
  assert.match(forced, /background: Highlight;/);
});

test("seen reports are accepted only from the reporting window, and only while main sees it focused", () => {
  const panelSeen = route("deskpet:mark-seen");
  assert.match(panelSeen, /windows: \(\) => \[panelWindow\]/);
  assert.match(panelSeen, /dispatchIpc\(controller, "mark-seen", payload, \{ isFocused: \(\) => windowShowing\(panelWindow\) \}\)/);
  const quickSeen = route("deskpet:quick-mark-seen");
  assert.match(quickSeen, /windows: \(\) => \[petWindow\]/);
  assert.match(quickSeen, /dispatchIpc\(controller, "quick-mark-seen", payload, \{ isFocused: \(\) => windowShowing\(petWindow\) \}\)/);
  const showing = main.slice(main.indexOf("function windowShowing"), main.indexOf("const composerFocus"));
  assert.match(showing, /win\.isVisible\(\) && !win\.isMinimized\(\) && win\.isFocused\(\)/);
  assert.match(route("deskpet:mark-read"), /windows: \(\) => \[panelWindow\]/);
  assert.match(route("deskpet:mark-all-read"), /windows: \(\) => \[panelWindow\]/);
  const open = route("deskpet:open-unread");
  assert.match(open, /windows: \(\) => \[petWindow\]/);
  assert.match(open, /after: \(\) => showPanel\(\)/);
});

test("preloads forward only ids, and each window reaches only its own unread calls", () => {
  assert.match(panelPreload, /"deskpet:mark-seen", \{\s+conversationId: payload\?\.conversationId,\s+messageIds: payload\?\.messageIds,\s+\}\)/);
  assert.match(petPreload, /"deskpet:quick-mark-seen", \{\s+conversationId: payload\?\.conversationId,\s+messageIds: payload\?\.messageIds,\s+\}\)/);
  assert.match(panelPreload, /markConversationRead: \(id: unknown\) => ipcRenderer\.invoke\("deskpet:mark-read", \{ id \}\)/);
  assert.match(panelPreload, /markAllRead: \(\) => ipcRenderer\.invoke\("deskpet:mark-all-read"\)/);
  assert.match(petPreload, /openUnread: \(\) => ipcRenderer\.invoke\("deskpet:open-unread"\)/);
  for (const channel of ["deskpet:quick-mark-seen", "deskpet:open-unread"]) assert.equal(panelPreload.includes(channel), false, channel);
  for (const channel of ['"deskpet:mark-seen"', "deskpet:mark-read", "deskpet:mark-all-read"]) assert.equal(petPreload.includes(channel), false, channel);
  const code = (source) => source.split("\n").filter((line) => !line.trim().startsWith("//")).join("\n");
  assert.doesNotMatch(code(panelPreload) + code(petPreload), /focused|hasFocus|visible/i, "no renderer claim about focus crosses the bridge");
});

test("the panel and bubble read only what they show, while attended, and never on a timer", () => {
  assert.match(panelMain, /const looking = current\.panelOpen && attending\(\{/);
  assert.match(panelMain, /overlay: historyOpenRef\.current \|\| settingsOpenRef\.current/);
  assert.match(panelMain, /onScreen\.readOnly \? \(current\.viewing\?\.unreadMessageIds \?\? \[\]\) : \(current\.conversation\.unreadMessageIds \?\? \[\]\)/);
  assert.match(panelMain, /reporter\.current\?\.report\(onScreen\.id, seen\)/);
  assert.match(bubble, /bubbleReadableReplies\(snapshot\)/);
  assert.match(bubble, /reporter\.current\?\.report\(snapshot\.conversation\.id, ids\)/);
  const tracking = read("src", "renderer", "read-tracking.mjs");
  const bubbleSeen = bubble.slice(bubble.indexOf("// Issue #26"), bubble.indexOf("const elsewhere"));
  assert.ok(bubbleSeen.length > 0);
  assert.doesNotMatch(tracking + bubbleSeen, /setTimeout|setInterval|requestAnimationFrame/);
  // Explicit fallbacks exist where people look for them.
  assert.match(panelMain, />Mark as read</);
  assert.match(panelMain, />Mark all as read</);
  assert.match(read("src", "renderer", "HistoryPanel.tsx"), /onMarkRead\(item\.id\)/);
  assert.match(panelMain, /<div className="unread-live" role="status">/);
});

test("the tray is the route to an unread reply while Dinosaurio is hidden", () => {
  assert.match(tray, /\{ label: "Read New Reply", click: \(\) => actions\.openUnread\(\) \}/);
  assert.match(tray, /\{ label: "Mark All Replies as Read", click: \(\) => actions\.markAllRead\(\) \}/);
  assert.match(tray, /const unreadItems: MenuItemConstructorOptions\[\] = nextUnread/);
  assert.match(main, /tray\?\.setUnread\(\(snapshot\.unread\?\.total \?\? 0\) > 0\);/);
  assert.match(main, /async function openUnread\(source: string\)[\s\S]*?await summonPet\(source, false\);[\s\S]*?await controller\.openUnread\(\);[\s\S]*?showPanel\(\);/);
  const on = (accelerator) => ({ accelerator, label: accelerator });
  const off = { accelerator: null, label: "" };
  assert.equal(trayTooltip({ summon: off, quickBubble: off }, { unread: true }), "DeskPet: new reply to read");
  const long = trayTooltip({ summon: on("x".repeat(64)), quickBubble: on("y".repeat(64)) }, { unread: true });
  assert.ok(long.startsWith("DeskPet: new reply to read"), "never cut off by long shortcuts");
  assert.equal(trayTooltip({ summon: off, quickBubble: off }), "DeskPet: Dinosaurio", "unchanged without unread replies");
});

test("the Quick Bubble shows a waiting reply as a banner before the thread (approved design B)", () => {
  const banner = bubble.indexOf('<div className="qb-unread" role="status">');
  assert.ok(banner > 0, "a polite status banner");
  assert.ok(banner < bubble.indexOf('className="qb-thread"'), "it comes before the reply on screen");
  assert.match(bubble, /<strong>New reply<\/strong> · \{elsewhere\.rows\[0\]\.title\}/);
  assert.match(bubble, /onClick=\{\(\) => void bridge\.openUnread\(\)\}>Open</);
  assert.match(rule(".qb-unread"), /background: var\(--dp-surface-2\);/);
  assert.match(css.slice(css.lastIndexOf("@media (forced-colors: active)", css.indexOf("/* Quick Bubble (Issue #17"))), /\.qb-unread \{\s+border: 1px solid CanvasText;/);
});
