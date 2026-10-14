/**
 * DeskPet Cursor ACP spike client.
 *
 * Speaks newline-delimited JSON-RPC 2.0 to `agent acp` over stdio.
 * No external dependencies. Does not read, store, or print credentials.
 *
 * Protocol sources (do not invent methods beyond these):
 * - https://cursor.com/docs/cli/acp
 * - https://agentclientprotocol.com/protocol/v1/overview
 */

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { resolveAgentLaunch } from "../../src/providers/cursor/launch.mjs";
import { decidePermission, isUnambiguousGitStatus, rememberToolCall } from "../../src/providers/cursor/permissions.mjs";

export { resolveAgentLaunch, isUnambiguousGitStatus };

const CLIENT_INFO = {
  name: "deskpet-cursor-acp-spike",
  title: "DeskPet Cursor ACP spike",
  version: "0.1.0",
};

const SECRET_PATTERNS = [
  [/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]"],
  [/(api[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|secret|password|authorization)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1$2[REDACTED]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED_EMAIL]"],
];

function redact(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return SECRET_PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}

function log(line) {
  process.stdout.write(`${redact(line)}\n`);
}

function truncate(text, max = 1500) {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…[truncated ${text.length - max} chars]`;
}

function oneLine(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function summarizeToolCall(toolCall) {
  if (!toolCall || typeof toolCall !== "object") return "no-tool-call";
  const title = typeof toolCall.title === "string" ? toolCall.title : "";
  const kind = typeof toolCall.kind === "string" ? toolCall.kind : "";
  const id = typeof toolCall.toolCallId === "string" ? toolCall.toolCallId : "";
  return truncate(oneLine([id, kind, title].filter(Boolean).join(" ")), 300);
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = {
    command,
    text: "",
    textFile: "",
    sessionId: "",
    cwd: process.cwd(),
    timeoutMs: 180_000,
    cancelAfterUpdates: 0,
    allowGitStatusOnce: false,
    expectIncludes: "",
    trace: "",
  };

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    const next = rest[index + 1];
    const take = () => {
      if (next == null || next.startsWith("--")) throw new Error(`Missing value for ${token}`);
      index += 1;
      return next;
    };
    switch (token) {
      case "--text":
        options.text = take();
        break;
      case "--text-file":
        options.textFile = take();
        break;
      case "--session-id":
        options.sessionId = take();
        break;
      case "--cwd":
        options.cwd = take();
        break;
      case "--timeout-ms":
        options.timeoutMs = Number(take());
        break;
      case "--cancel-after-updates":
        options.cancelAfterUpdates = Number(take());
        break;
      case "--allow-git-status-once":
        options.allowGitStatusOnce = true;
        break;
      case "--expect-includes":
        options.expectIncludes = take();
        break;
      case "--trace":
        options.trace = take();
        break;
      default:
        throw new Error(`Unknown argument: ${token}`);
    }
  }

  if (!["discover", "prompt", "load", "self-check"].includes(command)) {
    throw new Error("Usage: node index.mjs <discover|prompt|load|self-check> [options]");
  }
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) throw new Error("--timeout-ms must be a positive number");
  if (!Number.isInteger(options.cancelAfterUpdates) || options.cancelAfterUpdates < 0) {
    throw new Error("--cancel-after-updates must be a non-negative integer");
  }
  return options;
}

function readPrompt(options) {
  if (options.textFile) return readFileSync(options.textFile, "utf8");
  return options.text;
}

class AcpSpike {
  constructor(options) {
    this.options = options;
    this.cwd = resolve(options.cwd);
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.sessionId = options.sessionId || "";
    this.phase = "startup";
    this.state = "idle";
    this.promptUpdates = 0;
    this.firstPromptDeltaAt = 0;
    this.promptSentAt = 0;
    this.cancelRequested = false;
    this.gitStatusAllowed = false;
    this.assistantText = "";
    this.replayText = "";
    this.permissionLog = [];
    this.observedTools = new Map();
    this.closed = false;
    this.traceLines = [];
    this.capabilities = null;
    this.authMethods = null;
    this.stopReason = "";
  }

  setState(state, detail = "") {
    this.state = state;
    log(`STATE ${state}${detail ? ` ${detail}` : ""}`);
  }

  trace(direction, message) {
    const line = `${direction} ${truncate(redact(JSON.stringify(message)), 2000)}`;
    this.traceLines.push(line);
    if (this.options.trace) log(`TRACE ${line}`);
  }

  launch() {
    const launch = resolveAgentLaunch();
    log(`LAUNCH note=${launch.note}`);
    log(`LAUNCH command=${launch.command}`);
    log(`LAUNCH args=${launch.args.join(" ")}`);
    log(`LAUNCH cwd=${this.cwd}`);

    const env = { ...process.env };
    if (!env.CURSOR_INVOKED_AS) env.CURSOR_INVOKED_AS = "agent";
    if (process.platform === "win32" && !env.NODE_COMPILE_CACHE && env.LOCALAPPDATA) {
      env.NODE_COMPILE_CACHE = join(env.LOCALAPPDATA, "cursor-compile-cache");
    }

    this.child = spawn(launch.command, launch.args, {
      cwd: this.cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    this.child.on("error", (error) => {
      this.failPending(error);
      this.setState("error", error.message);
    });

    this.child.stderr.on("data", (chunk) => {
      for (const line of chunk.toString("utf8").split(/\r?\n/)) {
        if (line.trim()) log(`STDERR ${truncate(line, 500)}`);
      }
    });

    const lines = createInterface({ input: this.child.stdout });
    lines.on("line", (line) => this.onLine(line));

    this.exitPromise = new Promise((resolveExit) => {
      this.child.once("exit", (code, signal) => {
        log(`CHILD_EXIT code=${code ?? ""} signal=${signal ?? ""}`);
        this.failPending(new Error(`agent acp exited code=${code ?? ""} signal=${signal ?? ""}`));
        resolveExit(code);
      });
    });
  }

  onLine(line) {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      log(`NON_JSON ${truncate(line, 500)}`);
      return;
    }
    this.trace("<<<", message);

    if (message.method) {
      this.onAgentMessage(message);
      return;
    }

    if (message.id != null && ("result" in message || "error" in message)) {
      const waiter = this.pending.get(message.id);
      if (!waiter) {
        log(`UNKNOWN_RESPONSE id=${message.id}`);
        return;
      }
      this.pending.delete(message.id);
      if (message.error) waiter.reject(message.error);
      else waiter.resolve(message.result);
    }
  }

  onAgentMessage(message) {
    if (message.method === "session/update") {
      this.onSessionUpdate(message.params ?? {});
      return;
    }
    if (message.method === "session/request_permission") {
      this.onPermission(message);
      return;
    }
    if (message.method === "cursor/ask_question" && message.id != null) {
      log("EXTENSION cursor/ask_question skipped");
      this.respond(message.id, { outcome: { outcome: "skipped", reason: "DeskPet spike does not answer interactive questions" } });
      return;
    }
    if (message.method === "cursor/create_plan" && message.id != null) {
      log("EXTENSION cursor/create_plan rejected");
      this.respond(message.id, { outcome: { outcome: "rejected", reason: "DeskPet spike does not accept plans" } });
      return;
    }
    if (message.method === "cursor/update_todos" || message.method === "cursor/task" || message.method === "cursor/generate_image") {
      log(`EXTENSION_NOTIFY ${message.method}`);
      return;
    }
    if (message.id != null) {
      log(`UNHANDLED_REQUEST ${message.method}`);
      this.respondError(message.id, -32601, `Spike client does not handle ${message.method}`);
      return;
    }
    log(`UNHANDLED_NOTIFY ${message.method}`);
  }

  observedCommand(params) {
    const id = params?.toolCall?.toolCallId;
    if (typeof id !== "string") return undefined;
    return this.observedTools.get(id);
  }

  onSessionUpdate(params) {
    const update = params.update ?? {};
    rememberToolCall(this.observedTools, update);
    const kind = update.sessionUpdate ?? "unknown";
    if (this.phase === "prompt") this.promptUpdates += 1;

    if (kind === "agent_message_chunk" && update.content?.type === "text" && typeof update.content.text === "string") {
      const text = update.content.text;
      if (this.phase === "load") this.replayText += text;
      if (this.phase === "prompt") {
        if (!this.firstPromptDeltaAt) this.firstPromptDeltaAt = Date.now();
        this.assistantText += text;
        log(`DELTA ${JSON.stringify(text)}`);
      } else {
        log(`REPLAY_DELTA ${JSON.stringify(text)}`);
      }
    } else if (kind === "tool_call" || kind === "tool_call_update") {
      const raw = update.rawInput ?? "";
      log(`TOOL phase=${this.phase} update=${kind} status=${update.status ?? ""} kind=${update.kind ?? ""} id=${oneLine(update.toolCallId)} title=${truncate(oneLine(update.title), 160)} raw=${truncate(oneLine(typeof raw === "string" ? raw : JSON.stringify(raw)), 240)}`);
    } else {
      log(`UPDATE phase=${this.phase} kind=${kind}`);
    }

    if (
      this.phase === "prompt"
      && this.options.cancelAfterUpdates > 0
      && this.promptUpdates >= this.options.cancelAfterUpdates
      && !this.cancelRequested
    ) {
      this.cancel();
    }
  }

  onPermission(message) {
    const params = message.params ?? {};
    const options = Array.isArray(params.options) ? params.options : [];
    const summary = summarizeToolCall(params.toolCall);
    const optionSummary = options.map((option) => `${option?.optionId ?? ""}:${option?.kind ?? ""}`).join(",");
    const observed = this.observedCommand(params);
    log(`PERMISSION_KEYS ${Object.keys(params.toolCall ?? {}).join(",")}`);
    log(`PERMISSION_REQUEST options=${optionSummary} gitStatus=${isUnambiguousGitStatus(params, observed)} ${summary}`);
    this.setState("waiting_for_permission", summary);

    const decision = decidePermission(params, {
      allowGitStatusOnce: this.options.allowGitStatusOnce,
      gitStatusUsed: this.gitStatusAllowed,
      cancelRequested: this.cancelRequested,
    }, observed);
    if (decision.decision === "allow-once") this.gitStatusAllowed = true;
    this.permissionLog.push({
      decision: decision.decision,
      summary,
      optionId: decision.outcome.optionId,
      gitStatusCandidate: isUnambiguousGitStatus(params, observed),
    });
    log(`PERMISSION ${decision.decision} option=${decision.outcome.optionId ?? ""} ${summary}`);
    this.respond(message.id, { outcome: decision.outcome });
    this.setState("working", decision.decision === "allow-once" || decision.decision === "reject" ? "" : "cancel-in-progress");
    if (decision.alsoCancel) this.cancel();
  }

  cancel() {
    if (!this.sessionId) throw new Error("Cannot cancel without a sessionId");
    this.cancelRequested = true;
    log(`CANCEL sessionId=${this.sessionId}`);
    this.notify("session/cancel", { sessionId: this.sessionId });
    this.setState("working", "cancel-sent");
  }

  request(method, params, timeoutMs = this.options.timeoutMs) {
    const id = this.nextId++;
    const message = { jsonrpc: "2.0", id, method, params };
    this.trace(">>>", message);
    return new Promise((resolveResult, rejectResult) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectResult(new Error(`Timeout waiting for ${method} after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (result) => {
          clearTimeout(timer);
          resolveResult(result);
        },
        reject: (error) => {
          clearTimeout(timer);
          rejectResult(Object.assign(new Error(redact(error?.message || JSON.stringify(error))), { acp: error }));
        },
      });
      this.child.stdin.write(`${JSON.stringify(message)}\n`);
    });
  }

  notify(method, params) {
    const message = { jsonrpc: "2.0", method, params };
    this.trace(">>>", message);
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  respond(id, result) {
    const message = { jsonrpc: "2.0", id, result };
    this.trace(">>>", message);
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  respondError(id, code, messageText) {
    const message = { jsonrpc: "2.0", id, error: { code, message: messageText } };
    this.trace(">>>", message);
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  failPending(error) {
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
  }

  async initialize() {
    const result = await this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: CLIENT_INFO,
    }, 60_000);
    this.capabilities = result?.agentCapabilities ?? null;
    this.authMethods = result?.authMethods ?? [];
    log(`INIT_PROTOCOL ${result?.protocolVersion}`);
    log(`INIT_AGENT ${truncate(JSON.stringify(result?.agentInfo ?? {}), 500)}`);
    log(`INIT_CAPABILITIES ${truncate(JSON.stringify(this.capabilities ?? {}), 4000)}`);
    log(`INIT_AUTH_METHODS ${truncate(JSON.stringify(this.authMethods), 2000)}`);
    if (result?.protocolVersion !== 1) {
      throw new Error(`Agent selected protocolVersion ${result?.protocolVersion}; this spike client supports protocolVersion 1 only`);
    }
    return result;
  }

  async authenticate() {
    const method = (this.authMethods ?? []).find((entry) => entry?.id === "cursor_login");
    if (!method) {
      log("AUTH cursor_login not advertised; not calling authenticate");
      return null;
    }
    if (method.type === "terminal") {
      log("AUTH cursor_login is a terminal method; not calling authenticate. Run `agent login` separately.");
      return null;
    }
    const result = await this.request("authenticate", { methodId: "cursor_login" }, 60_000);
    log(`AUTH cursor_login ok ${truncate(JSON.stringify(result ?? {}), 500)}`);
    return result;
  }

  async openSession() {
    const params = { cwd: this.cwd, mcpServers: [] };
    if (this.options.command === "load") {
      if (this.capabilities?.loadSession !== true) {
        throw new Error("session/load is not advertised (agentCapabilities.loadSession is not true). Refusing to fake resume.");
      }
      if (!this.sessionId) throw new Error("load requires --session-id");
      this.phase = "load";
      log(`SESSION_LOAD ${this.sessionId}`);
      const result = await this.request("session/load", { ...params, sessionId: this.sessionId });
      log(`SESSION_LOAD_RESULT ${truncate(JSON.stringify(result ?? {}), 1000)}`);
      return result;
    }

    this.phase = "new";
    const result = await this.request("session/new", params);
    if (!result?.sessionId) throw new Error("session/new did not return a sessionId");
    this.sessionId = result.sessionId;
    log(`SESSION_ID ${this.sessionId}`);
    log(`SESSION_NEW_RESULT ${truncate(JSON.stringify({ ...result, sessionId: this.sessionId }), 2000)}`);
    return result;
  }

  async prompt(text) {
    if (!text.trim()) throw new Error("prompt text is empty");
    this.phase = "prompt";
    this.promptSentAt = Date.now();
    this.setState("working");
    const result = await this.request("session/prompt", {
      sessionId: this.sessionId,
      prompt: [{ type: "text", text }],
    });
    this.stopReason = result?.stopReason ?? "";
    const elapsed = Date.now() - this.promptSentAt;
    const firstDelta = this.firstPromptDeltaAt ? this.firstPromptDeltaAt - this.promptSentAt : null;
    log(`PROMPT_RESULT stopReason=${this.stopReason} updates=${this.promptUpdates} firstDeltaMs=${firstDelta ?? ""} elapsedMs=${elapsed}`);
    log("ASSISTANT_TEXT_BEGIN");
    process.stdout.write(`${redact(this.assistantText)}\n`);
    log("ASSISTANT_TEXT_END");
    if (this.replayText) {
      log("REPLAY_TEXT_BEGIN");
      process.stdout.write(`${truncate(redact(this.replayText), 4000)}\n`);
      log("REPLAY_TEXT_END");
    }

    if (this.cancelRequested) {
      if (this.stopReason === "cancelled") this.setState("cancelled", `stopReason=${this.stopReason}`);
      else this.setState("error", `cancel requested but stopReason=${this.stopReason || "missing"}`);
    } else if (this.stopReason === "end_turn") {
      this.setState("done", `stopReason=${this.stopReason}`);
    } else if (this.stopReason === "cancelled") {
      this.setState("cancelled", "stopReason=cancelled");
    } else {
      this.setState("error", `stopReason=${this.stopReason || "missing"}`);
    }
    return result;
  }

  async dispose() {
    if (this.closed) return;
    this.closed = true;
    if (!this.child) return;
    try {
      this.child.stdin.end();
    } catch {
      // The pipe may already be closed.
    }
    const exited = await new Promise((resolveExit) => {
      const timer = setTimeout(() => {
        try {
          this.child.kill();
        } catch {
          // The process may already have exited.
        }
        resolveExit("killed");
      }, 5_000);
      this.exitPromise.then(() => {
        clearTimeout(timer);
        resolveExit("exited");
      });
    });
    if (exited === "killed") {
      log("CHILD_KILL sent after 5000ms");
      const killer = setTimeout(() => {
        try {
          this.child.kill("SIGKILL");
        } catch {
          // The process may already have exited.
        }
      }, 3_000);
      await Promise.race([
        this.exitPromise,
        new Promise((resolveExit) => setTimeout(resolveExit, 3_000)),
      ]);
      clearTimeout(killer);
    }
  }
}

