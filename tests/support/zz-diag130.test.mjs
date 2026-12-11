/** TEMPORARY: compares ending the browser by kill and by Browser.close, for the Windows folder lock. Removed before review. */
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { BLANK_PAGE_URL, CdpEvent, CdpMethod, findBrowser, openBrowser, removeBrowserFolder } from "./chromium.mjs";
import { diag, logAlive, tryRemoveOnce } from "./diag130.mjs";

const browser = findBrowser();
for (const mode of ["kill", "graceful", "kill", "graceful", "kill", "graceful", "kill", "graceful", "kill", "graceful", "kill", "graceful"]) {
  test(`diag130 ${mode}`, { timeout: 60_000, skip: browser ? false : "no browser" }, async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "deskpet-diag130-"));
    const page = path.join(dir, "page.html");
    writeFileSync(page, "<!doctype html><p>hi</p>");
    const session = await openBrowser(/** @type {string} */ (browser), dir);
    const { cdp } = session;
    const { targetId } = await cdp.send(CdpMethod.TARGET_CREATE_TARGET, { url: BLANK_PAGE_URL });
    const { sessionId } = await cdp.send(CdpMethod.TARGET_ATTACH_TO_TARGET, { targetId, flatten: true });
    await cdp.send(CdpMethod.PAGE_ENABLE, {}, sessionId);
    const loaded = cdp.waitEvent(CdpEvent.PAGE_LOAD_EVENT_FIRED, sessionId);
    await cdp.send(CdpMethod.PAGE_NAVIGATE, { url: pathToFileURL(page).href }, sessionId);
    await loaded;
    const { processInfo } = await cdp.send(CdpMethod.SYSTEM_INFO_GET_PROCESS_INFO);
    const began = performance.now();
    if (mode === "kill") {
      await session.close();
    } else {
      // @ts-ignore diagnostic only
      const proc = session.proc;
      const exited = new Promise((resolve) => proc.once("exit", resolve));
      // @ts-ignore diagnostic only
      cdp.send("Browser.close").catch(() => {});
      const result = await Promise.race([exited.then(() => "exited"), new Promise((resolve) => setTimeout(() => resolve("timeout"), 10_000))]);
      diag(`graceful: ${result} after ${Math.round(performance.now() - began)} ms`);
      await session.close();
    }
    diag(`${mode}: ended in ${Math.round(performance.now() - began)} ms`);
    logAlive(`${mode} right after exit`, processInfo);
    tryRemoveOnce(`${mode}`, dir);
    logAlive(`${mode} after removal`, processInfo);
    removeBrowserFolder(dir);
  });
}
