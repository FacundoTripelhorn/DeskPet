import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { withIpcLiterals } from "../../tests/support/ipc-routes.mjs";
import { readRendererStyles } from "../../tests/support/renderer-css.mjs";
import { trayTooltip } from "../desktop/shortcut.mjs";
import { BADGE_SIZE } from "../pet/badge-anchor.mjs";

/* The unread marker and the routes that read replies, checked at their boundaries. */

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..");
const read = (...parts) => readFileSync(path.join(root, ...parts), "utf8");
const main = withIpcLiterals(read("src", "main", "index.ts"));
const tray = read("src", "main", "tray.ts");
const petPreload = withIpcLiterals(read("src", "preload", "pet.ts"));
const panelPreload = withIpcLiterals(read("src", "preload", "panel.ts"));
const petMain = read("src", "renderer", "pet-main.tsx");
const panelMain = read("src", "renderer", "panel-main.tsx");
const bubble = read("src", "renderer", "QuickBubble.tsx");
const css = readRendererStyles();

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

test("the badge is placed from each drawn frame, never from per-pet constants (approved design E)", () => {
  const dino = read("src", "renderer", "Dinosaurio.tsx");
  // Every frame drawn reports its anchor, computed from that frame's own pixels and cached.
  // Mirrored while he walks left, the anchor comes from the same pixels flipped.
  assert.match(dino, /drawFrame\(canvas, context, image, mirrored\.current\);\s+onAnchor\.current\?\.\(anchorFor\(file, mirrored\.current\)\);/);
  const cache = read("src", "renderer", "sprite-cache.ts");
  assert.match(cache, /const pixels = context\.getImageData\(0, 0, scratch\.width, scratch\.height\);\s+anchor = badgeAnchor\(mirrored \? mirrorImage\(pixels\) : pixels\);/);
  // The page moves its own element; it does not re-render per frame.
  assert.match(read("src", "renderer", "use-badge-anchor.ts"), /badge\.style\.left = `\$\{anchor\.x\}px`;\s+badge\.style\.top = `\$\{anchor\.y\}px`;/);
  assert.match(petMain, /const \{ onAnchor, setBadge \} = useBadgeAnchor\(\);/);
  assert.doesNotMatch(petMain, /UNREAD_MARK|setState\([^)]*anchor/);
  // Size agrees between the rule and the stylesheet.
  assert.equal(BADGE_SIZE, 18);
  assert.match(rule(".pet-badge"), /min-width: 18px;\s+height: 18px;/);
});

test("the badge is decoration: inside the pet's frame layer, never clickable, the count also in words", () => {
  // Approved D2: the same badge reads "!" in the state colour while a command waits.
  assert.match(petMain, /\{badge && !quickOpen && <span ref=\{setBadge\} className=\{needsCount > 0 \? "pet-badge pet-badge-needs" : "pet-badge"\} aria-hidden="true">\{badge\}<\/span>\}/);
  const at = petMain.indexOf('"pet-badge pet-badge-needs"');
  assert.doesNotMatch(petMain.slice(at - 200, at + 120), /onClick|onPointer|tabIndex/);
  assert.match(rule(".pet-badge"), /pointer-events: none;/);
  // Passthrough still comes only from the bubbles and the pet's pixels.
  assert.match(petMain, /closest\("\.speech-bubble, \.quick-bubble"\)/);
  assert.doesNotMatch(petMain, /closest\([^)]*pet-badge/);
  assert.match(petMain, /label=\{description \? `Dinosaurio, a golden cat\. \$\{description\}` : undefined\}/);
});

test("the badge follows unread state only: not previews, not the bubble timeout", () => {
  assert.match(petMain, /const unreadTotal = snapshot\?\.unread\?\.total \?\? 0;/);
  // "!" while a command waits for an answer (approved D2), else the unread count.
  assert.match(petMain, /const badge = needsCount > 0 \? "!" : badgeLabel\(unreadTotal\);/);
  assert.match(petMain, /const needsCount = snapshot\?\.needsYou\?\.count \?\? 0;/);
  assert.doesNotMatch(petMain, /desktopPreviews/);
});

