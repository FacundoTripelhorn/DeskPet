import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createRendererTrust, RENDERER_PAGES } from "./renderer-trust.mjs";

// A Windows install and a POSIX build, checked with each platform's rules on any host OS.
const WIN_DIR = "C:\\Program Files\\DeskPet\\resources\\app.asar\\dist\\renderer";
const WIN = "file:///C:/Program%20Files/DeskPet/resources/app.asar/dist/renderer";
const POSIX_DIR = "/opt/deskpet/dist/renderer";
const POSIX = "file:///opt/deskpet/dist/renderer";
const DEV = "http://127.0.0.1:5173";

const win = createRendererTrust({ rendererDirectory: WIN_DIR, windows: true });
const posix = createRendererTrust({ rendererDirectory: POSIX_DIR, windows: false });
const dev = createRendererTrust({ dev: true, devOrigin: `${DEV}/` });

/** @param {ReturnType<typeof createRendererTrust>} trust @param {Record<string, string | null>} cases */
function expectPages(trust, cases) {
  for (const [url, page] of Object.entries(cases)) assert.equal(trust.pageForUrl(url), page, url);
}

// --- Production -----------------------------------------------------------------------------

test("production: the packaged pet and panel entrypoints are trusted as their own page", () => {
  expectPages(win, { [`${WIN}/pet.html`]: "pet", [`${WIN}/panel.html`]: "panel" });
  expectPages(posix, { [`${POSIX}/pet.html`]: "pet", [`${POSIX}/panel.html`]: "panel" });
  for (const trust of [win, posix]) {
    for (const page of RENDERER_PAGES) assert.equal(trust.pageForUrl(trust.entryUrl(page)), page, "main loads what it trusts");
  }
  assert.equal(win.entryUrl("pet"), `${WIN}/pet.html`);
  assert.equal(posix.entryUrl("panel"), `${POSIX}/panel.html`);
});

test("production: a pet.html or panel.html in any other folder is not trusted", () => {
  expectPages(win, {
    "file:///C:/Users/me/Downloads/panel.html": null,
    "file:///C:/Program%20Files/DeskPet/resources/app.asar/dist/panel.html": null,
    "file:///C:/Program%20Files/DeskPet/resources/app.asar/dist/renderer/sub/panel.html": null,
    "file:///C:/Program%20Files/DeskPet/resources/app.asar/dist/renderer-evil/pet.html": null,
    "file:///C:/Program%20Files/DeskPet/resources/app.asar/dist/renderer/../renderer2/pet.html": null,
    "file:///C:/Program%20Files/DeskPet/resources/app.asar/dist/renderer/../../../../evil/renderer/pet.html": null,
    "file:///D:/Program%20Files/DeskPet/resources/app.asar/dist/renderer/pet.html": null,
    "file:///tmp/pet.html": null,
  });
  expectPages(posix, {
    "file:///tmp/panel.html": null,
    "file:///opt/deskpet/dist/panel.html": null,
    "file:///opt/deskpet/dist/renderer/assets/pet.html": null,
    "file:///opt/deskpet/dist/renderer-evil/pet.html": null,
    "file:///home/me/opt/deskpet/dist/renderer/pet.html": null,
  });
});

test("production: wrong filenames and extensions are not trusted", () => {
  for (const name of ["index.html", "pet.htm", "pet.html.bak", "pet.html.", "pet.html%20", "pet", "pet.HTML.js", "panel.html.html", "petxhtml"]) {
    assert.equal(win.pageForUrl(`${WIN}/${name}`), null, `windows ${name}`);
    assert.equal(posix.pageForUrl(`${POSIX}/${name}`), null, `posix ${name}`);
  }
  assert.equal(posix.pageForUrl(`${POSIX}/Pet.html`), null, "POSIX file names are case-sensitive");
  assert.equal(win.pageForUrl(`${WIN}/PET.HTML`), "pet", "Windows file names are not");
});

