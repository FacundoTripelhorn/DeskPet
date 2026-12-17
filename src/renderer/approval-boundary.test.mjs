import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { withIpcLiterals } from "../../tests/support/ipc-routes.mjs";
import { readRendererStyles } from "../../tests/support/renderer-css.mjs";
import { APPROVAL_ARM_MS as CONTROLLER_ARM_MS } from "../app/controller.mjs";
import {
  APPROVAL_ARM_MS,
  approvalFolder,
  approvalsForMessage,
  visibleCharacters,
  commandSegments,
  hasHiddenCharacters,
  needsYouDescription,
  shortCommand,
} from "./approval-view.mjs";
import { panelStatus } from "./connection.mjs";

/* What the card shows, and which window can answer, checked at their boundaries. */

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..");
const read = (...parts) => readFileSync(path.join(root, ...parts), "utf8");
const main = withIpcLiterals(read("src", "main", "index.ts"));
const petPreload = withIpcLiterals(read("src", "preload", "pet.ts"));
const panelPreload = withIpcLiterals(read("src", "preload", "panel.ts"));
const petMain = read("src", "renderer", "pet-main.tsx");
const desktopBubble = read("src", "renderer", "DesktopBubble.tsx");
const desktopRule = read("src", "renderer", "desktop-bubble.mjs");
const panelMain = read("src", "renderer", "panel-main.tsx");
const approvalCards = read("src", "renderer", "use-approval-cards.ts");
const panelCommands = read("src", "renderer", "use-panel-commands.ts");
const bubble = read("src", "renderer", "QuickBubble.tsx");
const card = read("src", "renderer", "PermissionCard.tsx");
const css = readRendererStyles();

const route = (channel) => {
  const start = main.indexOf(`channel: "${channel}"`);
  assert.ok(start > 0, `${channel} is routed`);
  return main.slice(start, main.indexOf("\n    },", start));
};

test("hidden characters in a command are shown, never dropped or rendered invisibly", () => {
  const command = "git log -5 \u202e\n&& echo\tdone\r\u00a0x\u200by\u2066z\ufeff";
  const segments = commandSegments(command);
  const markers = segments.filter((segment) => segment.hidden).map((segment) => segment.code);
  assert.deepEqual(markers, ["U+202E", "U+0009", "U+000D", "U+00A0", "U+200B", "U+2066", "U+FEFF"]);
  // Every original character is accounted for: plain text verbatim, the rest as one marker each.
  const plain = segments.filter((segment) => !segment.hidden).map((segment) => segment.text).join("");
  assert.equal(plain.length + markers.length, [...command].length);
  assert.ok(segments.some((segment) => !segment.hidden && segment.text.includes("\n")), "a line feed stays a line break");
  assert.equal(hasHiddenCharacters("npm test"), false);
  assert.equal(hasHiddenCharacters("npm\u200b test"), true);
  // Plain commands are untouched, however long.
  const long = `echo ${"a".repeat(5000)}`;
  assert.deepEqual(commandSegments(long), [{ text: long, hidden: false }]);
});

test("the short line for the bubbles keeps markers and is shortened only there", () => {
  assert.equal(shortCommand("npm test"), "npm test");
  assert.equal(shortCommand("a\nb"), "a ⏎ b");
  assert.equal(shortCommand("rm -rf \u202e/", 48), "rm -rf ⟨U+202E⟩/");
  assert.equal(shortCommand("x".repeat(60), 10), `${"x".repeat(9)}…`);
});

test("the renderer's arming delay is the one main enforces", () => {
  assert.equal(APPROVAL_ARM_MS, CONTROLLER_ARM_MS);
  assert.ok(APPROVAL_ARM_MS >= 500);
});

test("cards go under the reply that asked; a request whose reply is off screen still shows", () => {
  const approvals = [{ requestId: "a", messageId: "m1" }, { requestId: "b", messageId: "gone" }];
  const shown = new Set(["m1", "m2"]);
  assert.deepEqual(approvalsForMessage(approvals, "m1", shown).map((x) => x.requestId), ["a"]);
  assert.deepEqual(approvalsForMessage(approvals, "m2", shown), []);
  assert.deepEqual(approvalsForMessage(approvals, null, shown).map((x) => x.requestId), ["b"]);
  assert.deepEqual(approvalsForMessage(undefined, null, shown), []);
});