test("the badge has no motion of its own, honors forced colors, and never pulses", () => {
  const section = css.slice(css.indexOf("/* Unread replies (DESIGN 6.14"), css.indexOf("/* Quick Bubble (DESIGN 6.10"));
  assert.ok(section.length > 0);
  assert.match(rule(".pet-badge"), /animation: pet-unread-in 0s linear 450ms both;/);
  const keyframes = section.slice(section.indexOf("@keyframes pet-unread-in"), section.indexOf(".unread-dot"));
  assert.match(keyframes, /from \{ visibility: hidden; \}\s+to \{ visibility: visible; \}/);
  assert.doesNotMatch(keyframes, /opacity|scale|transform|translate/);
  assert.doesNotMatch(section, /infinite|alternate|transition/);
  const forced = section.slice(section.indexOf("@media (forced-colors: active)"));
  assert.match(forced, /\.pet-badge \{\s+forced-color-adjust: none;\s+background: Highlight;\s+color: HighlightText;/);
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
  assert.match(panelMain, /overlay: coversChat\(panelViewRef\.current\.view\)/);
  assert.match(panelMain, /onScreen\.readOnly \? \(current\.viewing\?\.unreadMessageIds \?\? \[\]\) : \(current\.conversation\.unreadMessageIds \?\? \[\]\)/);
  assert.match(panelMain, /reporter\.current\?\.report\(onScreen\.id, seen\)/);
  assert.match(bubble, /bubbleReadableReplies\(snapshot\)/);
  assert.match(bubble, /reporter\.current\?\.report\(snapshot\.conversation\.id, ids\)/);
  const tracking = read("src", "renderer", "read-tracking.mjs");
  const bubbleSeen = bubble.slice(bubble.indexOf("// A short finished reply the open bubble shows whole"), bubble.indexOf("const elsewhere"));
  assert.ok(bubbleSeen.length > 0);
  assert.doesNotMatch(tracking + bubbleSeen, /setTimeout|setInterval|requestAnimationFrame/);
  // Explicit fallbacks exist where people look for them.
  const strips = read("src", "renderer", "AttentionStrips.tsx");
  assert.match(strips, />Mark as read</);
  assert.match(strips, />Mark all as read</);
  assert.match(read("src", "renderer", "HistoryRow.tsx"), /onMarkRead\(item\.id\)/);
  assert.match(strips, /<div className="unread-live" role="status">/);
  // The strips under the header live in PanelStrips; the unread one still gets the shown conversation.
  assert.match(panelMain, /<PanelStrips snapshot=\{snapshot\} [^>]*shownId=\{shown\.id\}/);
  assert.match(read("src", "renderer", "PanelStrips.tsx"), /<UnreadStrip snapshot=\{snapshot\} shownId=\{shownId\}/);
});

test("the tray is the route to an unread reply while Dinosaurio is hidden", () => {
  assert.match(tray, /\{ label: "Read New Reply", click: \(\) => actions\.openUnread\(\) \}/);
  assert.match(tray, /\{ label: "Mark All Replies as Read", click: \(\) => actions\.markAllRead\(\) \}/);
  assert.match(tray, /const unreadItems: MenuItemConstructorOptions\[\] = next\.unread/);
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
  assert.match(css.slice(css.lastIndexOf("@media (forced-colors: active)", css.indexOf("/* Quick Bubble (DESIGN 6.10"))), /\.qb-unread \{\s+border: 1px solid CanvasText;/);
});

test("the panel re-checks visible replies whenever the chat list resizes", () => {
  const observer = panelMain.slice(panelMain.indexOf("new ResizeObserver(() => {"), panelMain.indexOf("observer.observe(node);"));
  assert.match(observer, /if \(action === ResizeAction\.BOTTOM\) \{\s+node\.scrollTop = node\.scrollHeight;\s+\}[\s\S]*checkSeen\.current\(\);/,
    "after keeping the reader's place, a resize that reveals a reply's end reads it");
  assert.match(panelMain, /observer\.observe\(node\);\s+for \(const child of node\.children\) observer\.observe\(child\);/,
    "streaming tool-step growth is observed even if the chat scroller itself stays the same size");
});

test("the Quick Bubble re-checks visible replies whenever its thread resizes", () => {
  const effect = bubble.slice(bubble.indexOf("const observer = new ResizeObserver("), bubble.indexOf("}, [model.empty]);"));
  assert.match(effect, /new ResizeObserver\(\(\) => checkSeen\.current\(\)\);\s+observer\.observe\(node\);\s+return \(\) => observer\.disconnect\(\);/);
  // \s+ rather than a literal "\n": Windows checkouts use CRLF line endings (CI runs there).
  assert.match(bubble, /const node = threadRef\.current;\s+if \(!node \|\| typeof ResizeObserver/, "it observes the thread itself");
});
