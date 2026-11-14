import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  INVOKE_ROUTES,
  PANEL_SIZE,
  PROD_CSP,
  RENDERER_EVENTS,
  SEND_ROUTES,
  USER_DATA_PREFIX,
  WEB_PREFERENCES,
} from "./contract.mjs";

/*
 * Issue #58: the visual-test harness is a separate Electron entrypoint. These tests keep it
 * honest without starting Electron:
 * - what it copies from the production main process still matches the production source;
 * - it cannot reach Cursor, a process, a dialog or the user's files;
 * - the shipping app does not contain it, refer to it, or change behaviour for it.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..", "..");
const read = (...parts) => readFileSync(path.join(root, ...parts), "utf8");
const main = read("src", "main", "index.ts");
const harness = read("tests", "visual", "harness", "main.mjs");
const contract = read("tests", "visual", "harness", "contract.mjs");

const pageOf = { petWindow: "pet", panelWindow: "panel" };

/** Every file under a folder, as paths relative to the repository root. */
function filesUnder(...parts) {
  const found = [];
  const walk = (folder) => {
    for (const name of readdirSync(folder)) {
      const full = path.join(folder, name);
      if (statSync(full).isDirectory()) walk(full);
      else found.push(path.relative(root, full));
    }
  };
  walk(path.join(root, ...parts));
  return found;
}