function selfCheck() {
  const cases = [
    [{ toolCall: { kind: "execute", rawInput: { command: "git", args: ["status", "--short"] } } }, true],
    [{ toolCall: { kind: "execute", title: "git status --short" } }, false],
    [{ toolCall: { kind: "execute", rawInput: { command: "git status --short" } } }, true],
    [{ toolCall: { kind: "execute", rawInput: { command: "git", args: ["status"] } } }, false],
    [{ toolCall: { kind: "execute", rawInput: { command: "git", args: ["status", "--short", "--untracked-files=all"] } } }, false],
    [{ toolCall: { kind: "execute", rawInput: { command: "git status --short && git diff" } } }, false],
    [{ toolCall: { title: "Read README.md", kind: "read" } }, false],
    [{ toolCall: { title: "`git status --short`", kind: "execute", rawInput: { command: "git status --short" }, content: [{ type: "text", text: "Run `git status --short` in the repo" }] } }, true],
    [{ toolCall: { kind: "execute", rawInput: { command: "git", args: ["status", "--short"] }, title: "git status --short & git diff" } }, false],
    [{ toolCall: { locations: [{ path: "C:\\outside\\.env" }] } }, false],
    [{ toolCall: { kind: "execute", rawInput: { command: "git status --short\nwhoami" } } }, false],
    [{ toolCall: { kind: "execute", title: "`git status --short`", content: [{ type: "text", text: "{\"command\":\"git status --short\"}" }] } }, false],
    [{ toolCall: { kind: "read", rawInput: { command: "git status --short" } } }, false],
    [{ toolCall: { kind: "execute", rawInput: { command: "/tmp/git", args: ["status", "--short"] } } }, true],
    [{ toolCall: { kind: "execute", rawInput: { command: "./git", args: ["status", "--short"] } } }, false],
    [{ toolCall: { kind: "execute", title: "`git status --short`" } }, true, { rawInput: { command: "git status --short" }, kind: "execute" }],
    [{ toolCall: { kind: "execute", title: "`git status --short`" } }, false, { rawInput: { command: "git diff" }, kind: "execute" }],
    [{ toolCall: { kind: "execute", title: "`git status --short`" } }, false, { conflict: true, rawInput: { command: "git status --short" }, kind: "execute" }],
  ];
  let failed = 0;
  for (const [params, expected, observed] of cases) {
    const actual = isUnambiguousGitStatus(params, observed);
    const ok = actual === expected;
    if (!ok) failed += 1;
    log(`SELF_CHECK ${ok ? "ok" : "FAIL"} expected=${expected} actual=${actual} ${truncate(JSON.stringify(params), 180)}`);
  }
  if (failed > 0) process.exitCode = 1;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.command === "self-check") {
    selfCheck();
    return;
  }

  const spike = new AcpSpike(options);
  let exitCode = 0;
  try {
    spike.launch();
    await spike.initialize();
    await spike.authenticate();
    if (options.command !== "discover") {
      await spike.openSession();
      await spike.prompt(readPrompt(options));
      if (options.expectIncludes && !spike.assistantText.includes(options.expectIncludes)) {
        log(`EXPECT_MISSING ${options.expectIncludes}`);
        exitCode = 1;
      }
      if (spike.state === "error") exitCode = 1;
      if (options.cancelAfterUpdates > 0 && spike.state !== "cancelled") exitCode = 1;
    }
  } catch (error) {
    exitCode = /Timeout waiting/.test(error.message) ? 2 : 1;
    spike.setState("error", error.message);
    log(`FATAL ${error.message}`);
  } finally {
    await spike.dispose();
    log(`CLIENT_EXIT ${exitCode}`);
  }
  process.exitCode = exitCode;
}

const entryPath = process.argv[1] ? resolve(process.argv[1]) : "";
const selfPath = resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
if (entryPath === selfPath) {
  main().catch((error) => {
    log(`FATAL ${error.message}`);
    process.exitCode = 1;
  });
}
