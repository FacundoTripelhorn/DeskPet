import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readDockRequest } from "./dock-layout.mjs";

/* How main, the tray and the panel use docking (docs/interface.md 6.12 and 6.13). */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (...parts) => readFileSync(path.join(root, ...parts), "utf8");
const main = read("src", "main", "index.ts");
const place = read("src", "main", "panel-place.ts");
const tray = read("src", "main", "tray.ts");
const header = read("src", "renderer", "PanelHeader.tsx");

test("the Dock button sends one boolean and nothing else", () => {
  assert.equal(readDockRequest({ docked: true }), true);
  assert.equal(readDockRequest({ docked: false }), false);
  for (const bad of [null, true, [], {}, { docked: "yes" }, { docked: true, edge: "left" }]) {
    assert.throws(() => readDockRequest(bad), bad === null ? "null" : JSON.stringify(bad));
  }
});

test("it docks only when asked, and closing the panel undocks", () => {
  assert.match(main, /run: async \(payload\) => \{\s+await setPanelDocked\(readDockRequest\(payload\), "panel"\);/);
  assert.match(main, /if \(!snapshot\.panelOpen && presence\?\.docked && undockPet\(presence, "panel-closed"\)\) \{\s+broadcast\(controller\.snapshot\(\)/);
  // Opened before docking, so the publish that docking causes does not undock it again.
  assert.match(place, /deps\.openPanel\(\);\s+if \(dockPet\(presence\)\) deps\.showPanel\(\);/);
  assert.doesNotMatch(main + place, /dockPet\(presence\)[^;]*restore|store\.load\(\)[\s\S]{0,80}dockPet/);
  // Reopening docks again only while it is open and wanted; only the person's Undock forgets it.
  assert.match(main, /redockIfWanted\(presence, controller\.snapshot\(\)\.panelOpen === true\);\s+placePanel\(\);/);
  assert.match(place, /if \(!docked\) \{\s+forgetDock\(presence\);\s+undockPet\(presence, source\);\s+deps\.onDockChange\(\);/);
  // The tray offers Undock while the panel is closed but will reopen docked.
  assert.match(place, /presence\.docked \|\| wantsDock\(presence\)/);
  assert.match(main, /afterLayout: \(\) => \{ placePanelIfVisible\(\); tray\?\.setDocked\(dockOn\(presence\)\); \}/);
  assert.match(main, /onDockChange: \(\) => tray\?\.setDocked\(dockOn\(presence\)\)/);
});

test("the tray offers the other way, and the header shows the state", () => {
  assert.match(tray, /\{ label: "Undock panel", click: \(\) => actions\.setDocked\(false\) \}/);
  assert.match(tray, /\{ label: "Dock panel to screen edge", click: \(\) => actions\.setDocked\(true\) \}/);
  assert.match(header, /aria-label="Dock to screen edge"\s+aria-pressed=\{docked\}/);
});
