/**
 * One-shot live probe: does this machine's `agent acp` advertise and answer session/list?
 * Does not store credentials. Prints redacted, shareable diagnostics to stdout.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { resolveAgentLaunch } from "../src/providers/cursor/launch.mjs";
import {
  formatAuthFailure,
  formatAuthMethods,
  formatFatal,
  formatLaunchLine,
  formatListError,
  formatListSummary,
  formatNotify,
  formatStderrActivity,
  transportFailure,
} from "./probe-session-list-sanitize.mjs";

const cwdProvided = Boolean(process.argv[2]);
const cwd = resolve(process.argv[2] || process.cwd());

let child = null;
let nextId = 1;
const pending = new Map();
let stderrBytes = 0;
let stopped = false;

function rejectPending(error) {
  const failure = transportFailure(error);
  for (const waiter of pending.values()) {
    try { waiter.reject(failure); } catch { /* ignore */ }
  }
  pending.clear();
}

function stop() {
  if (stopped) return;
  stopped = true;
  if (!child) return;
  try { child.stdin?.end(); } catch { /* ignore */ }
  try { child.kill(); } catch { /* ignore */ }
}

async function run() {
  if (!existsSync(cwd)) {
    throw transportFailure(new Error("probe cwd is missing or not a directory"));
  }

  let launch;
  try {
    launch = resolveAgentLaunch();
  } catch (error) {
    throw transportFailure(error);
  }

  child = spawn(launch.command, launch.args, {
    cwd,
    env: { ...process.env, CURSOR_INVOKED_AS: process.env.CURSOR_INVOKED_AS || "agent" },
    shell: false,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });

  // Prevent Node from dumping executable paths on unhandled spawn failures.
  child.on("error", (error) => {
    rejectPending(error);
  });
  child.on("exit", () => {
    if (pending.size > 0) rejectPending(new Error("Cursor ACP process exited"));
  });

  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      // Unrecognized stdout is not acceptance evidence — do not echo it.
      return;
    }
    if (message.id != null && pending.has(message.id)) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiter.reject(Object.assign(new Error(message.error.message || "rpc error"), { rpc: message.error }));
      else waiter.resolve(message.result);
      return;
    }
    if (message.method) {
      const note = formatNotify(message.method);
      if (note) process.stdout.write(`${note}\n`);
    }
  });

  child.stderr.on("data", (chunk) => {
    stderrBytes += Buffer.byteLength(chunk);
  });

  function send(method, params = {}) {
    if (!child || child.killed || stopped) {
      return Promise.reject(transportFailure(new Error("Cursor ACP process is not running")));
    }
    const id = nextId++;
    const message = { jsonrpc: "2.0", id, method, params };
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`timeout waiting for ${method}`));
      }, 60_000);
      pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolvePromise(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      try {
        child.stdin.write(`${JSON.stringify(message)}\n`);
      } catch (error) {
        pending.delete(id);
        clearTimeout(timer);
        reject(transportFailure(error));
      }
    });
  }

  process.stdout.write(`${formatLaunchLine({ note: launch.note, cwdProvided })}\n`);
  const init = await send("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "deskpet-session-list-probe", title: "DeskPet session/list probe", version: "0.1.0" },
  });
  const listCap = init.agentCapabilities?.sessionCapabilities?.list;
  process.stdout.write(`sessionCapabilities.list=${listCap === undefined ? "ABSENT" : "ADVERTISED"}\n`);
  process.stdout.write(`loadSession=${init.agentCapabilities?.loadSession === true}\n`);
  process.stdout.write(`${formatAuthMethods(init.authMethods)}\n`);

  let authenticated = false;
  try {
    await send("authenticate", { methodId: "cursor_login" });
    authenticated = true;
    process.stdout.write("authenticate=ok\n");
  } catch (error) {
    process.stdout.write(`${formatAuthFailure(error)}\n`);
  }

  if (listCap === undefined) {
    process.stdout.write("VERDICT=session/list NOT ADVERTISED — must not call\n");
  } else {
    try {
      const listed = await send("session/list", {});
      for (const line of formatListSummary("emptyParams", listed, cwd)) process.stdout.write(`${line}\n`);
      process.stdout.write("session/list.emptyParams=ok\n");
    } catch (error) {
      process.stdout.write(`${formatListError("emptyParams", error)}\n`);
    }

    try {
      const filtered = await send("session/list", { cwd });
      for (const line of formatListSummary("cwdFilter", filtered, cwd)) process.stdout.write(`${line}\n`);
      process.stdout.write("session/list.cwdFilter=ok\n");
    } catch (error) {
      process.stdout.write(`${formatListError("cwdFilter", error)}\n`);
    }
  }

  process.stdout.write(`authenticated=${authenticated}\n`);
  const stderrNote = formatStderrActivity(stderrBytes);
  if (stderrNote) process.stdout.write(`${stderrNote}\n`);
}

try {
  await run();
} catch (error) {
  process.stdout.write(`${formatFatal(error)}\n`);
  process.exitCode = 1;
} finally {
  stop();
}
