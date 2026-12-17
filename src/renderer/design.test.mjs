import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { build } from "vite";
import { copyFontLicenses, FONT_LICENSE_FILES } from "../../scripts/copy-font-licenses.mjs";
import { readRendererStyles } from "../../tests/support/renderer-css.mjs";
import { BROWSER_TEST_TIMEOUT_MS, findBrowser, withBrowser } from "../../tests/support/chromium.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const renderer = path.join(root, "src/renderer");
const tokensCss = readFileSync(path.join(renderer, "tokens.css"), "utf8");
const stylesCss = readRendererStyles();

const DAY = {
  "--dp-bg": "#F5EEE3",
  "--dp-header": "#ECE2D1",
  "--dp-line": "#DDCFB8",
  "--dp-surface": "#FFFBF5",
  "--dp-surface-2": "#FBF6EE",
  "--dp-chip": "#F1E8DA",
  "--dp-text": "#3A2E22",
  "--dp-text-subtle": "#6E5E48",
  "--dp-text-disabled": "#A5947A",
  "--dp-fur": "#E39B3A",
  "--dp-on-fur": "#2B1A04",
  "--dp-user": "#F3D29C",
  "--dp-on-user": "#3B2608",
  "--dp-state": "#3D66B5",
  "--dp-ok": "#6E8B5A",
  "--dp-danger": "#B3442C",
  "--dp-warn-bg": "#F8E7DD",
  "--dp-warn-line": "#EBC8B6",
  "--dp-warn-text": "#6B3524",
  "--dp-code-bg": "#FBF7F0",
  "--dp-code-line": "#E3D6C1",
  "--dp-syn-keyword": "#9B3F86",
  "--dp-syn-string": "#4F7A3A",
  "--dp-syn-function": "#2F5FA8",
  "--dp-syn-number": "#B0601A",
  "--dp-syn-comment": "#8E8272",
  "--dp-shadow": "0 18px 44px rgba(52,34,10,.28)",
};

const NIGHT = {
  "--dp-bg": "#111723",
  "--dp-header": "#182032",
  "--dp-line": "#263043",
  "--dp-surface": "#182032",
  "--dp-surface-2": "#151C2C",
  "--dp-chip": "#1F2940",
  "--dp-text": "#E6ECF5",
  "--dp-text-subtle": "#9AA6BA",
  "--dp-text-disabled": "#67738A",
  "--dp-fur": "#F2AE4E",
  "--dp-on-fur": "#21160A",
  "--dp-user": "#3A2D1B",
  "--dp-on-user": "#FCE3BD",
  "--dp-state": "#7FA2F2",
  "--dp-ok": "#6CC08A",
  "--dp-danger": "#F0866A",
  "--dp-warn-bg": "#3A1E1A",
  "--dp-warn-line": "#5C2E25",
  "--dp-warn-text": "#F6C2B4",
  "--dp-code-bg": "#0D1320",
  "--dp-code-line": "#263043",
  "--dp-syn-keyword": "#D6A2F0",
  "--dp-syn-string": "#8FD3A4",
  "--dp-syn-function": "#93B8FF",
  "--dp-syn-number": "#F5B56A",
  "--dp-syn-comment": "#67738A",
  "--dp-shadow": "0 22px 50px rgba(0,0,0,.55)",
};

