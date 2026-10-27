/**
 * One-shot live probe: does this machine's `agent acp` advertise and answer session/list?
 * Does not store credentials. Prints redacted JSON to stdout.
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { resolveAgentLaunch } from "../src/providers/cursor/launch.mjs";

const cwd = resolve(process.argv[2] || process.cwd());
const launch = resolveAgentLaunch();
const child = spawn(launch.command, launch.args, {
  cwd,
  env: { ...process.env, CURSOR_INVOKED_AS: process.env.CURSOR_INVOKED_AS || "agent" },
  shell: false,
  windowsHide: true,
  stdio: ["pipe", "pipe", "pipe"],
});

let nextId = 1;
const pending = new Map();
const lines = createInterface({ input: child.stdout });

function send(method, params = {}) {
  const id = nextId++;
  const message = { jsonrpc: "2.0", id, method, params };
  child.stdin.write(`${JSON.stringify(message)}\n`);
  return new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`timeout waiting for ${method}`));
    }, 60_000);
    pending.set(id, {
      resolve: (value) => { clearTimeout(timer); resolvePromise(value); },
      reject: (error) => { clearTimeout(timer); reject(error); },
    });
  });
}

lines.on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    process.stdout.write(`non-json: ${line.slice(0, 200)}\n`);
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
    process.stdout.write(`notify ${message.method}\n`);
  }
});

child.stderr.on("data", (chunk) => {
  process.stderr.write(`stderr: ${String(chunk).slice(0, 400)}\n`);
});

function stop() {
  try { child.stdin.end(); } catch { /* ignore */ }
  try { child.kill(); } catch { /* ignore */ }
}

try {
  process.stdout.write(`launch=${launch.note} cwd=${cwd}\n`);
  const init = await send("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: "deskpet-session-list-probe", title: "DeskPet session/list probe", version: "0.1.0" },
  });
  process.stdout.write(`initialize.agentCapabilities=${JSON.stringify(init.agentCapabilities)}\n`);
  process.stdout.write(`initialize.authMethods=${JSON.stringify((init.authMethods ?? []).map((m) => m.id))}\n`);
  const listCap = init.agentCapabilities?.sessionCapabilities?.list;
  process.stdout.write(`sessionCapabilities.list=${listCap === undefined ? "ABSENT" : JSON.stringify(listCap)}\n`);
  process.stdout.write(`loadSession=${init.agentCapabilities?.loadSession === true}\n`);

  try {
    await send("authenticate", { methodId: "cursor_login" });
    process.stdout.write("authenticate=ok\n");
  } catch (error) {
    process.stdout.write(`authenticate=failed message=${error.message}\n`);
  }

  function sanitizeSample(sessions) {
    return (Array.isArray(sessions) ? sessions : []).slice(0, 3).map((row) => ({
      sessionId: typeof row?.sessionId === "string" ? `${row.sessionId.slice(0, 8)}…` : typeof row?.sessionId,
      cwd: typeof row?.cwd === "string" ? (row.cwd === cwd ? "(probe-cwd)" : "(other-cwd)") : typeof row?.cwd,
      title: typeof row?.title === "string" ? `[${row.title.length} chars]` : typeof row?.title,
      updatedAt: typeof row?.updatedAt === "string" ? "present" : typeof row?.updatedAt,
    }));
  }

  if (listCap === undefined) {
    process.stdout.write("VERDICT=session/list NOT ADVERTISED — must not call\n");
  } else {
    try {
      const listed = await send("session/list", {});
      // Never dump raw rows (session ids, titles, paths) — acceptance evidence must stay shareable.
      process.stdout.write(`session/list.emptyParams.count=${Array.isArray(listed?.sessions) ? listed.sessions.length : "MISSING"}\n`);
      process.stdout.write(`session/list.emptyParams.nextCursor=${typeof listed?.nextCursor === "string" && listed.nextCursor ? "present" : "absent"}\n`);
      process.stdout.write(`session/list.emptyParams.sample=${JSON.stringify(sanitizeSample(listed?.sessions))}\n`);
    } catch (error) {
      process.stdout.write(`session/list.emptyParams=ERROR code=${error.rpc?.code} message=${error.message}\n`);
    }

    try {
      const filtered = await send("session/list", { cwd });
      process.stdout.write(`session/list.cwdFilter.count=${Array.isArray(filtered?.sessions) ? filtered.sessions.length : "MISSING"}\n`);
      process.stdout.write(`session/list.cwdFilter.nextCursor=${typeof filtered?.nextCursor === "string" && filtered.nextCursor ? "present" : "absent"}\n`);
      process.stdout.write(`session/list.cwdFilter.sample=${JSON.stringify(sanitizeSample(filtered?.sessions))}\n`);
    } catch (error) {
      process.stdout.write(`session/list.cwdFilter=ERROR code=${error.rpc?.code} message=${error.message}\n`);
    }
  }
} catch (error) {
  process.stdout.write(`FATAL=${error.message}\n`);
  process.exitCode = 1;
} finally {
  stop();
}
