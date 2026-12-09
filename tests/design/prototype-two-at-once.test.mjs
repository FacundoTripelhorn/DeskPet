import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import { LiveStatus } from "../../src/app/live-status.mjs";
import { liveStatus as appLiveStatus } from "../../src/renderer/active-now.mjs";
import { findBrowser, openBrowser } from "../support/chromium.mjs";

/*
 * The design prototype's Simulate › Two at once: two live Cursor sessions, one working on screen,
 * one waiting for an approval in the background. End session acts only on the conversation it
 * names, as in the app, and the prototype's live statuses are the app's.
 */

const PROTOTYPE = path.resolve(import.meta.dirname, "../../docs/design/prototype.html");
const PROTOTYPE_SOURCE = readFileSync(PROTOTYPE, "utf8");

/** The two conversations Two at once seeds (test data, as the prototype names them). */
const Conv = Object.freeze({ WORKING: "la", WAITING: "lb" });
const TITLES = Object.freeze({ [Conv.WORKING]: "Fix the scroll jump", [Conv.WAITING]: "Link the terminal settings" });
const SIMULATE_BUTTONS = Object.freeze(["#simFirst", "#simAway", "#simOther", "#simDisc", "#simTwo"]);
const SIM_TWO = "#simTwo";
const RESET = "#reset";
const HISTORY_BUTTON = "#bHist";
/** The confirmation's ending choice, as the markup carries it in `data-endc`. */
const END_CHOICE = "end";
const PERM_PENDING = "pending";
const PERM_DENIED = "denied";
/** Long enough for any timer a click schedules (the prototype's longest is 2.6 s; replies tick at 45–250 ms). */
const SETTLE_MS = 400;
const TEST_TIMEOUT_MS = 30_000;

/**
 * @typedef {(typeof Conv)[keyof typeof Conv]} ConvId
 * @typedef {{ status: string | null, live: string | null, streaming: boolean, stopped: boolean, perm: string | null }} ConvState
 * @typedef {{ convs: Record<string, ConvState>, busy: boolean, runOwner: string | null }} PageState
 * @typedef {{ evaluate: (expression: string) => Promise<unknown>, errors: string[] }} Page
 */

/** Page-side reader for the two conversations and the one running reply. */
const READ_STATE = `(() => {
  const convs = {};
  for (const id of ${JSON.stringify(Object.values(Conv))}) {
    const c = S.convs.find((x) => x.id === id);
    const m = [...c.messages].reverse().find((x) => x.role === "bot");
    convs[id] = { status: liveStatus(c) ?? null, live: c.live ?? null, streaming: !!m.streaming, stopped: !!m.stopped,
      perm: m.perm ? m.perm.state : null };
  }
  return { convs, busy: S.busy, runOwner: S.run ? S.run.c.id : null };
})()`;

/**
 * @param {number} ms
 * @returns {string}
 */
const settle = (ms) => `new Promise((resolve) => setTimeout(resolve, ${ms}))`;

/**
 * The two conversations and the running reply, read from the page.
 * @param {Page} page
 * @returns {Promise<PageState>}
 */
const readState = async (page) => /** @type {PageState} */ (await page.evaluate(READ_STATE));

/**
 * Opens the prototype in a fresh tab and records every uncaught page error.
 * @param {import("../support/chromium.mjs").Cdp} cdp
 * @returns {Promise<Page>}
 */