const SHARED = {
  "--dp-font-ui": '"Figtree", "Segoe UI Variable", "Segoe UI", system-ui, sans-serif',
  "--dp-font-mono": '"JetBrains Mono", Consolas, ui-monospace, monospace',
  "--dp-space": "4px",
  "--dp-pad-panel": "14px",
  "--dp-gap-message": "12px",
  "--dp-pad-header-y": "9px",
  "--dp-pad-header-x": "10px",
  "--dp-composer-margin": "6px 10px 4px",
  "--dp-pad-composer": "9px 10px 8px",
  "--dp-radius-panel": "16px",
  "--dp-radius-bubble": "16px",
  "--dp-radius-card": "12px",
  "--dp-radius-code": "10px",
  "--dp-radius-composer": "14px",
  "--dp-radius-button": "8px",
  "--dp-radius-input": "8px",
  "--dp-radius-chip": "999px",
  "--dp-radius-portrait": "12px",
  "--dp-radius-user": "14px 14px 4px 14px",
  "--dp-focus-width": "2px",
  "--dp-focus-offset": "2px",
  "--dp-icon-size": "16px",
  "--dp-icon-stroke": "1.6",
  "--dp-status-dot": "7px",
  "--dp-type-display-size": "21px",
  "--dp-type-display-leading": "1.2",
  "--dp-type-display-weight": "700",
  "--dp-type-title-size": "15px",
  "--dp-type-title-leading": "1.2",
  "--dp-type-title-weight": "700",
  "--dp-type-body-size": "13.5px",
  "--dp-type-body-leading": "1.5",
  "--dp-type-body-weight": "400",
  "--dp-type-secondary-size": "12.5px",
  "--dp-type-secondary-leading": "1.45",
  "--dp-type-secondary-weight": "400",
  "--dp-type-status-size": "12px",
  "--dp-type-status-leading": "1.4",
  "--dp-type-status-weight": "400",
  "--dp-type-code-size": "11.5px",
  "--dp-type-code-leading": "1.55",
  "--dp-type-code-weight": "400",
  "--dp-type-hint-size": "11px",
  "--dp-type-hint-leading": "1.4",
  "--dp-type-hint-weight": "400",
  "--dp-type-label-size": "10.5px",
  "--dp-type-label-weight": "700",
  "--dp-type-label-tracking": "0.07em",
};

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function declarations(css) {
  const vars = new Map();
  for (const match of css.matchAll(/(--dp-[\w-]+)\s*:\s*([^;]+);/g)) vars.set(match[1], match[2].trim());
  return vars;
}

function splitThemes(css) {
  const clean = stripComments(css);
  const start = clean.search(/@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)/);
  assert.notEqual(start, -1);
  const open = clean.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < clean.length; i += 1) {
    if (clean[i] === "{") depth += 1;
    else if (clean[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        return {
          dark: declarations(clean.slice(open + 1, i)),
          day: declarations(clean.slice(0, start) + clean.slice(i + 1)),
          outside: clean.slice(0, start) + clean.slice(i + 1),
        };
      }
    }
  }
  throw new Error("Unbalanced dark-theme block");
}