test("production: encoded paths are compared after decoding, and encoded separators are refused", () => {
  expectPages(win, {
    // Different spellings of the same file.
    [`${WIN}/%70et.html`]: "pet",
    "file:///C:/Program Files/DeskPet/resources/app.asar/dist/renderer/pet.html": "pet",
    "file:///C:/Program%20Files/DeskPet/resources/app.asar/dist/other/%2e%2e/renderer/pet.html": "pet",
    // Not the same file, or not decodable.
    "file:///C:/Program%20Files/DeskPet/resources/app.asar/dist/x%2F..%2Frenderer/pet.html": null,
    "file:///C:/Program%20Files/DeskPet/resources/app.asar/dist/renderer%5Cpet.html": null,
    "file:///C:/Program%2520Files/DeskPet/resources/app.asar/dist/renderer/pet.html": null,
    [`${WIN}/pet.html%00`]: null,
    [`${WIN}/%ZZpet.html`]: null,
    [`${WIN}/pet%2Ehtml%2F`]: null,
  });
  expectPages(posix, {
    [`${POSIX}/panel%2Ehtml`]: "panel",
    "file:///opt/deskpet/dist/x%2F..%2Frenderer/pet.html": null,
    [`${POSIX}/pet.html%00`]: null,
    [`${POSIX}/%E0%A4%A.html`]: null,
  });
});

test("production: unusual install folders round-trip between loading and checking", () => {
  for (const dir of [
    "C:\\Users\\Facú Tripelhorn\\100% fun\\a#b?\\dist\\renderer",
    "C:\\Users\\me\\Apps (x86)\\Desk Pet!\\[1]\\renderer",
    "\\\\fileserver\\share\\DeskPet\\dist\\renderer",
  ]) {
    const trust = createRendererTrust({ rendererDirectory: dir, windows: true });
    for (const page of RENDERER_PAGES) assert.equal(trust.pageForUrl(trust.entryUrl(page)), page, `${dir} ${page}`);
  }
  const posixOdd = createRendererTrust({ rendererDirectory: "/home/me/100% fun/a#b?/ñ/renderer", windows: false });
  for (const page of RENDERER_PAGES) assert.equal(posixOdd.pageForUrl(posixOdd.entryUrl(page)), page);
  // Chromium may leave non-ASCII unescaped where Node escapes it; both are the same file.
  const accented = createRendererTrust({ rendererDirectory: "C:\\Users\\Facú\\renderer", windows: true });
  assert.equal(accented.pageForUrl("file:///C:/Users/Facú/renderer/pet.html"), "pet");
  assert.equal(accented.pageForUrl("file:///C:/Users/Fac%C3%BA/renderer/pet.html"), "pet");
});

test("production (Windows): drive letters, separators and normalization", () => {
  expectPages(win, {
    // Chromium and Node can disagree on drive letter case; NTFS is case-insensitive.
    "file:///c:/Program%20Files/DeskPet/resources/app.asar/dist/renderer/pet.html": "pet",
    "file:///C:/PROGRAM%20FILES/deskpet/RESOURCES/app.asar/dist/renderer/panel.html": "panel",
    // Legacy and backslash forms are canonicalized by the URL parser to the same file.
    "file:///C|/Program%20Files/DeskPet/resources/app.asar/dist/renderer/pet.html": "pet",
    "file:///C:\\Program%20Files\\DeskPet\\resources\\app.asar\\dist\\renderer\\pet.html": "pet",
    "file:///C:/Program%20Files/DeskPet/resources/app.asar/dist/renderer/./pet.html": "pet",
    "file:///C:/Program%20Files//DeskPet/resources/app.asar/dist/renderer/pet.html": "pet",
    "file://localhost/C:/Program%20Files/DeskPet/resources/app.asar/dist/renderer/pet.html": "pet",
    // A UNC host or another drive is another file.
    "file://evil/C$/Program%20Files/DeskPet/resources/app.asar/dist/renderer/pet.html": null,
    "file://evil/share/Program%20Files/DeskPet/resources/app.asar/dist/renderer/pet.html": null,
    "file:///E:/Program%20Files/DeskPet/resources/app.asar/dist/renderer/pet.html": null,
    "file:///Program%20Files/DeskPet/resources/app.asar/dist/renderer/pet.html": null,
  });
  const unc = createRendererTrust({ rendererDirectory: "\\\\fileserver\\share\\DeskPet\\renderer", windows: true });
  expectPages(unc, {
    "file://fileserver/share/DeskPet/renderer/pet.html": "pet",
    "file://FILESERVER/share/DeskPet/renderer/panel.html": "panel",
    "file://otherserver/share/DeskPet/renderer/pet.html": null,
    "file:///share/DeskPet/renderer/pet.html": null,
  });
  // The expected location itself is normalized before comparing.
  const messy = createRendererTrust({ rendererDirectory: "c:\\Program Files\\DeskPet\\.\\x\\..\\renderer\\", windows: true });
  assert.equal(messy.pageForUrl("file:///C:/Program%20Files/DeskPet/renderer/pet.html"), "pet");
});

