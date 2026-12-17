import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { withIpcLiterals } from "../../tests/support/ipc-routes.mjs";
import { readRendererStyles } from "../../tests/support/renderer-css.mjs";
import { QUICK_WIDTH } from "../desktop/geometry.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..");
const read = (...parts) => readFileSync(path.join(root, ...parts), "utf8");
const main = withIpcLiterals(read("src", "main", "index.ts"));
const windowPolicy = read("src", "main", "window-policy.ts");
const petPreload = withIpcLiterals(read("src", "preload", "pet.ts"));
const panelPreload = withIpcLiterals(read("src", "preload", "panel.ts"));
const bubble = read("src", "renderer", "QuickBubble.tsx");
const shortcuts = read("src", "desktop", "shortcut-registry.mjs");
const petMain = read("src", "renderer", "pet-main.tsx");
const place = read("src", "renderer", "bubble-place.ts");
const desktopBubble = read("src", "renderer", "DesktopBubble.tsx");
const css = readRendererStyles();

const channels = (source) => [...source.matchAll(/"(deskpet:[a-z-]+)"/g)].map((match) => match[1]);
const route = (channel) => {
  const start = main.indexOf(`channel: "${channel}"`);
  assert.ok(start > 0, `${channel} is routed`);
  return main.slice(start, main.indexOf("\n    },", start));
};

test("the pet preload exposes exactly the old calls plus the narrow Quick Bubble ones", () => {
  assert.deepEqual([...new Set(channels(petPreload))].sort(), [
    "deskpet:focus-quick-composer",
    "deskpet:get-snapshot",
    "deskpet:move-pet",
    "deskpet:open-panel",
    // Open the panel's chat on the focused conversation's problem (no input). It starts nothing.
    "deskpet:open-problem",
    // Open the panel on an unread reply (no input), and report replies the open
    // bubble shows (ids only; main checks the pet window's focus itself).
    "deskpet:open-unread",
    "deskpet:pet-close-panel",
    "deskpet:pet-layout",
    "deskpet:quick-cancel",
    "deskpet:quick-mark-seen",
    "deskpet:quick-send",
    // Open the panel on a waiting command request (no input). It cannot answer one.
    "deskpet:review-request",
    "deskpet:set-passthrough",
    "deskpet:set-quick-bubble",
    "deskpet:snapshot",
  ]);
  assert.doesNotMatch(petPreload, /require\(|child_process|\bfs\b|shell|openExternal|process\.env/);
});

test("the pet preload forwards only the fields each Quick Bubble call needs", () => {
  assert.match(petPreload, /"deskpet:set-quick-bubble", \{ open: open === true \}/);
  assert.match(petPreload, /"deskpet:quick-send", \{\s+conversationId: payload\?\.conversationId,\s+text: payload\?\.text,\s+\}/);
  assert.match(petPreload, /"deskpet:quick-cancel", \{ conversationId: payload\?\.conversationId \}\)/);
});

test("only the pet window may use the Quick Bubble routes, and the panel preload cannot", () => {
  for (const channel of ["deskpet:set-quick-bubble", "deskpet:quick-send", "deskpet:quick-cancel"]) {
    assert.match(route(channel), /windows: \(\) => \[petWindow\]/, channel);
    assert.equal(panelPreload.includes(channel), false, `${channel} is not a panel call`);
  }
  assert.match(route("deskpet:quick-send"), /dispatchIpc\(controller, "quick-send-prompt", payload\)/);
  assert.match(route("deskpet:quick-cancel"), /dispatchIpc\(controller, "quick-cancel", payload\)/);
  assert.match(route("deskpet:set-quick-bubble"), /dispatchIpc\(controller, "set-quick-bubble", payload\)/);
  // The panel keeps its own send and cancel, and the pet window still cannot reach them.
  assert.match(route("deskpet:send-prompt"), /windows: \(\) => \[panelWindow\]/);
  assert.match(route("deskpet:cancel"), /windows: \(\) => \[panelWindow\]/);
});