test("the status line says Needs you while a command waits; the explanation never calls the folder a boundary", () => {
  const base = { setup: null, phase: "working", messages: [], activity: null, cli: { available: true }, auth: { checked: true, authenticated: true }, error: null };
  assert.deepEqual(panelStatus({ ...base, approvals: [{}] }), { text: "Needs you", tone: "needs" });
  assert.notEqual(panelStatus({ ...base, approvals: [] }).text, "Needs you");
  assert.match(css, /\.header-status-needs \.header-status-dot \{ background: var\(--dp-state\); \}/);
  assert.equal(approvalFolder({ projectDirectory: "C:\\code\\deskpet" }), "C:\\code\\deskpet");
  assert.equal(approvalFolder({ projectDirectory: null }), "DeskPet's General chat folder");
  assert.match(card, /A command can read and change files there\{" "\}\s+<b>and anywhere else your account can reach<\/b>; the folder doesn't limit it\./);
  // (The panel's context menu already says a folder is "not a filesystem sandbox"; that stays.)
  assert.doesNotMatch(card + bubble + petMain, /sandbox|confined to|only inside|safe to (run|allow)/i);
  assert.equal(needsYouDescription(0), null);
  assert.equal(needsYouDescription(1), "Cursor is waiting for you to allow or deny a command.");
  assert.equal(needsYouDescription(3), "Cursor is waiting for you to allow or deny 3 commands.");
});

test("the card: exact command, two explicit buttons, nothing focused or answered by itself", () => {
  assert.match(card, /<pre className="permission-command" aria-label="Command"><ExactText text=\{approval\.command\} \/><\/pre>/);
  // Every other field is shown the same exact way: whitespace kept, hidden characters marked.
  assert.match(card, /<dt><ExactText text=\{name\} \/><\/dt>/);
  assert.match(card, /<dd><ExactText text=\{text\} \/><\/dd>/);
  assert.match(css, /\.permission-detail dt \{[^}]*white-space: pre-wrap;[^}]*\}/s);
  assert.match(card, /function ExactText[\s\S]*commandSegments\(text\)[\s\S]*className="permission-hidden"/);
  assert.match(css, /\.permission-detail dd \{[^}]*white-space: pre-wrap;[^}]*\}/s);
  assert.match(card, />Run a command\?<\/h3>/);
  assert.match(card, /\{answering === "allow" \? "Allowing…" : "Allow once"\}/);
  assert.match(card, /\{answering === "deny" \? "Denying…" : "Deny"\}/);
  assert.match(card, /Typing below won't answer this/);
  assert.doesNotMatch(card, /autoFocus|\.focus\(|tabIndex=\{-1\}|Always|always allow|allow-always|allow_always/i);
  assert.match(card, /role="group" aria-labelledby=\{titleId\} aria-describedby=\{whyId\}/);
  // Allow once does nothing until armed, and answers go out one at a time.
  assert.match(card, /if \(answeringRef\.current\) return;\s+if \(decision === "allow" && !armed\) return;\s+answeringRef\.current = true;/);
  assert.match(card, /aria-disabled=\{allowBlocked\}/);
  assert.match(card, /const allowBlocked = !armed \|\| answering !== null;/);
  // A held key's auto-repeat never presses a button.
  assert.match(card, /if \(event\.repeat\) event\.preventDefault\(\);/);
  assert.equal((card.match(/onKeyDown=\{onKeyDown\}/g) ?? []).length, 2);
  // Arming restarts whenever the window regains focus, and drops when it loses it.
  assert.match(card, /window\.addEventListener\("focus", onFocus\);\s+window\.addEventListener\("blur", onBlur\);/);
  assert.match(card, /setTimeout\(\(\) => setArmed\(document\.hasFocus\(\)\), Math\.max\(0, due\)\)/);
});

test("a card is revealed once it is really on screen, and again after an overlay closes", () => {
  const start = approvalCards.indexOf("const revealedApprovals = useRef");
  assert.ok(start > 0);
  const effect = approvalCards.slice(start, approvalCards.indexOf("interface ApprovalPresence"));
  // Retried when Settings, History or a saved conversation stops covering the conversation.
  assert.match(effect, /\}, \[approvalKey, coverKey\]\);/);
  assert.match(panelMain, /coverKey: `\$\{view\}:\$\{snapshot\?\.viewing\?\.id \?\? ""\}`/);
  assert.match(approvalCards, /const cardFor = \(chat: HTMLElement, requestId: string\) => chat\.querySelector\(`\[data-request-id="\$\{requestId\}"\]`\);/);
  // Marked revealed only after its card was found and scrolled to.
  assert.match(effect, /if \(!chat \|\| !node\) return;[\s\S]*?const fits = node\.getBoundingClientRect\(\)\.height <= chat\.clientHeight;/);
  assert.match(effect, /const hiddenAtBottom = node\.getBoundingClientRect\(\)\.top - remainingScroll < chat\.getBoundingClientRect\(\)\.top;/);
  assert.match(effect, /const pauseFollowing = !fits \|\| hiddenAtBottom;[\s\S]*?follow\.current\?\.approvalRevealed\(\{[\s\S]*?pauseFollowing,\s+\}\);\s+node\.scrollIntoView\(\{ block: fits \? "end" : "start" \}\);\s+for \(const id of pending\) \{\s+if \(cardFor\(chat, id\)\) revealedApprovals\.current\.add\(id\);/);
  assert.equal((effect.match(/revealedApprovals\.current\.add\(/g) ?? []).length, 1);
});

