/**
 * A headless system Chromium driven over the DevTools protocol, for tests that need a real
 * browser without a browser dependency. Tests skip, with a reason, only when no browser is found.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { closeBrowser, DEBUGGER_START_MS, endBrowser, startBrowserProcess } from "./browser-process.mjs";

/** The debugging port asked for: 0 lets the browser pick a free one and name it in its output. */
const ANY_FREE_PORT = 0;
/**
 * Retries, and the delay that grows by this much before each, when removing a browser's temp
 * folder after the browser exited: on Windows, files can stay held for a moment after an exit.
 */
const FOLDER_REMOVE_RETRIES = 8;
const FOLDER_REMOVE_RETRY_MS = 150;
/** Time a browser test has besides its browser's start, which `DEBUGGER_START_MS` bounds. */
const BROWSER_TEST_WORK_MS = 30_000;
/** The timeout of a test that drives a browser: a slow start fails with its own reason first. */
export const BROWSER_TEST_TIMEOUT_MS = DEBUGGER_START_MS + BROWSER_TEST_WORK_MS;

/**
 * Where a page script threw, as `Runtime.evaluate` and `Runtime.exceptionThrown` report it.
 * @typedef {{ text: string, exception?: { description?: string } }} ExceptionDetails
 */

/** The DevTools commands these tests send, by the name the protocol gives each. */
export const CdpMethod = Object.freeze({
  BROWSER_CLOSE: "Browser.close",
  TARGET_CREATE_TARGET: "Target.createTarget",
  TARGET_ATTACH_TO_TARGET: "Target.attachToTarget",
  PAGE_ENABLE: "Page.enable",
  PAGE_NAVIGATE: "Page.navigate",
  RUNTIME_ENABLE: "Runtime.enable",
  EMULATION_SET_EMULATED_MEDIA: "Emulation.setEmulatedMedia",
  RUNTIME_EVALUATE: "Runtime.evaluate",
  SYSTEM_INFO_GET_PROCESS_INFO: "SystemInfo.getProcessInfo",
});

/** The DevTools events these tests wait for or listen to, by the name the protocol gives each. */
export const CdpEvent = Object.freeze({
  PAGE_LOAD_EVENT_FIRED: "Page.loadEventFired",
  RUNTIME_EXCEPTION_THROWN: "Runtime.exceptionThrown",
});

/** The empty page the browser starts on, and that a new target opens before it navigates. */
export const BLANK_PAGE_URL = "about:blank";

/**
 * Each command in `CdpMethod`, keyed by its name, with the part of its result these tests read.
 * @typedef {{
 *   [CdpMethod.BROWSER_CLOSE]: {},
 *   [CdpMethod.TARGET_CREATE_TARGET]: { targetId: string },
 *   [CdpMethod.TARGET_ATTACH_TO_TARGET]: { sessionId: string },
 *   [CdpMethod.PAGE_ENABLE]: {},
 *   [CdpMethod.PAGE_NAVIGATE]: {},
 *   [CdpMethod.RUNTIME_ENABLE]: {},
 *   [CdpMethod.EMULATION_SET_EMULATED_MEDIA]: {},
 *   [CdpMethod.RUNTIME_EVALUATE]: { result: { value?: unknown }, exceptionDetails?: ExceptionDetails },
 *   [CdpMethod.SYSTEM_INFO_GET_PROCESS_INFO]: { processInfo: { type: string, id: number }[] },
 * }} CdpResults
 */

/**
 * Each event in `CdpEvent`, keyed by its name, with the params these tests read.
 * @typedef {{
 *   [CdpEvent.PAGE_LOAD_EVENT_FIRED]: {},
 *   [CdpEvent.RUNTIME_EXCEPTION_THROWN]: { exceptionDetails: ExceptionDetails },
 * }} CdpEvents
 */

/**
 * @typedef {{
 *   send: <M extends keyof CdpResults>(method: M, params?: object, sessionId?: string) => Promise<CdpResults[M]>,
 *   waitEvent: <E extends keyof CdpEvents>(method: E, sessionId?: string) => Promise<CdpEvents[E]>,
 *   onEvent: <E extends keyof CdpEvents>(method: E, listener: (params: CdpEvents[E], sessionId?: string) => void) => void,
 * }} Cdp
 */

/**
 * One DevTools message off the wire: a command's reply (`id`) or an event (`method`).
 * @typedef {{ id?: number, error?: unknown, result?: unknown, method?: string, params?: unknown, sessionId?: string }} CdpMessage
 */

/**
 * @typedef {{ cdp: Cdp, close: () => Promise<void> }} BrowserSession
 */

/**
 * The first Chromium-family browser on PATH or at a known install location.
 * @returns {string | null}
 */
export function findBrowser() {
  const names = process.platform === "win32"
    ? ["msedge", "chrome", "chromium"]
    : ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"];
  for (const name of names) {
    try {
      const found = execFileSync(process.platform === "win32" ? "where" : "which", [name], { encoding: "utf8" })
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
      if (found) return found;
    } catch {
      // Not on PATH under this name: try the next one.
    }
  }
  const absolute = [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  ];
  return absolute.find((candidate) => existsSync(candidate)) ?? null;
}