test("the pet window can close the panel only through a fixed, input-free route", () => {
  const close = route("deskpet:pet-close-panel");
  assert.match(close, /windows: \(\) => \[petWindow\]/);
  assert.match(close, /dispatchIpc\(controller, "set-panel-open", \{ open: false \}\)/, "the payload is fixed in the main process");
  assert.match(close, /if \(!snapshot\.panelOpen\) panelWindow\?\.hide\(\)/);
  assert.match(petPreload, /closePanel: \(\) => ipcRenderer\.invoke\("deskpet:pet-close-panel"\)/, "no renderer-supplied fields");
  // Closing the panel is never a cancel.
  assert.doesNotMatch(close, /cancel/);
});

test("every route still checks the sender, and the security flags are unchanged", () => {
  assert.match(main, /assertSender\(event, route\.windows\(\)\)/);
  const flags = main.match(/contextIsolation: true,\s+nodeIntegration: false,\s+sandbox: true,\s+webSecurity: true/g) ?? [];
  assert.equal(flags.length, 2, "pet and panel windows");
  assert.doesNotMatch(main, /nodeIntegration: true|contextIsolation: false|sandbox: false|webSecurity: false/);
});

test("the main process takes focus only when the bubble opens and never auto-approves anything", () => {
  assert.match(main, /after: \(snapshot\) => syncPetFocus\(snapshot\.quickBubbleOpen === true\)/);
  const focus = main.slice(main.indexOf("function syncPetFocus"), main.indexOf("function wireContents"));
  assert.match(focus, /if \(open\) petWindow\.focus\(\)/);
  // Every desktop bubble (needs you, a problem, hello, a reply) takes the same room.
  assert.match(main, /presence\?\.setBubbles\(\{[\s\S]*?preview: desktopBubbleMayShow\(snapshot\),\s+quick: snapshot\.quickBubbleOpen === true/);
  assert.doesNotMatch(main + bubble + petMain, /allow_once|allow_always|autoApprove|approvePermission/i);
});

test("the pet window is still shown without focus and starts click-through", () => {
  assert.match(main, /win\.setIgnoreMouseEvents\(true, \{ forward: true \}\);\s+if \(!presence\?\.isHidden\(\)\) win\.showInactive\(\)/);
});

test("Esc, outside clicks and blur only hide the bubble; Stop is the one place that cancels", () => {
  assert.equal((petMain.match(/\.cancel\(/g) ?? []).length, 0, "pet-main never cancels");
  assert.equal((bubble.match(/bridge\.cancel\(/g) ?? []).length, 1, "only the Stop handler cancels");
  assert.match(bubble, /async function onStop\(\)[\s\S]*bridge\.cancel\(/);
  const dismiss = petMain.slice(petMain.indexOf("const dismiss"), petMain.indexOf("const onKey"));
  assert.equal(dismiss.trim(), "const dismiss = () => void api?.setQuickBubble(false);");
  assert.match(petMain, /shouldDismissOnKey\(event\)/);
  assert.match(petMain, /document\.addEventListener\("pointerdown", onPointer, true\)/);
  assert.match(petMain, /createBlurGuard\(/);
  assert.match(petMain, /window\.addEventListener\("blur", guard\.onBlur\)/);
  assert.match(petMain, /window\.addEventListener\("focus", guard\.onFocus\)/);
  assert.match(petMain, /guard\.dispose\(\)/, "a pending blur check is cleared when the bubble closes or reopens");
});

test("a failed Stop re-enables the button, and leaving the bubble restores click-through", () => {
  const stop = bubble.slice(bubble.indexOf("async function onStop()"), bubble.indexOf("const { notice, error }"));
  assert.match(stop, /cancelOutcome\(await bridge\.cancel\(/);
  assert.match(stop, /cancelOutcome\(undefined, \{ threw: true \}\)/);
  assert.match(stop, /if \(!outcome\.ok\) \{[\s\S]*setStopping\(false\)/, "a failure clears the pending state");
  assert.match(petMain, /document\.addEventListener\("pointermove", onMove, true\)/, "the stage ignores pointer events, so the document tracks leaving the bubble");
  assert.match(petMain, /document\.documentElement\.addEventListener\("pointerleave", onLeave\)/);
  assert.match(petMain, /shouldPassThrough\(\{ insideBubble, overCat, dragging: drag\.current !== null \}\)/);
});

test("the composer takes focus only from the person's click or main's explicit shortcut request", () => {
  assert.doesNotMatch(bubble, /autoFocus/);
  assert.doesNotMatch(petMain, /autoFocus/);
  const focusCalls = bubble.match(/\.focus\(\)/g) ?? [];
  assert.equal(focusCalls.length, 2, "the requested focus and the draft restore after a failed send");
  assert.match(bubble, /if \(!focusRequest\) return undefined;/);
  assert.match(petMain, /setFocusRequest\(click\.focusComposer\)/);
  // Besides the click, the only other request is main's, after the global shortcut.
  assert.equal((petMain.match(/setFocusRequest\(true\)/g) ?? []).length, 1, "exactly one non-click request");
  assert.match(petMain, /api\?\.onFocusComposer\(function requestComposerFocus\(\) \{\s+flushSync\(\(\) => setFocusRequest\(true\)\);\s+\}\)/,
    "committed synchronously, so the request cannot wait behind React's scheduler");
  // Snapshots never carry focus intent.
  assert.doesNotMatch(petMain, /snapshot[^;\n]*setFocusRequest|setFocusRequest\([^)]*snapshot/);
});

test("main asks the pet page for focus only from the Quick Bubble shortcut path", () => {
  const sends = main.match(/send\("deskpet:focus-quick-composer"\)/g) ?? [];
  assert.equal(sends.length, 1, "one place sends the request");
  const requester = main.slice(main.indexOf("const composerFocus = createComposerFocusRequest"), main.indexOf("function focusQuickComposer"));
  assert.match(requester, /send\("deskpet:focus-quick-composer"\)/);
  assert.match(requester, /isOpen: \(\) => controller\.snapshot\(\)\.quickBubbleOpen === true/);
  const focus = main.slice(main.indexOf("function focusQuickComposer"), main.indexOf("function keepPanelDraft"));
  assert.match(focus, /syncPetFocus\(true\);\s+composerFocus\.request\(\);/);
  // It is used only as the shortcut's focusComposer effect, never from broadcast or snapshots.
  assert.equal((main.match(/focusQuickComposer/g) ?? []).length, 2, "declared once and wired once");
  assert.match(main, /focusComposer: focusQuickComposer/);
  assert.equal((main.match(/composerFocus\.request\(\)/g) ?? []).length, 1);
  const broadcastFn = main.slice(main.indexOf("function broadcast"), main.indexOf("function sendPetLayout"));
  assert.doesNotMatch(broadcastFn, /focus/i);
  // The shortcut summons without activating; focus is requested only after the bubble opened.
  assert.match(main, /presence\.summon\(\{ source: "quick-bubble-shortcut", activate: false \}\)/);
  // The pet preload's focus channel takes no data and the panel preload does not have it.
  assert.match(petPreload, /ipcRenderer\.on\("deskpet:focus-quick-composer", \(\) => focusRequest\.fire\(\)\);/, "no data from main is read");
  assert.match(petPreload, /return focusRequest\.subscribe\(\(\) => callback\(\)\);/, "the page's callback gets no arguments either");
  assert.equal(panelPreload.includes("deskpet:focus-quick-composer"), false);
});

test("a focus request waits for the pet page to load, so a startup press is not lost (Codex P2)", () => {
  const pet = main.slice(main.indexOf("function createPetWindow"), main.indexOf("function createPanelWindow"));
  // A new window has no page yet; any (re)load or a crashed renderer holds requests again.
  assert.match(pet, /composerFocus\.loading\(\);/);
  assert.match(pet, /on\("did-start-loading", \(\) => composerFocus\.loading\(\)\)/);
  assert.match(pet, /on\("render-process-gone", \(\) => composerFocus\.loading\(\)\)/);
  // Delivered after the snapshot, so the page already knows the bubble is open.
  const loaded = pet.slice(pet.indexOf('on("did-finish-load"'));
  assert.ok(loaded.indexOf('send("deskpet:snapshot"') < loaded.indexOf("composerFocus.loaded()"));
});

test("the composer focuses in the commit that sets the request, not in a deferrable passive effect", () => {
  const effect = bubble.slice(bubble.indexOf("if (!focusRequest) return undefined;") - 200, bubble.indexOf("if (!focusRequest) return undefined;"));
  assert.match(effect, /useLayoutEffect\(\(\) => \{\s*$/, "a passive useEffect can wait for an unrelated later event after an IPC update");
  assert.doesNotMatch(bubble, /requestAnimationFrame\(\(\) => \{\s+inputRef\.current\?\.focus\(\);\s+onFocusDone/);
});

test("a focus request that reaches the page before its first snapshot survives the first closed render", () => {
  // Only a real open -> closed transition drops a pending request; the initial closed render does not.
  assert.match(petMain, /if \(!quickOpen\) \{\s+if \(wasOpen\.current\) setFocusRequest\(false\);\s+wasOpen\.current = false;/);
  assert.match(petMain, /wasOpen\.current = true;/);
  assert.doesNotMatch(petMain, /if \(!quickOpen\) \{\s+setFocusRequest\(false\);/);
});

test("the pet page pins Dinosaurio with constants, so a bubble never moves him", () => {
  assert.match(petMain, /const catStyle: CSSProperties = \{ marginLeft: -FRAME_WIDTH \/ 2, top: PET_CAT_TOP \};/);
  // Nothing about the cat's position depends on the layout IPC or the snapshot.
  const catLine = petMain.slice(petMain.indexOf("const catStyle"), petMain.indexOf("\n", petMain.indexOf("const catStyle")));
  assert.doesNotMatch(catLine, /layout|quick|snapshot|bottom/);
  // Every bubble is placed from the cat's frame, not from the window's edges, by one helper.
  assert.match(place, /bottom: `calc\(100% - \$\{PET_CAT_TOP \+ FRAME_HEIGHT - place\.inset\}px\)`/);
  assert.match(place, /top: PET_CAT_TOP \+ place\.inset/);
  assert.match(bubble, /bubblePlaceStyle\(layout\)/);
  assert.match(desktopBubble, /style: bubblePlaceStyle\(place\)/);
  assert.match(petMain, /place=\{layout\.bubble \?\? UNPLACED_BUBBLE\}/);
  // No transition or animation that would only hide a jump.
  const petCss = css.slice(css.indexOf(".pet-cat {"), css.indexOf("}", css.indexOf(".pet-cat {")));
  assert.doesNotMatch(petCss, /transition|animation/);
});

test("the panel reports only whether it holds a draft, and only the panel may report it", () => {
  assert.match(panelPreload, /ipcRenderer\.send\("deskpet:panel-draft", present === true\)/);
  assert.equal(petPreload.includes("deskpet:panel-draft"), false);
  const handler = main.slice(main.indexOf('ipcMain.on("deskpet:panel-draft"'), main.indexOf("function installHandlers"));
  assert.match(handler, /assertSender\(event, \[panelWindow\]\)/);
  assert.match(handler, /if \(typeof present !== "boolean"\) return;/);
  assert.match(main, /send\("deskpet:keep-panel-draft"\)/);
  assert.equal(petPreload.includes("deskpet:keep-panel-draft"), false);
});

test("the Quick Bubble shortcut is registered after the others, never over them, and unregistered on quit", () => {
  // Order and duplicate refusal are exercised in shortcut-registry.test.mjs; this pins the wiring.
  assert.match(shortcuts, /const ORDER = \[ShortcutAction\.SUMMON, ShortcutAction\.HISTORY, ShortcutAction\.QUICK_BUBBLE\]/);
  const release = main.slice(main.indexOf("async function releaseDesktopPresence"), main.indexOf("async function quitApp"));
  assert.match(release, /quickBubbleShortcut\.dispose\(\)/);
  assert.match(release, /shortcutRegistry\.release\(\)/);
  assert.match(main, /globalShortcut\.unregisterAll\(\)/, "will-quit still clears everything");
});

test("model text is plain text: no HTML injection in the bubble", () => {
  assert.doesNotMatch(bubble, /dangerouslySetInnerHTML|innerHTML|insertAdjacentHTML/);
  assert.doesNotMatch(bubble, /RichMessage/);
  assert.match(bubble, /bubbleText\(message\.content\)/);
  assert.match(bubble, /bubbleAlerts\(snapshot, actionError\)/, "one notice, no duplicated status error");
});

test("the bubble is interactive but the stage stays click-through, and the bubble blocks window drags", () => {
  assert.match(css, /\.pet-stage \{[^}]*pointer-events: none;/);
  assert.match(css, /\.quick-bubble \{[^}]*pointer-events: auto;/);
  assert.match(bubble, /onPointerDown=\{\(event\) => event\.stopPropagation\(\)\}/);
  assert.match(petMain, /closest\("\.speech-bubble, \.quick-bubble"\)/, "hit-testing treats the bubble as interactive");
  assert.match(petMain, /setPassthrough\(!overCat\(event\)\)/, "passthrough still follows hit-testing");
});

test("the bubble draft lives outside the bubble so closing it keeps the text", () => {
  assert.match(petMain, /const \{ text: draft, setText: setDraft, putBackUnsent, shows \} = useConversationDraft\(/);
  assert.doesNotMatch(bubble, /useState\(draft|useState<string>/);
});

test("layout constants agree between the main process, the renderer and the CSS", () => {
  assert.equal(QUICK_WIDTH, 340);
  assert.match(css, /\.quick-bubble \{[^}]*width: 340px;/);
  assert.match(css, /\.speech-bubble \{[^}]*width: 340px;/);
  assert.match(place, /marginLeft: place\.offsetX - QUICK_WIDTH \/ 2/);
  assert.match(css, /\.qb-thread \{[^}]*max-height: 132px;/);
});

test("the bubble honors forced colors and reduced motion", () => {
  // The Quick Bubble section's own forced-colors block (the interactive approval section follows it).
  const section = css.slice(css.indexOf("/* Quick Bubble (DESIGN 6.10"), css.indexOf("/* Interactive approval (DESIGN 6.5"));
  const forced = section.slice(section.lastIndexOf("@media (forced-colors: active)"));
  assert.match(forced, /\.quick-bubble/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s+\.qb-ring \{\s+animation: none;/);
  assert.match(css, /--qb-pointer-x/);
});

test("the production CSP is untouched and the bubble needs no inline script or remote font", () => {
  const prod = windowPolicy.slice(windowPolicy.indexOf("const PROD_CSP"), windowPolicy.indexOf("]", windowPolicy.indexOf("const PROD_CSP")));
  assert.match(prod, /"default-src 'self'"/);
  assert.match(prod, /"script-src 'self'"/);
  assert.match(prod, /"connect-src 'self'"/);
  assert.doesNotMatch(prod, /unsafe-eval|script-src[^"]*unsafe-inline/);
  assert.doesNotMatch(bubble, /<script|eval\(|new Function|https?:\/\//);
  assert.doesNotMatch(css.slice(css.indexOf("Quick Bubble (DESIGN 6.10")), /url\(|@import/);
});

test("the bubble has labels for assistive tech and no fake agent states", () => {
  assert.match(bubble, /role="dialog"/);
  assert.match(bubble, /aria-label="Message Dinosaurio"/);
  assert.match(bubble, /aria-label=\{stopping \? "Stopping…" : "Stop reply"\}/);
  // Progress text comes from the snapshot only. No timers or invented steps.
  assert.doesNotMatch(bubble, /setInterval|setTimeout|Math\.random|reconnect|Reconnecting|Resum/i);
});