test("production (POSIX): hosts other than localhost are refused", () => {
  expectPages(posix, {
    "file://localhost/opt/deskpet/dist/renderer/pet.html": "pet",
    "file://evil/opt/deskpet/dist/renderer/pet.html": null,
    "file:///opt//deskpet/dist/renderer/pet.html": "pet",
  });
});

test("production: query strings are refused and fragments are ignored", () => {
  expectPages(win, {
    [`${WIN}/pet.html?`]: null,
    [`${WIN}/pet.html?x=1`]: null,
    [`${WIN}/pet.html?#top`]: null,
    [`${WIN}/pet.html#`]: "pet",
    [`${WIN}/panel.html#history`]: "panel",
    [`${WIN}/panel.html#?x=1`]: "panel",
  });
  expectPages(posix, { [`${POSIX}/pet.html?a`]: null, [`${POSIX}/pet.html#a`]: "pet" });
});

test("production: malformed URLs and other schemes are refused", () => {
  for (const url of [
    "", "pet.html", "renderer/pet.html", "C:\\Program Files\\DeskPet\\resources\\app.asar\\dist\\renderer\\pet.html",
    "file:", "file://", "file:///", "://", "not a url", null, undefined, 42, {}, [`${WIN}/pet.html`],
    "about:blank", "data:text/html,<p>pet.html</p>", "chrome-error://chromewebdata/", "devtools://devtools/bundled/pet.html",
    `${DEV}/pet.html`, "https://127.0.0.1:5173/pet.html", "javascript:alert(1)//pet.html",
  ]) {
    assert.equal(win.pageForUrl(url), null, `windows ${String(url)}`);
    assert.equal(posix.pageForUrl(url), null, `posix ${String(url)}`);
  }
});

test("production: each window may navigate only to its own page", () => {
  assert.equal(win.allowsNavigation("pet", `${WIN}/pet.html`), true);
  assert.equal(win.allowsNavigation("pet", `${WIN}/panel.html`), false, "no cross-window entrypoint");
  assert.equal(win.allowsNavigation("panel", `${WIN}/pet.html`), false);
  assert.equal(win.allowsNavigation("panel", `${WIN}/panel.html#x`), true);
  assert.equal(win.allowsNavigation("panel", "https://example.com/panel.html"), false);
  assert.equal(win.allowsNavigation("pet", "file:///C:/Users/me/Downloads/pet.html"), false);
});

// --- Development ----------------------------------------------------------------------------

test("development: exactly the two Vite pages on the dev server's origin are trusted", () => {
  assert.equal(dev.entryUrl("pet"), `${DEV}/pet.html`);
  assert.equal(dev.entryUrl("panel"), `${DEV}/panel.html`);
  expectPages(dev, {
    [`${DEV}/pet.html`]: "pet",
    [`${DEV}/panel.html`]: "panel",
    [`${DEV}/panel.html#x`]: "panel",
    // URL-equivalent spellings the URL parser canonicalizes to the same page.
    "HTTP://127.0.0.1:5173/pet.html": "pet",
    "http://127.0.0.1:5173/src/../pet.html": "pet",
  });
});

test("development: other routes on the same server are not trusted", () => {
  for (const route of [
    "/", "/index.html", "/pet.html/", "/pet.htm", "/sub/pet.html", "/src/pet.html", "/src/renderer/pet.html",
    "/@fs/home/me/deskpet/src/renderer/panel.html", "/@fs/C:/Users/me/evil/pet.html", "/@vite/client", "/@id/react",
    "/node_modules/.vite/pet.html", "/src/pet-main.tsx", "/pet.html.map", "//pet.html", "/Pet.html",
  ]) {
    assert.equal(dev.pageForUrl(`${DEV}${route}`), null, route);
  }
});