/**
 * @param {WebSocket} ws
 * @returns {Cdp}
 */
function connectCdp(ws) {
  let next = 0;
  /** @type {Map<number, { resolve: (value: unknown) => void, reject: (error: Error) => void }>} */
  const pending = new Map();
  /** @type {{ method: string, sessionId?: string, resolve: (params: unknown) => void }[]} */
  const waits = [];
  /** @type {{ method: string, listener: (params: unknown, sessionId?: string) => void }[]} */
  const listeners = [];
  ws.addEventListener("message", (event) => {
    const message = /** @type {CdpMessage} */ (JSON.parse(event.data));
    const item = message.id ? pending.get(message.id) : undefined;
    if (message.id && item) {
      pending.delete(message.id);
      if (message.error) item.reject(new Error(JSON.stringify(message.error)));
      else item.resolve(message.result);
      return;
    }
    for (const { method, listener } of listeners) if (method === message.method) listener(message.params, message.sessionId);
    for (let index = waits.length - 1; index >= 0; index -= 1) {
      const wait = waits[index];
      if (wait.method === message.method && (!wait.sessionId || wait.sessionId === message.sessionId)) {
        waits.splice(index, 1);
        wait.resolve(message.params);
      }
    }
  });
  return {
    send(method, params = {}, sessionId) {
      const id = ++next;
      return new Promise((resolve, reject) => {
        // The browser answers with the result shape of the command sent (CdpResults).
        pending.set(id, { resolve: (value) => resolve(/** @type {CdpResults[typeof method]} */ (value)), reject });
        ws.send(JSON.stringify({ id, method, params, sessionId }));
      });
    },
    waitEvent(method, sessionId) {
      return new Promise((resolve) => waits.push({
        method, sessionId, resolve: (params) => resolve(/** @type {CdpEvents[typeof method]} */ (params)),
      }));
    },
    onEvent(method, listener) {
      listeners.push({ method, listener: (params, sessionId) => listener(/** @type {CdpEvents[typeof method]} */ (params), sessionId) });
    },
  };
}

/**
 * Starts a headless browser with its profile under `dir` and connects to it.
 * @param {string} browser
 * @param {string} dir
 * @returns {Promise<BrowserSession>}
 */
export async function openBrowser(browser, dir) {
  const { proc, webSocketDebuggerUrl } = await startBrowserProcess(browser, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--no-first-run",
    "--allow-file-access-from-files",
    `--remote-debugging-port=${ANY_FREE_PORT}`,
    "--remote-allow-origins=*",
    `--user-data-dir=${path.join(dir, "profile")}`,
    BLANK_PAGE_URL,
  ]);
  try {
    const ws = new WebSocket(webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    const cdp = connectCdp(ws);
    return {
      cdp,
      async close() {
        await closeBrowser(proc, () => {
          // The browser may exit before it answers; its exit, awaited by closeBrowser, is the answer.
          cdp.send(CdpMethod.BROWSER_CLOSE).catch((/** @type {unknown} */ refused) => {
            process.emitWarning(`The browser refused to close, so it is ended: ${refused}`);
          });
        });
        ws.close();
      },
    };
  } catch (error) {
    await endBrowser(proc);
    throw error;
  }
}

/**
 * Removes a browser's temp folder, or throws with the reason it could not.
 * @param {string} dir
 * @param {(dir: string, options: import("node:fs").RmOptions) => void} [remove] the removal; only the test of a failing one replaces it
 */
export function removeBrowserFolder(dir, remove = rmSync) {
  try {
    remove(dir, { recursive: true, force: true, maxRetries: FOLDER_REMOVE_RETRIES, retryDelay: FOLDER_REMOVE_RETRY_MS });
  } catch (error) {
    const { code, message } = /** @type {NodeJS.ErrnoException} */ (error);
    throw new Error(`Could not remove the browser's temp folder ${dir} (${code ?? message})`, { cause: error });
  }
}

/**
 * Runs `use` in a new headless browser whose profile is in a new temp folder named `prefix…`,
 * then ends the browser, waits for it to exit, and removes the folder. The folder is removed
 * whether `use` passed or not; a failure of `use` and of the cleanup are each reported.
 * @template T
 * @param {string} browser
 * @param {string} prefix
 * @param {(opened: { cdp: Cdp, dir: string }) => Promise<T>} use
 * @returns {Promise<T>}
 */
export async function withBrowser(browser, prefix, use) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  /** @type {unknown[]} */
  const errors = [];
  /** @type {BrowserSession | null} */
  let session = null;
  /** @type {T | undefined} */
  let result;
  try {
    session = await openBrowser(browser, dir);
    result = await use({ cdp: session.cdp, dir });
  } catch (error) {
    errors.push(error);
  }
  try {
    await session?.close();
  } catch (error) {
    errors.push(error);
  }
  try {
    removeBrowserFolder(dir);
  } catch (error) {
    errors.push(error);
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, errors.map((error) => /** @type {Error} */ (error).message).join("\n"));
  return /** @type {T} */ (result);
}
