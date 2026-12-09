/**
 * A headless system Chromium driven over the DevTools protocol, for tests that need a real
 * browser without a browser dependency. Tests skip, with a reason, only when no browser is found.
 */
import { spawn, execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";

const DEBUGGER_START_MS = 10_000;
const DEBUGGER_POLL_MS = 100;
const LOOPBACK = "127.0.0.1";

/**
 * @typedef {{
 *   send: (method: string, params?: object, sessionId?: string) => Promise<any>,
 *   waitEvent: (method: string, sessionId?: string) => Promise<any>,
 *   onEvent: (method: string, listener: (params: any, sessionId?: string) => void) => void,
 * }} Cdp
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

/** @returns {Promise<number>} */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, LOOPBACK, () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
    server.on("error", reject);
  });
}

/**
 * @param {number} port
 * @returns {Promise<{ webSocketDebuggerUrl: string }>}
 */
async function waitForJson(port) {
  const deadline = Date.now() + DEBUGGER_START_MS;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://${LOOPBACK}:${port}/json/version`);
      if (response.ok) return response.json();
    } catch {
      // The browser is still starting: poll again until the deadline.
    }
    await new Promise((resolve) => setTimeout(resolve, DEBUGGER_POLL_MS));
  }
  throw new Error("Browser debugger did not start");
}

/**
 * @param {WebSocket} ws
 * @returns {Cdp}
 */
function connectCdp(ws) {
  let next = 0;
  /** @type {Map<number, { resolve: (value: any) => void, reject: (error: Error) => void }>} */
  const pending = new Map();
  /** @type {{ method: string, sessionId?: string, resolve: (params: any) => void }[]} */
  const waits = [];
  /** @type {{ method: string, listener: (params: any, sessionId?: string) => void }[]} */
  const listeners = [];
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    const item = message.id ? pending.get(message.id) : undefined;
    if (item) {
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
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params, sessionId }));
      });
    },
    waitEvent(method, sessionId) {
      return new Promise((resolve) => waits.push({ method, sessionId, resolve }));
    },
    onEvent(method, listener) {
      listeners.push({ method, listener });
    },
  };
}

/**
 * Ends the browser and everything it started (its own process group on POSIX).
 * @param {import("node:child_process").ChildProcess} proc
 */
function killBrowser(proc) {
  try {
    if (process.platform === "win32" || proc.pid === undefined) proc.kill();
    else process.kill(-proc.pid, "SIGKILL");
  } catch {
    // The group is already gone; make sure the browser itself is too.
    try { proc.kill(); } catch { /* already exited */ }
  }
}

/**
 * Starts a headless browser with its profile under `dir` and connects to it.
 * @param {string} browser
 * @param {string} dir
 * @returns {Promise<BrowserSession>}
 */
export async function openBrowser(browser, dir) {
  const port = await freePort();
  const proc = spawn(browser, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--no-first-run",
    "--allow-file-access-from-files",
    `--remote-debugging-port=${port}`,
    "--remote-allow-origins=*",
    `--user-data-dir=${path.join(dir, "profile")}`,
    "about:blank",
  ], { stdio: "ignore", detached: true });
  try {
    const version = await waitForJson(port);
    const ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    return {
      cdp: connectCdp(ws),
      async close() {
        ws.close();
        killBrowser(proc);
      },
    };
  } catch (error) {
    killBrowser(proc);
    throw error;
  }
}