test("development: lookalike hosts, other ports and other protocols are refused", () => {
  for (const url of [
    "http://127.0.0.1:5173.evil.com/pet.html",
    "http://127.0.0.1.nip.io:5173/pet.html",
    "http://127.0.0.1:5173@evil.com/pet.html",
    "http://user@127.0.0.1:5173/pet.html",
    "http://user:pass@127.0.0.1:5173/pet.html",
    "http://evil.com/127.0.0.1:5173/pet.html",
    "http://evil.com/?http://127.0.0.1:5173/pet.html",
    "http://localhost:5173/pet.html",
    "http://[::1]:5173/pet.html",
    "http://127.0.0.2:5173/pet.html",
    "http://127.0.0.1:5174/pet.html",
    "http://127.0.0.1:51730/pet.html",
    "http://127.0.0.1/pet.html",
    "http://127.0.0.1:80/pet.html",
    "https://127.0.0.1:5173/pet.html",
    "ws://127.0.0.1:5173/pet.html",
    "file:///opt/deskpet/dist/renderer/pet.html",
    `${POSIX}/pet.html`,
  ]) {
    assert.equal(dev.pageForUrl(url), null, url);
  }
});

test("development: malformed, encoded and query variants are refused", () => {
  for (const url of [
    "", "http://", "http://127.0.0.1:5173", "127.0.0.1:5173/pet.html", "http//127.0.0.1:5173/pet.html", "http:/127.0.0.1:5173/pet.html%",
    `${DEV}/pet%2Ehtml`, `${DEV}/%70et.html`, `${DEV}/pet.html%00`, `${DEV}/pet.html%2F`, `${DEV}/x%2F..%2Fpet.html`,
    `${DEV}/pet.html?`, `${DEV}/pet.html?t=123`, `${DEV}/pet.html?import`, `${DEV}/pet.html?#x`,
  ]) {
    assert.equal(dev.pageForUrl(url), null, url);
  }
});

test("configuration mistakes fail loudly instead of trusting everything", () => {
  assert.throws(() => createRendererTrust({ rendererDirectory: "dist/renderer", windows: false }), /absolute/);
  assert.throws(() => createRendererTrust({ rendererDirectory: "dist\\renderer", windows: true }), /absolute/);
  assert.throws(() => createRendererTrust({ windows: true }), /absolute/);
  assert.throws(() => createRendererTrust({ dev: true }), /Invalid URL/);
  assert.throws(() => createRendererTrust({ dev: true, devOrigin: "file:///opt/x" }), /origin/);
  assert.throws(() => win.entryUrl(/** @type {any} */ ("settings")), /Unknown renderer page/);
});

// --- IPC boundary ---------------------------------------------------------------------------

/** Stand-ins for the two windows' WebContents and for an unrelated one. */
const petContents = { id: 1 };
const panelContents = { id: 2 };
const strangerContents = { id: 3 };
const pet = { contents: petContents, page: /** @type {const} */ ("pet") };
const panel = { contents: panelContents, page: /** @type {const} */ ("panel") };

