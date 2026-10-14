import { createInterface } from "node:readline";
import { spawnCursorAgent } from "./launch.mjs";

const SECRET_PATTERNS = [
  [/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]"],
  [/(api[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|secret|password|authorization)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1$2[REDACTED]"],
];

export function redact(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return SECRET_PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}

export class AcpConnection {
  constructor({ cwd, spawnImpl = spawnCursorAgent, timeoutMs = 180_000 } = {}) {
    this.cwd = cwd;
    this.spawnImpl = spawnImpl;
    this.timeoutMs = timeoutMs;
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Set();
    this.exitPromise = null;
    this.closed = false;
  }

  start() {
    if (this.child) return;
    this.child = this.spawnImpl(this.cwd);
    this.child.on("error", (error) => this.failPending(error));
    this.exitPromise = new Promise((resolveExit) => {
      this.child.once("exit", (code, signal) => {
        this.failPending(new Error(`agent acp exited code=${code ?? ""} signal=${signal ?? ""}`));
        resolveExit({ code, signal });
      });
    });
    const lines = createInterface({ input: this.child.stdout });
    lines.on("line", (line) => this.onLine(line));
  }

  on(handler) {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  onLine(line) {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }

    if (message.method) {
      for (const handler of this.handlers) handler(message);
      return;
    }

    if (message.id != null && ("result" in message || "error" in message)) {
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(message.error);
      else waiter.resolve(message.result);
    }
  }

  request(method, params, timeoutMs = this.timeoutMs) {
    this.start();
    const id = this.nextId++;
    const message = { jsonrpc: "2.0", id, method, params };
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
          const messageText = error?.message || JSON.stringify(error);
          rejectResult(new Error(redact(messageText)));
        },
      });
      this.child.stdin.write(`${JSON.stringify(message)}\n`);
    });
  }

  notify(method, params) {
    this.start();
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  respond(id, result) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
  }

  respondError(id, code, message) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);
  }

  failPending(error) {
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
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
    const exited = await Promise.race([
      this.exitPromise,
      new Promise((resolveExit) => {
        setTimeout(() => {
          this.child.kill();
          resolveExit("killed");
        }, 5_000);
      }),
    ]);
    if (exited === "killed") {
      await Promise.race([
        this.exitPromise,
        new Promise((resolveExit) => setTimeout(resolveExit, 3_000)),
      ]);
    }
  }
}