function channel(hex, index) {
  const value = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function contrast(a, b) {
  const lum = (hex) => {
    const h = hex.slice(1);
    return 0.2126 * channel(h, 0) + 0.7152 * channel(h, 2) + 0.0722 * channel(h, 4);
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else files.push(full);
  }
  return files;
}

const themes = splitThemes(tokensCss);

test("day and night define the approved palette", () => {
  for (const [name, value] of Object.entries(DAY)) assert.equal(themes.day.get(name), value, name);
  for (const [name, value] of Object.entries(NIGHT)) assert.equal(themes.dark.get(name), value, name);
  assert.equal([...themes.outside.matchAll(/prefers-color-scheme/g)].length, 0);
  assert.equal([...stripComments(tokensCss).matchAll(/prefers-color-scheme/g)].length, 1);
  for (const [name, value] of Object.entries(SHARED)) assert.equal(themes.day.get(name), value, name);
  assert.match(themes.day.get("--dp-font-ui"), /Segoe UI Variable/);
  assert.match(themes.day.get("--dp-font-mono"), /Consolas/);
});

test("readable pairs meet WCAG AA and disabled ink stays non-text", () => {
  const pairs = [
    ["--dp-text", "--dp-bg"],
    ["--dp-text-subtle", "--dp-header"],
    ["--dp-text-subtle", "--dp-bg"],
    ["--dp-text-subtle", "--dp-surface"],
    ["--dp-text-subtle", "--dp-chip"],
    ["--dp-on-user", "--dp-user"],
    ["--dp-on-fur", "--dp-fur"],
    ["--dp-bg", "--dp-state"],
    ["--dp-danger", "--dp-surface"],
    ["--dp-danger", "--dp-bg"],
    ["--dp-danger", "--dp-warn-bg"],
    ["--dp-warn-text", "--dp-warn-bg"],
    ["--dp-text", "--dp-surface"],
    ["--dp-text", "--dp-header"],
    ["--dp-text", "--dp-chip"],
    ["--dp-text", "--dp-code-bg"],
  ];
  for (const palette of [themes.day, themes.dark]) {
    for (const [ink, surface] of pairs) {
      const ratio = contrast(palette.get(ink), palette.get(surface));
      assert.ok(ratio >= 4.5, `${ink} on ${surface} is ${ratio.toFixed(2)}`);
    }
    assert.ok(contrast(palette.get("--dp-text-disabled"), palette.get("--dp-bg")) < 4.5);
  }
  assert.ok(contrast(themes.day.get("--dp-ok"), themes.day.get("--dp-bg")) < 4.5);
  const component = stripComments(stylesCss);
  assert.doesNotMatch(component, /(?<![\w-])color:\s*var\(--dp-ok\)/);
  assert.doesNotMatch(component, /(?<![\w-])color:\s*var\(--dp-text-disabled\)/);
  assert.doesNotMatch(component, /(?<![\w-])color:\s*var\(--dp-syn-comment\)/);
  assert.doesNotMatch(component, /(?<![\w-])color:\s*var\(--dp-syn-number\)/);
  assert.doesNotMatch(component, /#[0-9a-fA-F]{3,8}|rgba?\(|hsla?\(/);
  const opacities = [...component.matchAll(/opacity:\s*([^;]+)/g)].map((match) => match[1].trim());
  assert.ok(opacities.length > 0);
  assert.deepEqual(opacities, opacities.map(() => "1"));
});

test("type, focus, motion, and forced-colors are part of the sheet", () => {
  assert.match(stylesCss, /@import\s+["']\.\/tokens\.css["']/);
  assert.match(tokensCss, /@font-face[\s\S]*font-family:\s*"Figtree"[\s\S]*font-weight:\s*400/);
  assert.match(tokensCss, /font-weight:\s*700[\s\S]*Figtree-Bold\.woff2/);
  assert.match(tokensCss, /font-family:\s*"JetBrains Mono"[\s\S]*font-weight:\s*500[\s\S]*JetBrainsMono-Medium\.woff2/);
  assert.doesNotMatch(`${tokensCss}\n${stylesCss}`, /fonts\.googleapis|fonts\.gstatic/);
  assert.match(tokensCss, /\.dp-display[\s\S]*--dp-type-display-size/);
  assert.match(tokensCss, /\.dp-title[\s\S]*--dp-type-title-size/);
  assert.match(tokensCss, /\.dp-secondary[\s\S]*--dp-type-secondary-size/);
  assert.match(tokensCss, /\.dp-status[\s\S]*--dp-type-status-size/);
  assert.match(tokensCss, /\.dp-hint[\s\S]*--dp-type-hint-size/);
  assert.match(tokensCss, /\.dp-code[\s\S]*--dp-font-mono/);
  assert.match(tokensCss, /:focus-visible[\s\S]*--dp-state/);
  assert.match(tokensCss, /prefers-reduced-motion:\s*reduce/);
  assert.match(stylesCss, /forced-colors:\s*active/);
  assert.match(stylesCss, /CanvasText/);
  // His frames follow the approved rendering rule: smoothed, never nearest-neighbour (7.1).
  assert.doesNotMatch(stylesCss, /image-rendering:\s*(pixelated|crisp-edges)/);
  assert.match(stylesCss, /\.pet-stage\s*\{[^}]*background:\s*transparent[^}]*pointer-events:\s*none/s);
  assert.match(stylesCss, /\.panel-root\s*\{[^}]*background:\s*transparent/s);
});

test("the renderer follows the system scheme and does not store a theme", () => {
  const panel = readFileSync(path.join(renderer, "panel-main.tsx"), "utf8");
  const pet = readFileSync(path.join(renderer, "pet-main.tsx"), "utf8");
  const [main, policy] = ["index.ts", "window-policy.ts"].map((file) => readFileSync(path.join(root, "src/main", file), "utf8"));
  assert.match(panel, /import\s+["']\.\/styles\.css["']/);
  assert.match(pet, /import\s+["']\.\/styles\.css["']/);
  assert.match(readFileSync(path.join(renderer, "use-panel-commands.ts"), "utf8"), /ctrlKey \|\| event\.metaKey/);
  assert.match(pet, /setPassthrough/);
  assert.match(readFileSync(path.join(renderer, "Dinosaurio.tsx"), "utf8"), /prefers-reduced-motion/);
  for (const file of [panel, pet, stylesCss, readFileSync(path.join(renderer, "panel.html"), "utf8"), readFileSync(path.join(renderer, "pet.html"), "utf8")]) {
    assert.doesNotMatch(file, /localStorage|themeSource|data-theme|fonts\.googleapis/);
  }
  assert.doesNotMatch(main, /themeSource/);
  assert.match(policy, /"font-src 'self'",/);
  assert.doesNotMatch(policy, /font-src[^;\n"]*https?:/);
  for (const name of ["panel.html", "pet.html"]) {
    const html = readFileSync(path.join(renderer, name), "utf8");
    assert.match(html, /background:\s*transparent/);
    assert.match(html, /color-scheme:\s*light dark/);
  }
});

test("bundled fonts are unmodified woff2 files with OFL notices", () => {
  const dir = path.join(renderer, "fonts");
  const fonts = readdirSync(dir).filter((name) => name.endsWith(".woff2")).sort();
  assert.deepEqual(fonts, [
    "Figtree-Bold.woff2",
    "Figtree-Medium.woff2",
    "Figtree-Regular.woff2",
    "Figtree-SemiBold.woff2",
    "JetBrainsMono-Medium.woff2",
    "JetBrainsMono-Regular.woff2",
  ]);
  for (const name of fonts) assert.equal(readFileSync(path.join(dir, name)).subarray(0, 4).toString(), "wOF2");
  assert.match(readFileSync(path.join(dir, "OFL-Figtree.txt"), "utf8"), /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.match(readFileSync(path.join(dir, "OFL-Figtree.txt"), "utf8"), /Figtree Project Authors/);
  assert.match(readFileSync(path.join(dir, "OFL-JetBrainsMono.txt"), "utf8"), /JetBrains Mono Project Authors/);
  assert.match(readFileSync(path.join(dir, "NOTICE.txt"), "utf8"), /unmodified/i);
  const copied = copyFontLicenses(root, path.join(mkdtempSync(path.join(os.tmpdir(), "deskpet-licenses-")), "fonts"));
  for (const name of FONT_LICENSE_FILES) assert.equal(existsSync(path.join(copied, name)), true);
  assert.match(readFileSync(path.join(root, "scripts/build.mjs"), "utf8"), /copyFontLicenses/);
});

test("production renderer build keeps both themes and local fonts", { timeout: 60_000 }, async () => {
  const outDir = mkdtempSync(path.join(os.tmpdir(), "deskpet-renderer-"));
  try {
    await build({
      configFile: path.join(root, "vite.config.ts"),
      logLevel: "error",
      build: { outDir, emptyOutDir: true },
    });
    const files = walk(outDir);
    const css = files.filter((file) => file.endsWith(".css")).map((file) => readFileSync(file, "utf8")).join("\n");
    assert.match(css, /--dp-bg:\s*#F5EEE3/i);
    assert.match(css, /--dp-bg:\s*#111723/i);
    assert.match(css, /prefers-color-scheme:\s*dark/);
    assert.match(css, /@font-face/);
    assert.match(css, /Figtree/);
    assert.match(css, /JetBrains Mono/);
    assert.match(css, /Segoe UI Variable/);
    assert.doesNotMatch(css, /fonts\.googleapis|fonts\.gstatic|https?:/);
    const woff = files.filter((file) => file.endsWith(".woff2"));
    assert.equal(woff.length, 6);
    for (const file of woff) assert.equal(readFileSync(file).subarray(0, 4).toString(), "wOF2");
    for (const name of ["panel.html", "pet.html"]) {
      const html = readFileSync(path.join(outDir, name), "utf8");
      assert.match(html, /rel="stylesheet"/);
      assert.match(html, /color-scheme:\s*light dark/);
      assert.match(html, /background:\s*(?:transparent|0 0)[;}]/); // LightningCSS minifies `transparent` to `0 0`
    }
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

const THEME_TEMP_PREFIX = "deskpet-theme-";

/** @typedef {{ bg: string, scheme: string, font: string, loaded: string[] }} SchemeReading */

/**
 * The panel's palette and fonts, as a headless browser shows them in one system colour scheme.
 * @param {string} browser
 * @param {string} scheme
 * @returns {Promise<SchemeReading>}
 */
async function readScheme(browser, scheme) {
  return withBrowser(browser, THEME_TEMP_PREFIX, async ({ cdp, dir }) => {
    const htmlPath = path.join(dir, "panel.html");
    const stylesheet = pathToFileURL(path.join(renderer, "styles.css")).href;
    writeFileSync(htmlPath, `<!doctype html><html><head><link rel="stylesheet" href="${stylesheet}"></head><body><p class="phase">Ready</p><code>deskpet</code></body></html>`);
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Emulation.setEmulatedMedia", {
      media: "screen",
      features: [{ name: "prefers-color-scheme", value: scheme }],
    }, sessionId);
    const loaded = cdp.waitEvent("Page.loadEventFired", sessionId);
    await cdp.send("Page.navigate", { url: pathToFileURL(htmlPath).href }, sessionId);
    await loaded;
    const evaluated = await cdp.send("Runtime.evaluate", {
      expression: `(async () => {
        await document.fonts.ready;
        const root = getComputedStyle(document.documentElement);
        return {
          bg: root.getPropertyValue("--dp-bg").trim(),
          scheme: root.colorScheme,
          font: getComputedStyle(document.body).fontFamily,
          loaded: [...document.fonts].filter((face) => face.status === "loaded").map((face) => face.family + " " + face.weight),
        };
      })()`,
      awaitPromise: true,
      returnByValue: true,
    }, sessionId);
    return /** @type {SchemeReading} */ (evaluated.result.value);
  });
}

const browser = findBrowser();

test("the system color scheme is the renderer palette", { timeout: BROWSER_TEST_TIMEOUT_MS, skip: browser ? false : "no Chromium browser on PATH" }, async () => {
  const day = await readScheme(browser, "light");
  const night = await readScheme(browser, "dark");
  assert.equal(day.bg.toLowerCase(), DAY["--dp-bg"].toLowerCase());
  assert.equal(night.bg.toLowerCase(), NIGHT["--dp-bg"].toLowerCase());
  assert.match(day.scheme, /light/);
  assert.match(night.scheme, /dark/);
  assert.match(day.font, /Figtree/);
  assert.match(night.font, /Figtree/);
  assert.ok(day.loaded.some((face) => /Figtree/.test(face) && /\b400\b/.test(face)), day.loaded.join(", "));
  assert.ok(day.loaded.some((face) => /JetBrains Mono/.test(face) && /\b400\b/.test(face)), day.loaded.join(", "));
});