for (const [mode, trust, base] of [["production", win, WIN], ["development", dev, DEV]]) {
  const petUrl = `${base}/pet.html`;
  const panelUrl = `${base}/panel.html`;

  test(`${mode} IPC: get-snapshot accepts both DeskPet windows on their own pages`, () => {
    assert.doesNotThrow(() => trust.assertSender({ sender: petContents, frameUrl: petUrl }, [pet, panel]));
    assert.doesNotThrow(() => trust.assertSender({ sender: panelContents, frameUrl: panelUrl }, [pet, panel]));
  });

  test(`${mode} IPC: mutating routes stay restricted to their own window`, () => {
    // Panel-only routes (send, cancel, history, settings, quit...).
    assert.doesNotThrow(() => trust.assertSender({ sender: panelContents, frameUrl: panelUrl }, [panel]));
    assert.throws(() => trust.assertSender({ sender: petContents, frameUrl: petUrl }, [panel]), /Untrusted window/);
    // Pet-only routes (Quick Bubble, move, open/close panel, passthrough).
    assert.doesNotThrow(() => trust.assertSender({ sender: petContents, frameUrl: petUrl }, [pet]));
    assert.throws(() => trust.assertSender({ sender: panelContents, frameUrl: panelUrl }, [pet]), /Untrusted window/);
  });

  test(`${mode} IPC: a trusted-looking URL never grants access to another window`, () => {
    for (const allowed of [[pet], [panel], [pet, panel]]) {
      assert.throws(() => trust.assertSender({ sender: strangerContents, frameUrl: petUrl }, allowed), /Untrusted window/);
      assert.throws(() => trust.assertSender({ sender: strangerContents, frameUrl: panelUrl }, allowed), /Untrusted window/);
    }
  });

  test(`${mode} IPC: a DeskPet window showing the other window's page gets no routes`, () => {
    for (const allowed of [[pet], [panel], [pet, panel]]) {
      assert.throws(() => trust.assertSender({ sender: petContents, frameUrl: panelUrl }, allowed), /Untrusted window/);
      assert.throws(() => trust.assertSender({ sender: panelContents, frameUrl: petUrl }, allowed), /Untrusted window/);
    }
  });

  test(`${mode} IPC: a DeskPet window on an untrusted URL is refused before its identity counts`, () => {
    for (const frameUrl of ["", undefined, null, "about:blank", "file:///tmp/pet.html", `${petUrl}?x`, "http://127.0.0.1:5173/@fs/tmp/pet.html"]) {
      assert.throws(() => trust.assertSender({ sender: petContents, frameUrl }, [pet, panel]), /Untrusted sender/, String(frameUrl));
    }
  });

  test(`${mode} IPC: closed windows (null entries) never match`, () => {
    assert.throws(() => trust.assertSender({ sender: petContents, frameUrl: petUrl }, [null, undefined]), /Untrusted window/);
    assert.throws(() => trust.assertSender({ sender: petContents, frameUrl: petUrl }, []), /Untrusted window/);
    assert.doesNotThrow(() => trust.assertSender({ sender: panelContents, frameUrl: panelUrl }, [null, panel]));
  });
}

// --- Main process wiring ----------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const main = readFileSync(path.join(here, "..", "main", "index.ts"), "utf8");

/** Each IPC route's channel and the windows it allows, read from the route table. */
function routeWindows() {
  const routes = new Map();
  for (const match of main.matchAll(/channel: "(deskpet:[a-z-]+)",\s+windows: \(\) => \[([^\]]*)\]/g)) {
    routes.set(match[1], match[2].split(",").map((name) => name.trim()));
  }
  return routes;
}

test("main: get-snapshot is the only route both windows share; every other route has one window", () => {
  const routes = routeWindows();
  assert.ok(routes.size > 20, "the route table was read");
  assert.deepEqual(routes.get("deskpet:get-snapshot"), ["petWindow", "panelWindow"]);
  for (const [channel, windows] of routes) {
    if (channel === "deskpet:get-snapshot") continue;
    assert.equal(windows.length, 1, channel);
    assert.ok(["petWindow", "panelWindow"].includes(windows[0]), channel);
  }
  for (const channel of ["deskpet:send-prompt", "deskpet:cancel", "deskpet:end-session", "deskpet:select-conversation", "deskpet:quit"]) {
    assert.deepEqual(routes.get(channel), ["panelWindow"], channel);
  }
  for (const channel of ["deskpet:quick-send", "deskpet:quick-cancel", "deskpet:set-quick-bubble", "deskpet:move-pet"]) {
    assert.deepEqual(routes.get(channel), ["petWindow"], channel);
  }
});

test("main: loading, navigation and IPC all use the exact entrypoints", () => {
  assert.match(main, /assertSender\(event, route\.windows\(\)\)/, "every route still checks its sender");
  assert.match(main, /rendererTrust\.assertSender\(/);
  assert.match(main, /await win\.loadURL\(rendererTrust\.entryUrl\(page\)\)/);
  assert.match(main, /rendererTrust\.allowsNavigation\(page, url\)/);
  assert.match(main, /windowPages\.set\(win, "pet"\);\s+wireContents\(win\.webContents, "pet"\)/);
  assert.match(main, /windowPages\.set\(win, "panel"\);\s+wireContents\(win\.webContents, "panel"\)/);
  assert.match(main, /windows: process\.platform === "win32"/);
  // The old suffix and prefix checks are gone.
  assert.doesNotMatch(main, /endsWith\("\/(pet|panel)\.html"\)|startsWith\(DEV_URL\)|isTrustedUrl|loadFile\(/);
  // The rest of the window hardening is unchanged.
  assert.match(main, /setWindowOpenHandler\(\(\) => \(\{ action: "deny" \}\)\)/);
  assert.match(main, /"will-attach-webview", \(event\) => event\.preventDefault\(\)/);
});