async function openPrototype(cdp) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  /** @type {string[]} */
  const errors = [];
  cdp.onEvent("Runtime.exceptionThrown", (params, from) => {
    if (from === sessionId) errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
  });
  await cdp.send("Page.enable", {}, sessionId);
  await cdp.send("Runtime.enable", {}, sessionId);
  const loaded = cdp.waitEvent("Page.loadEventFired", sessionId);
  await cdp.send("Page.navigate", { url: pathToFileURL(PROTOTYPE).href }, sessionId);
  await loaded;
  return {
    errors,
    async evaluate(expression) {
      const result = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (result.exceptionDetails) throw new Error(`Page threw: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
      return result.result.value;
    },
  };
}

/**
 * Runs `scenario` against the prototype in a headless browser, then closes it.
 * @template T
 * @param {string} browser
 * @param {(page: Page) => Promise<T>} scenario
 * @returns {Promise<T>}
 */
async function withPrototype(browser, scenario) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "deskpet-prototype-"));
  let session = null;
  try {
    session = await openBrowser(browser, dir);
    return await scenario(await openPrototype(session.cdp));
  } finally {
    await session?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }
}

/**
 * Two at once, then End session… on one row and confirm it, as a person would.
 * @param {Page} page
 * @param {ConvId} id
 * @returns {Promise<{ before: PageState, after: PageState }>}
 */
async function endFromTwoAtOnce(page, id) {
  await page.evaluate(`document.querySelector(${JSON.stringify(SIM_TWO)}).click()`);
  const before = await readState(page);
  const row = `#hlist button.end[aria-label*=${JSON.stringify(TITLES[id])}]`;
  await page.evaluate(`document.querySelector(${JSON.stringify(row)}).click()`);
  await page.evaluate(`document.querySelector('#endc [data-endc="${END_CHOICE}"]').click()`);
  await page.evaluate(settle(SETTLE_MS));
  return { before, after: await readState(page) };
}

const browser = findBrowser();
const needsBrowser = { timeout: TEST_TIMEOUT_MS, skip: browser ? false : "no Chromium browser on PATH" };

test("ending the waiting background conversation leaves the working reply running", needsBrowser, async () => {
  const { before, after, errors } = await withPrototype(/** @type {string} */ (browser), async (page) => ({
    ...(await endFromTwoAtOnce(page, Conv.WAITING)), errors: page.errors,
  }));
  assert.equal(before.runOwner, Conv.WORKING);
  assert.equal(before.convs[Conv.WAITING].status, LiveStatus.NEEDS_YOU);
  // The other conversation's reply is untouched: still working, still streaming, still its own run.
  assert.equal(after.convs[Conv.WORKING].status, LiveStatus.WORKING);
  assert.equal(after.convs[Conv.WORKING].streaming, true);
  assert.equal(after.convs[Conv.WORKING].stopped, false);
  assert.equal(after.busy, true);
  assert.equal(after.runOwner, Conv.WORKING);
  // The ended one lost its session, and its waiting command was refused, never run.
  assert.equal(after.convs[Conv.WAITING].live, null);
  assert.equal(after.convs[Conv.WAITING].perm, PERM_DENIED);
  assert.deepEqual(errors, []);
});

test("ending the working conversation stops only its own reply", needsBrowser, async () => {
  const { after, errors } = await withPrototype(/** @type {string} */ (browser), async (page) => ({
    ...(await endFromTwoAtOnce(page, Conv.WORKING)), errors: page.errors,
  }));
  assert.equal(after.convs[Conv.WORKING].live, null);
  assert.equal(after.convs[Conv.WORKING].streaming, false);
  assert.equal(after.convs[Conv.WORKING].stopped, true);
  assert.equal(after.busy, false);
  assert.equal(after.runOwner, null);
  assert.equal(after.convs[Conv.WAITING].status, LiveStatus.NEEDS_YOU);
  assert.equal(after.convs[Conv.WAITING].perm, PERM_PENDING);
  assert.deepEqual(errors, []);
});

test("History keeps the remaining live conversation after the other one ends", needsBrowser, async () => {
  const { shown, status, rows, errors } = await withPrototype(/** @type {string} */ (browser), async (page) => {
    await endFromTwoAtOnce(page, Conv.WAITING);
    // Back on the one still working, through History: Active now then lists only the shown one, so it hides.
    await page.evaluate(`document.querySelector(${JSON.stringify(HISTORY_BUTTON)}).click()`);
    await page.evaluate(`document.querySelector('#hlist [data-conv="${Conv.WORKING}"]').click()`);
    const shown = await page.evaluate("S.active");
    await page.evaluate(`document.querySelector(${JSON.stringify(HISTORY_BUTTON)}).click()`);
    const { status } = (await readState(page)).convs[Conv.WORKING];
    const rows = await page.evaluate(`document.querySelectorAll('#hlist [data-conv="${Conv.WORKING}"]').length`);
    return { shown, status, rows, errors: page.errors };
  });
  assert.equal(shown, Conv.WORKING);
  assert.equal(status, LiveStatus.WORKING);
  assert.equal(rows, 1);
  assert.deepEqual(errors, []);
});

test("every Simulate button runs without a page error", needsBrowser, async () => {
  const errors = await withPrototype(/** @type {string} */ (browser), async (page) => {
    for (const button of [...SIMULATE_BUTTONS, RESET]) {
      await page.evaluate(`document.querySelector(${JSON.stringify(button)}).click()`);
      await page.evaluate(settle(SETTLE_MS));
    }
    return page.errors;
  });
  assert.deepEqual(errors, []);
});

/**
 * The prototype's top-level `const <name> = …;` statement, as source.
 * @param {string} name
 * @returns {string}
 */
function topLevelConst(name) {
  const match = PROTOTYPE_SOURCE.match(new RegExp(`^const ${name} = [\\s\\S]*?\\);$`, "m"));
  assert.ok(match, `the prototype defines ${name}`);
  return match[0];
}

test("the prototype's live statuses and their tones are the app's", () => {
  const { prototypeStatus, live } = vm.runInNewContext(
    `${topLevelConst("LiveStatus")}\n${topLevelConst("LIVE")}\n({ prototypeStatus: LiveStatus, live: LIVE })`,
  );
  assert.deepEqual({ ...prototypeStatus }, { ...LiveStatus });
  assert.ok(Object.isFrozen(prototypeStatus));
  assert.deepEqual(Object.keys(live).sort(), Object.values(LiveStatus).sort());
  for (const status of Object.values(LiveStatus)) assert.equal(live[status].tone, appLiveStatus(status).tone, status);
});
