import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { BLANK_PAGE_URL, CdpEvent, CdpMethod, findBrowser, openBrowser } from "../../support/chromium.mjs";
import { FOCUS_RING_PROBE, readSettledFocusRing } from "./focus-ring.mjs";

/*
 * The focus-ring reader of the visual suite, in a headless Chromium on the app's own tokens.css.
 * The visual suite reads the ring right after a key press, with reduced motion on. Focus and the
 * read happen here in one task, so no animation frame can run in between: the case that, on the
 * Windows runner, happened only now and then.
 */

const TOKENS_CSS = path.resolve(import.meta.dirname, "../../../src/renderer/tokens.css");
const TARGET_ID = "target";
/** The header buttons' text colour, which an outline without its own colour takes. */
const TARGET_STYLE = "color: var(--dp-text-subtle)";
const RING_STYLE = "solid";
const RING_WIDTH_PX = 2;
const RING_OFFSET_PX = 2;
const TEST_TIMEOUT_MS = 30_000;

/** Media features the page is emulated with, as `CdpMethod.EMULATION_SET_EMULATED_MEDIA` names them. */
const Media = Object.freeze({ COLOR_SCHEME: "prefers-color-scheme", REDUCED_MOTION: "prefers-reduced-motion" });
const Scheme = Object.freeze({ LIGHT: "light", DARK: "dark" });
const Motion = Object.freeze({ REDUCE: "reduce", NO_PREFERENCE: "no-preference" });

/**
 * @typedef {Awaited<ReturnType<typeof readSettledFocusRing>>} FocusRingReading
 * @typedef {{ width: number, colour: string, transitions: number }} ImmediateReading
 * @typedef {{ atOnce: ImmediateReading, settled: FocusRingReading }} Readings
 */

/**
 * Focuses the target and, in the same task, reads its outline at once (as the suite used to) and
 * then through the reader (as it does now). The reader is sent as source, as Playwright sends it.
 */
const FOCUS_AND_READ = `(async () => {
  const node = document.getElementById(${JSON.stringify(TARGET_ID)});
  node.focus();
  const style = getComputedStyle(node);
  const atOnce = {
    width: Number.parseFloat(style.outlineWidth),
    colour: style.outlineColor,
    transitions: node.getAnimations().filter((animation) => animation instanceof CSSTransition).length,
  };
  const settled = await (${readSettledFocusRing.toString()})(node, ${JSON.stringify(FOCUS_RING_PROBE)});
  return { atOnce, settled };
})()`;

/**
 * A page with one button under the app's tokens.css, in the given theme and motion preference.
 * Returns what `FOCUS_AND_READ` saw.
 * @param {string} browser
 * @param {{ scheme: string, motion: string }} media
 * @returns {Promise<Readings>}
 */
async function focusAndRead(browser, media) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "deskpet-focus-ring-"));
  let session = null;
  try {
    const page = path.join(dir, "page.html");
    writeFileSync(page, `<!doctype html><html><head><link rel="stylesheet" href="${pathToFileURL(TOKENS_CSS).href}"></head>`
      + `<body><button id="${TARGET_ID}" style="${TARGET_STYLE}">History</button></body></html>`);
    session = await openBrowser(browser, dir);
    const { cdp } = session;
    const { targetId } = await cdp.send(CdpMethod.TARGET_CREATE_TARGET, { url: BLANK_PAGE_URL });
    const { sessionId } = await cdp.send(CdpMethod.TARGET_ATTACH_TO_TARGET, { targetId, flatten: true });
    await cdp.send(CdpMethod.PAGE_ENABLE, {}, sessionId);
    await cdp.send(CdpMethod.EMULATION_SET_EMULATED_MEDIA, {
      features: [{ name: Media.COLOR_SCHEME, value: media.scheme }, { name: Media.REDUCED_MOTION, value: media.motion }],
    }, sessionId);
    const loaded = cdp.waitEvent(CdpEvent.PAGE_LOAD_EVENT_FIRED, sessionId);
    await cdp.send(CdpMethod.PAGE_NAVIGATE, { url: pathToFileURL(page).href }, sessionId);
    await loaded;
    const result = await cdp.send(CdpMethod.RUNTIME_EVALUATE, { expression: FOCUS_AND_READ, awaitPromise: true, returnByValue: true }, sessionId);
    if (result.exceptionDetails) throw new Error(`Page threw: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
    return /** @type {Readings} */ (result.result.value);
  } finally {
    await session?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }
}

/**
 * The reading is DeskPet's focus ring: shown on keyboard focus, solid, 2 px, in `--dp-state`.
 * @param {FocusRingReading} ring
 */
function assertRing(ring) {
  assert.equal(ring.focusVisible, true);
  assert.deepEqual(
    { style: ring.style, width: ring.width, offset: ring.offset, colour: ring.colour },
    { style: RING_STYLE, width: RING_WIDTH_PX, offset: RING_OFFSET_PX, colour: ring.stateColour },
  );
}

const browser = findBrowser();
const needsBrowser = { timeout: TEST_TIMEOUT_MS, skip: browser ? false : "no Chromium browser on PATH" };

for (const scheme of [Scheme.LIGHT, Scheme.DARK]) {
  test(`with reduced motion (${scheme}), the ring is read after its transitions, not before`, needsBrowser, async () => {
    const { atOnce, settled } = await focusAndRead(/** @type {string} */ (browser), { scheme, motion: Motion.REDUCE });
    // The race is really there: right after focus the outline is still transitioning, and a read
    // at that moment gets the unfocused outline, the values the Windows runner reported.
    assert.ok(atOnce.transitions > 0, "focus starts outline transitions under reduced motion");
    assert.notEqual(atOnce.colour, settled.stateColour);
    assert.notEqual(atOnce.width, RING_WIDTH_PX);
    assertRing(settled);
  });
}

test("without reduced motion nothing transitions, and the reader returns the ring at once", needsBrowser, async () => {
  const { atOnce, settled } = await focusAndRead(/** @type {string} */ (browser), { scheme: Scheme.LIGHT, motion: Motion.NO_PREFERENCE });
  assert.equal(atOnce.transitions, 0);
  assert.deepEqual({ width: atOnce.width, colour: atOnce.colour }, { width: RING_WIDTH_PX, colour: settled.stateColour });
  assertRing(settled);
});