/** The code of a source file without its comments, so prose cannot satisfy or trip a check. */
function code(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

test("the harness applies the production content security policy", () => {
  const start = main.indexOf("const PROD_CSP = [");
  assert.ok(start > 0, "PROD_CSP is declared in main");
  const block = main.slice(start, main.indexOf("].join(\"; \")", start));
  const directives = [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  assert.ok(directives.length >= 5, "the policy's directives were read");
  assert.equal(PROD_CSP, directives.join("; "));
  // The dev policy, which allows eval and a local server, is never the harness's.
  assert.doesNotMatch(PROD_CSP, /unsafe-eval|127\.0\.0\.1|http:/);
  assert.match(code(harness), /headers\["Content-Security-Policy"\] = \[PROD_CSP\]/);
});

test("the harness windows use both production windows' webPreferences", () => {
  const blocks = [...main.matchAll(/webPreferences: \{([\s\S]*?)\n    \},/g)].map((match) => match[1]);
  assert.equal(blocks.length, 2, "main creates two windows with webPreferences");
  for (const block of blocks) {
    const flags = Object.fromEntries([...block.matchAll(/^\s*(\w+): (true|false),$/gm)].map((match) => [match[1], match[2] === "true"]));
    assert.deepEqual(flags, { ...WEB_PREFERENCES });
    assert.match(block, /preload: preloadPath\("preload-(pet|panel)\.cjs"\),/);
  }
  // Production's preloads are the two bundles beside main.cjs; the harness loads those files.
  assert.match(main, /function preloadPath\(name: "preload-pet\.cjs" \| "preload-panel\.cjs"\): string \{\s*return path\.join\(here, name\);/);
  assert.equal(WEB_PREFERENCES.sandbox, true);
  assert.equal(WEB_PREFERENCES.contextIsolation, true);
  assert.equal(WEB_PREFERENCES.nodeIntegration, false);
  assert.ok(Object.isFrozen(WEB_PREFERENCES));

  // The harness spreads exactly those flags and loads the production preload bundles.
  const source = code(harness);
  assert.match(source, /preload: path\.join\(dist, `preload-\$\{page\}\.cjs`\),\s*\.\.\.WEB_PREFERENCES,/);
  assert.equal([...source.matchAll(/webPreferences/g)].length, 1, "one place creates windows");
  for (const flag of Object.keys(WEB_PREFERENCES)) {
    assert.doesNotMatch(source, new RegExp(`\\b${flag}\\s*:`), `${flag} is not overridden in the harness`);
  }
  assert.doesNotMatch(source, /webviewTag|enableRemoteModule|nodeIntegrationInWorker|nodeIntegrationInSubFrames|disableBlinkFeatures|no-sandbox/);
});

test("the harness sizes the panel as main does", () => {
  assert.match(main, new RegExp(`const PANEL_WIDTH = ${PANEL_SIZE.width};`));
  assert.match(main, new RegExp(`const PANEL_HEIGHT = ${PANEL_SIZE.height};`));
  assert.match(main, /panelShellLayout\(cat, area, \{ width: PANEL_WIDTH, height: PANEL_HEIGHT \}\)/);
  assert.match(code(harness), /panelShellLayout\(cat, workArea, PANEL_SIZE\)/);
});

test("the harness answers exactly the production IPC routes, for the same windows", () => {
  const start = main.indexOf("function installHandlers()");
  const table = main.slice(start, main.indexOf("for (const route of routes)", start));
  const routes = {};
  for (const match of table.matchAll(/channel: "(deskpet:[a-z-]+)",\s*windows: \(\) => \[([^\]]*)\]/g)) {
    assert.equal(routes[match[1]], undefined, `${match[1]} is routed once`);
    routes[match[1]] = match[2].split(",").map((name) => pageOf[name.trim()]);
  }
  assert.equal(Object.keys(routes).length, [...table.matchAll(/channel: "/g)].length, "every route was read");
  assert.ok(Object.values(routes).flat().every(Boolean), "every route names known windows");
  assert.deepEqual(INVOKE_ROUTES, routes);

  const sends = {};
  for (const match of main.matchAll(/ipcMain\.on\("(deskpet:[a-z-]+)",[\s\S]*?assertSender\(event, \[(\w+)\]\)/g)) {
    sends[match[1]] = [pageOf[match[2]]];
  }
  assert.equal(Object.keys(sends).length, [...main.matchAll(/ipcMain\.on\(/g)].length, "every one-way channel was read");
  assert.deepEqual(SEND_ROUTES, sends);

  for (const channel of Object.values(RENDERER_EVENTS)) {
    assert.ok(main.includes(`webContents.send("${channel}"`), `main sends ${channel}`);
  }
});

test("every harness channel checks its sender with the production renderer trust", () => {
  const source = code(harness);
  assert.match(source, /import \{ createRendererTrust, RENDERER_PAGES \} from "\.\.\/\.\.\/\.\.\/src\/desktop\/renderer-trust\.mjs";/);
  assert.match(source, /createRendererTrust\(\{\s*dev: false,/);
  // One registration loop per kind of channel, and each checks the sender before anything else.
  assert.equal([...source.matchAll(/ipcMain\.handle\(/g)].length, 1);
  assert.equal([...source.matchAll(/ipcMain\.on\(/g)].length, 1);
  for (const kind of ["ipcMain.handle(channel, (event, payload) => {", "ipcMain.on(channel, (event, payload) => {"]) {
    const start = source.indexOf(kind);
    assert.ok(start > 0, `${kind} is registered`);
    const body = source.slice(start, source.indexOf("\n    });", start));
    assert.match(body, /^[^\n]*\n\s*try \{\s*assertSender\(event, pages\);\s*\} catch \{/, "the sender is checked first");
    assert.ok(body.indexOf("calls.push") > body.indexOf("} catch {"), "a call is recorded only after the check");
  }
  // An answer is the fixture and nothing else: no payload is ever acted on.
  assert.match(source, /calls\.push\(\{ channel, payload: payload \?\? null \}\);\s*return \{ ok: true, snapshot \};/);
});

test("the harness can reach no process, dialog, shell, tray or DeskPet service", () => {
  const source = code(harness);
  const imports = [...source.matchAll(/^import [\s\S]*?from "([^"]+)";$/gm)].map((match) => match[1]).sort();
  assert.deepEqual(imports, [
    "../../../src/desktop/geometry.mjs",
    "../../../src/desktop/renderer-trust.mjs",
    "./contract.mjs",
    "electron",
    "node:fs",
    "node:os",
    "node:path",
    "node:url",
  ]);
  assert.match(source, /^import \{ app, BrowserWindow, ipcMain, nativeTheme, session \} from "electron";$/m);
  assert.doesNotMatch(source, /\brequire\(|\bimport\(|child_process|\bspawn\b|\bexec(File|Sync)?\b|\bshell\b|\bdialog\b|\bTray\b|globalShortcut|utilityProcess|safeStorage|openExternal|\bnet\b|autoUpdater|protocol\.(handle|register)/);
  assert.doesNotMatch(source, /src\/(app|providers|session|main|preload)\b|controller|adapter|\bagent\b|cursor/i);
  // It reads two paths to check its own profile and writes nothing itself.
  const fsCalls = [...source.matchAll(/\bfs\.([\w.]+)\(/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(fsCalls)], ["realpathSync.native"]);
  assert.doesNotMatch(source, /process\.env/);
  assert.doesNotMatch(contract, /^import /m);
});

test("the harness only starts on a temporary profile and only loads the built renderer", () => {
  const source = code(harness);
  assert.equal(USER_DATA_PREFIX, "deskpet-visual-");
  assert.match(source, /const profile = isolatedProfile\(\);\s*if \(!profile\) \{[^}]*app\.exit\(2\);\s*\} else \{/);
  assert.match(source, /fs\.realpathSync\.native\(os\.tmpdir\(\)\)/);
  assert.match(source, /path\.basename\(profile\)\.startsWith\(USER_DATA_PREFIX\)/);
  assert.doesNotMatch(source, /setPath\(/, "the harness never points Electron at another profile");
  // Requests: the built renderer's files or nothing.
  assert.match(source, /if \(allowedRequest\(details\.url\)\) \{\s*callback\(\{\}\);\s*return;\s*\}\s*blockedRequests\.push\(details\.url\);\s*callback\(\{ cancel: true \}\);/);
  assert.match(source, /setPermissionRequestHandler\(\(_contents, _permission, callback\) => \{\s*callback\(false\);/);
  assert.match(source, /setWindowOpenHandler\(\(\) => \(\{ action: "deny" \}\)\)/);
  assert.match(source, /if \(!rendererTrust\.allowsNavigation\(page, url\)\) event\.preventDefault\(\);/);
  // A run that lost its test runner ends by itself.
  assert.match(source, /setTimeout\(\(\) => app\.exit\(3\), MAX_LIFETIME_MS\)\.unref\(\)/);
});

test("the shipping app does not contain, mention or make room for the harness", () => {
  // Nothing under src/ knows about it, and no testing switch was added to production code.
  for (const file of filesUnder("src")) {
    if (!/\.(ts|tsx|mjs|cjs|js|css|html|json)$/.test(file)) continue;
    const text = readFileSync(path.join(root, file), "utf8");
    assert.doesNotMatch(text, /__deskpetVisualHarness|deskpet-visual|tests[\\/]visual|playwright|DESKPET_VISUAL|DESKPET_TEST/i, `${file} does not refer to the visual tests`);
  }
  // The bundle is built from src/ only, and the renderer build from its two HTML entrypoints.
  const bundle = read("scripts", "bundle.mjs");
  const entries = [...bundle.matchAll(/path\.join\(root, "([^"]+)"\)/g)].map((match) => match[1]);
  assert.ok(entries.length >= 4, "the bundle's entrypoints were read");
  for (const entry of entries) assert.ok(entry === "dist" || entry.startsWith("src/"), `${entry} is production source`);
  for (const file of ["scripts/bundle.mjs", "scripts/build.mjs", "vite.config.ts"]) {
    assert.doesNotMatch(read(...file.split("/")), /tests[\\/]|playwright/i, `${file} does not build test code`);
  }
  const manifest = JSON.parse(read("package.json"));
  assert.equal(manifest.main, "dist/main.cjs");
  assert.equal(manifest.dependencies?.["@playwright/test"], undefined, "Playwright is a development dependency only");
  assert.ok(manifest.devDependencies?.["@playwright/test"]);

  // The production preloads still expose no way to hand a page a snapshot.
  for (const preload of [read("src", "preload", "panel.ts"), read("src", "preload", "pet.ts")]) {
    assert.doesNotMatch(code(preload), /setSnapshot|fixture|inject/i);
  }
});

test("CI compares against committed baselines and never writes them", () => {
  const config = read("tests", "visual", "playwright.config.ts");
  assert.match(config, /updateSnapshots: ci \? "none" : "missing"/);
  assert.match(config, /if \(ci && process\.argv\.some\(\(arg\) => arg === "-u" \|\| arg\.startsWith\("--update-snapshots"\)\)\) \{\s*throw new Error\(/);
  assert.match(config, /retries: 0/);
  assert.match(config, /maxDiffPixels: 0/);
  assert.doesNotMatch(config, /maxDiffPixelRatio/);
  const workflow = read(".github", "workflows", "windows.yml");
  assert.doesNotMatch(workflow, /update-snapshots|test:visual:update|\s-u\b/);
  assert.match(workflow, /npm run test:visual\b/);
  // The reviewed baselines are in the repository.
  const baselines = filesUnder("tests", "visual", "__screenshots__").filter((file) => file.endsWith(".png"));
  assert.ok(baselines.length >= 10, "baseline screenshots are committed");
  assert.ok(baselines.every((file) => file.split(path.sep).includes("win32")), "baselines are the Windows renderings");
});
