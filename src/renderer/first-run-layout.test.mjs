import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { withIpcLiterals } from "../../tests/support/ipc-routes.mjs";
import { readRendererStyles } from "../../tests/support/renderer-css.mjs";
import { loginLabel } from "./panel-settings.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..");
const read = (...parts) => readFileSync(path.join(root, ...parts), "utf8");
const panel = read("src", "renderer", "panel-main.tsx");
const notice = read("src", "renderer", "ConnectionNotice.tsx");
const welcome = read("src", "renderer", "Welcome.tsx");
const css = readRendererStyles();
const preload = withIpcLiterals(read("src", "preload", "panel.ts"));
const main = withIpcLiterals(read("src", "main", "index.ts"));

const FIRST_RUN_CSS = css.slice(css.indexOf("Hearth UI 05"));

test("the composer is never disabled or hidden by the notice or the welcome help", () => {
  const textarea = panel.match(/<textarea[\s\S]*?\/>/)[0];
  assert.match(textarea, /disabled=\{ended\}/, "only an ended conversation disables the box");
  assert.doesNotMatch(textarea, /notice|welcome|checking|firstRun/i);
  assert.doesNotMatch(panel, /disabled=\{[^}]*(notice|showWelcome)/);
  assert.match(panel, /disabled=\{!canSend \|\| Boolean\(navigationLabel\)\}/, "the send button keeps its original gating");
});

test("the notice sits above the chat and the welcome card lives inside an empty chat", () => {
  assert.ok(panel.indexOf("<ConnectionNotice") > 0);
  assert.ok(panel.indexOf("<ConnectionNotice") < panel.indexOf('<div className="chat"'));
  assert.ok(panel.indexOf("<Welcome") > panel.indexOf('<div className="chat"'));
  assert.ok(panel.indexOf("<Welcome") < panel.indexOf("<form"), "the help is not part of the composer form");
});

test("a failed send restores the draft through the tested rules and tolerates a thrown call", () => {
  // The target is the conversation on screen when Send was pressed; it may change meanwhile.
  assert.match(panel, /const target = snapshotRef\.current\?\.conversation\.id \?\? "";/);
  assert.match(panel, /sendOutcome\(await api\?\.sendPrompt\(\{ conversationId: target, text: outgoing \}\)\)/);
  assert.match(panel, /catch \{\s*outcome = sendOutcome\(undefined, \{ threw: true \}\)/);
  // Unsent text goes back through the tested draft rules (drafts.mjs uses restoreDraft).
  assert.match(panel, /outcome\.restore \? putBackUnsent\(target, outgoing\) : shows\(target\)/);
  assert.match(read("src", "renderer", "drafts.mjs"), /putBackShown\(\(current\) => restoreDraft\(current, outgoing\)\)/);
  assert.match(panel, /composerRef\.current\?\.focus\(\)/);
  assert.match(panel, /finally \{\s*setChecking\(false\)/, "Check again cannot get stuck");
});

test("the renderer keeps no first-run state of its own", () => {
  const files = readdirSync(here).filter((name) => /\.(tsx?|mjs)$/.test(name) && !name.endsWith(".test.mjs"));
  for (const name of files) {
    const text = readFileSync(path.join(here, name), "utf8");
    assert.doesNotMatch(text, /localStorage|sessionStorage|indexedDB/, `${name} must not store the preference`);
  }
  assert.match(panel, /api\?\.dismissFirstRunHelp\(\)/);
});

test("the notice only offers fixed bridge calls and never runs or opens anything itself", () => {
  assert.doesNotMatch(notice + welcome, /window\.open|shell|child_process|exec\(|href=/);
  assert.match(panel, /api\?\.openInstallGuide\(\)/);
  assert.match(preload, /openInstallGuide: \(\) => ipcRenderer\.invoke\("deskpet:open-install-guide"\)/);
  assert.match(preload, /dismissFirstRunHelp: \(\) => ipcRenderer\.invoke\("deskpet:dismiss-first-run-help"\)/);
  assert.match(main, /openInstallGuide: \(\) => shell\.openExternal\(CURSOR_INSTALL_GUIDE_URL\)/);
});

test("copy never says Dinosaurio always asks before running commands", () => {
  for (const [name, text] of [["panel", panel], ["notice", notice], ["welcome", welcome]]) {
    assert.doesNotMatch(text, /always asks|asks? (you )?(for )?permission|asks? (you )?before (it )?(runs?|running|executing)|before (it )?(runs?|running|executing) (a )?commands?/i, name);
  }
});

test("the new styles use design tokens, not raw colors, and respect forced colors", () => {
  assert.ok(FIRST_RUN_CSS.length > 200);
  assert.doesNotMatch(FIRST_RUN_CSS, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  assert.match(FIRST_RUN_CSS, /var\(--dp-warn-bg\)/);
  assert.match(FIRST_RUN_CSS, /var\(--dp-warn-line\)/);
  assert.match(FIRST_RUN_CSS, /@media \(forced-colors: active\)/);
  assert.match(css, /\.header-status-attention \.header-status-dot/);
});

test("settings explain a connection failure without calling it a login problem", () => {
  const snapshot = {
    cli: { available: true, detail: "ready" },
    auth: { checked: true, authenticated: false, reasonCode: "connection-failed", reason: "Cursor exited." },
  };
  assert.match(loginLabel(snapshot), /Could not reach Cursor/);
  assert.doesNotMatch(loginLabel(snapshot), /not logged in/i);
});

test("no two renderer modules share a name apart from case, which Windows would confuse", () => {
  // `./Welcome` resolves to welcome.mjs on a case-insensitive disk before Welcome.tsx.
  const stems = new Map();
  for (const name of readdirSync(here).filter((file) => /\.(tsx?|mjs|css)$/.test(file))) {
    const stem = name.replace(/\.test\.mjs$|\.[^.]+$/, "").toLowerCase();
    const kind = name.endsWith(".test.mjs") ? "test" : "source";
    const key = `${kind}:${stem}`;
    assert.ok(!stems.has(key), `${name} collides with ${stems.get(key)}`);
    stems.set(key, name);
  }
});