test("Enter in the composer never answers a card; only the card's buttons call answerPermission", () => {
  assert.equal((panelMain.match(/api\?\.answerPermission\(/g) ?? []).length, 1);
  const handler = panelMain.slice(panelMain.indexOf("async function onAnswerPermission"), panelMain.indexOf("/** \"New reply below\""));
  assert.match(handler, /fingerprint: approval\.fingerprint,/);
  const composerKey = panelMain.slice(panelMain.indexOf("onKeyDown={(event) => {", panelMain.indexOf("<textarea")), panelMain.indexOf("/>", panelMain.indexOf("<textarea")));
  assert.match(composerKey, /shouldSendOnKey\(event\)[\s\S]*onSend\(\)/);
  assert.doesNotMatch(composerKey, /answer|approval|permission/i);
  // The panel's global key handler (Ctrl+K, Esc) never answers either.
  const keysStart = panelCommands.indexOf("function handlePanelKey(");
  assert.ok(keysStart > 0);
  const globalKeys = panelCommands.slice(keysStart);
  assert.match(globalKeys, /Escape/);
  assert.doesNotMatch(globalKeys, /answer|approval|permission/i);
  // Cards appear only for the live conversation, never a saved one being viewed.
  const uses = panelMain.match(/[^\n]*approvalsForMessage\(snapshot/g) ?? [];
  assert.equal(uses.length, 3, "two places render cards, one says the reply is waiting");
  for (const line of uses) assert.match(line, /!shown\.readOnly && approvalsForMessage\(/);
  assert.equal((panelMain.match(/<PermissionCard /g) ?? []).length, 2);
});

test("only the panel can answer: one route, the panel's sender, main's focus checks", () => {
  const answer = route("deskpet:answer-permission");
  assert.match(answer, /windows: \(\) => \[panelWindow\]/);
  assert.match(answer, /dispatchIpc\(controller, "answer-permission", payload, \{\s+isFocused: \(\) => windowShowing\(panelWindow\),\s+focusedSince: \(\) => \(windowShowing\(panelWindow\) \? panelFocusedAt : Number\.NaN\),\s+\}\)/);
  assert.equal((main.match(/"answer-permission"/g) ?? []).length, 1);
  // Focus time comes from the real window's events, and is lost on blur, hide and minimize.
  assert.match(main, /win\.on\("focus", \(\) => \{\s+panelFocusedAt = Date\.now\(\);/);
  assert.match(main, /for \(const lost of \["blur", "hide", "minimize"\] as const\)/);
  // The panel preload forwards exactly the four fields; no focus claim crosses the bridge.
  assert.match(panelPreload, /"deskpet:answer-permission", \{\s+conversationId: payload\?\.conversationId,\s+requestId: payload\?\.requestId,\s+decision: payload\?\.decision,\s+fingerprint: payload\?\.fingerprint,\s+\}\)/);
  // The pet window (Quick Bubble, desktop bubble, badge) has no way to answer.
  assert.equal(petPreload.includes("answer-permission"), false);
  assert.doesNotMatch(petMain + bubble, /answerPermission|answer-permission/);
  assert.match(petPreload, /reviewRequest: \(\) => ipcRenderer\.invoke\("deskpet:review-request"\)/);
  const review = route("deskpet:review-request");
  assert.match(review, /windows: \(\) => \[petWindow\]/);
  // Review closes Settings or History in the panel, so the card is what shows.
  assert.match(review, /after: \(\) => \{\s+notifyShowRequest\(\);\s+showPanel\(\);/);
  assert.match(main, /async function reviewRequest\(source: string\)[\s\S]*?controller\.reviewApprovals\(\);\s+notifyShowRequest\(\);\s+showPanel\(\);/);
  assert.match(main, /panelWindow\.webContents\.send\("deskpet:show-request"\)/);
  const show = panelCommands.slice(panelCommands.indexOf("api.onShowRequest("), panelCommands.indexOf("api.onOpenView("));
  assert.match(show, /dispatchView\(PanelAction\.REVEAL_CONVERSATION\)/);
  assert.doesNotMatch(show, /answer|approval|permission/i);
  assert.equal(panelPreload.includes("review-request"), false);
});

test("the Quick Bubble and the desktop only point to the panel (approved Q1, D1, D2)", () => {
  assert.match(bubble, /<div className="qb-unread qb-needs" role="status">/);
  assert.match(bubble, /<strong>Needs you<\/strong> · Run <code>\{shortCommand\(needs\.command, 32\)\}<\/code>\?/);
  assert.match(bubble, /onClick=\{\(\) => void bridge\.reviewRequest\(\)\}>Review</);
  // No surface shows Cursor's command raw, not even in a native tooltip.
  assert.match(bubble, /title=\{visibleCharacters\(needs\.command\)\}/);
  for (const source of [bubble, petMain, desktopBubble, card, panelMain]) {
    assert.doesNotMatch(source, /title=\{[^}]*\.command\}/);
  }
  assert.equal(visibleCharacters("a\u202eb\u200bc"), "a⟨U+202E⟩b⟨U+200B⟩c");
  assert.ok(bubble.indexOf('className="qb-unread qb-needs"') < bubble.indexOf('className="qb-thread"'), "it is the first row");
  assert.match(desktopBubble, /className=\{`\$\{shell\} speech-needs`\} onClick=\{act\(onReview\)\}/);
  assert.match(petMain, /onReview=\{\(\) => void api\.reviewRequest\(\)\}/);
  assert.match(desktopBubble, />Open to answer ›</);
  assert.match(desktopRule, /if \(snapshot\.needsYou\?\.desktop === true && !quickOpen\) \{/);
  // The badge stays decoration in the state colour; passthrough still comes only from bubbles.
  assert.match(css, /\.pet-badge\.pet-badge-needs \{\s+background: var\(--dp-state\);/);
  assert.match(petMain, /closest\("\.speech-bubble, \.quick-bubble"\)/);
});

test("approval presentation is a panel-only id report and cannot send a time", () => {
  const start = main.indexOf('ipcMain.on("deskpet:approval-presented"');
  assert.ok(start > 0, "the one-way report is installed");
  const handler = main.slice(start, main.indexOf("function installHandlers"));
  assert.match(handler, /assertSender\(event, \[panelWindow\]\)/);
  assert.match(handler, /dispatchIpc\(controller, "approval-presented", payload\)/);
  assert.equal(petPreload.includes("approval-presented"), false);
  assert.match(panelPreload, /ipcRenderer\.send\("deskpet:approval-presented", \{\s+conversationId: payload\?\.conversationId,\s+requestIds: payload\?\.requestIds,\s+\}\)/);
  assert.match(approvalCards, /api\.reportApprovalsPresented\(\{ conversationId, requestIds: \[\] \}\)/);
  assert.match(approvalCards, /reportApprovalsPresented[\s\S]*\}, \[api, approvalKey, hidden, conversationId, panelOpen\]\);/, "reopening the panel reports the cards again");
  assert.match(panelMain, /useApprovalPresence\(\{[\s\S]*?hidden: covered \|\| Boolean\(snapshot\?\.viewing\),\s+panelOpen: snapshot\?\.panelOpen,/);
  assert.doesNotMatch(panelPreload, /presentedAt|panelShownAt|Date\.now\(\)/);
});

test("approval styles use tokens, honor forced colors, and never animate", () => {
  const section = css.slice(css.indexOf("/* Interactive approval (DESIGN 6.5"));
  assert.ok(section.length > 0);
  assert.doesNotMatch(section, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|opacity|animation|transition|@keyframes/i);
  const forced = section.slice(section.indexOf("@media (forced-colors: active)"));
  assert.match(forced, /\.permission-card,\s+\.permission-command,\s+\.qb-needs \{\s+border: 1px solid CanvasText;/);
  assert.match(forced, /\.permission-hidden \{\s+forced-color-adjust: none;\s+background: Mark;\s+color: MarkText;/);
  assert.match(section, /\.permission-command \{[^}]*white-space: pre-wrap;[^}]*\}/s);
  assert.doesNotMatch(section.slice(section.indexOf(".permission-command {"), section.indexOf("}", section.indexOf(".permission-command {"))), /text-overflow|line-clamp/);
});
