// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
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

/**
 * Mark an error as the process or pipe failing (exit, spawn failure, timeout),
 * as opposed to the agent answering a request with a JSON-RPC error.
 */
function transportFailure(error) {
  if (error && typeof error === "object") error.transportError = true;
  return error;
}

/**
 * Bounded stop sequence: wait `graceMs` after stdin EOF, then kill and wait `killMs`, then force
 * and wait `forceMs`. Tests shorten these; DeskPet uses the defaults.
 */
export const STOP_TIMINGS = Object.freeze({ graceMs: 5_000, killMs: 3_000, forceMs: 3_000 });

export class AcpConnection {
  constructor({ cwd, spawnImpl = spawnCursorAgent, timeoutMs = 180_000, onUnexpectedExit = null, stopTimings = {} } = {}) {
    this.cwd = cwd;
    this.spawnImpl = spawnImpl;
    this.timeoutMs = timeoutMs;
    this.onUnexpectedExit = onUnexpectedExit;
    this.stopTimings = { ...STOP_TIMINGS, ...stopTimings };
    this.child = null;
    this.lines = null;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Set();
    this.exitPromise = null;
    this.closed = false;
    this.dead = false;
    this.expectingExit = false;
    this.lossNotified = false;
    this.exitSettled = false;
    this.killTimer = null;
    /**
     * Children dropped by `reset()` before their exit was seen (Issue #52). A guarded child only
     * reports "exit" once its agent is confirmed gone, so "killed" is not "gone": they stay here
     * until their exit arrives, and `dispose()` stops them too.
     */
    this.abandoned = new Set();
  }

  /** Whether every process this connection started has a confirmed exit. */
  get allExited() {
    if (this.abandoned.size > 0) return false;
    const child = this.child;
    if (!child || child.pid == null) return true;
    return this.exitSettled === true || typeof child.exitCode === "number" || typeof child.signalCode === "string";
  }

  /** Resolves once the current child and every abandoned one have exited. */
  whenAllExited() {
    const exits = [...this.abandoned].map((child) => new Promise((resolveExit) => child.once("exit", resolveExit)));
    if (this.child && this.exitPromise && !this.exitSettled) exits.push(this.exitPromise);
    return Promise.all(exits).then(() => undefined);
  }

  get running() {
    return Boolean(this.child) && !this.dead && !this.closed && !this.exitSettled;
  }

  start() {
    if (this.closed) throw new Error("Cursor ACP connection is closed");
    if (this.dead) throw new Error("Cursor ACP process is not running");
    if (this.child) return;
    this.child = this.spawnImpl(this.cwd);
    this.exitSettled = false;
    this.lossNotified = false;
    this.wireChild(this.child);
  }

  /**
   * Stop an idle child so the caller can handshake again.
   * This is an expected exit: it does not notify onUnexpectedExit.
   * reset() still refuses to drop a process that is running.
   */
  async releaseIdleProcess() {
    if (this.closed) throw new Error("Cursor ACP connection is closed");
    if (!this.child || this.dead || this.exitSettled) {
      this.reset();
      return;
    }
    this.expectingExit = true;
    this.failPending(new Error("Cursor ACP process stopped to recheck authentication"));
    const child = this.child;
    try {
      child.stdin?.end();
    } catch {
      // The pipe may already be closed.
    }
    if (!this.exitSettled) {
      const finished = this.exitPromise ?? Promise.resolve();
      const outcome = await new Promise((resolveExit) => {
        const timer = setTimeout(() => {
          this.killTimer = null;
          try {
            child.kill();
          } catch {
            // The process may already have exited.
          }
          resolveExit("killed");
        }, this.stopTimings.graceMs);
        this.killTimer = timer;
        finished.then(() => {
          this.clearKillTimer();
          resolveExit("exited");
        });
      });
      if (outcome === "killed") {
        // A kill is a request; only an observed exit is a result (a guarded child confirms its
        // agent's exit asynchronously). Bounded, like every other wait here.
        let timer = null;
        await Promise.race([finished, new Promise((resolveWait) => {
          timer = setTimeout(resolveWait, this.stopTimings.killMs);
        })]);
        clearTimeout(timer);
      }
    }
    if (this.child && !this.dead && !this.exitSettled) {
      throw new Error("Cursor ACP process is still running");
    }
    this.reset();
  }

  /**
   * Drop a dead child so the next request can start a new process.
   * Never called from the exit path; the caller decides when to recover.
   */
  reset() {
    if (this.closed) throw new Error("Cursor ACP connection is closed");
    if (this.child && !this.dead && !this.exitSettled) {
      throw new Error("Cursor ACP process is still running");
    }
    this.clearKillTimer();
    this.detachIo();
    if (this.child && !this.exitSettled) {
      const dropped = this.child;
      let exitedNow = false;
      const onExit = () => {
        exitedNow = true;
        this.abandoned.delete(dropped);
      };
      dropped.once("exit", onExit);
      try {
        dropped.kill("SIGKILL");
      } catch {
        // The process is already gone.
      }
      if (!exitedNow && dropped.pid != null && dropped.exitCode == null && dropped.signalCode == null) this.abandoned.add(dropped);
      else dropped.removeListener("exit", onExit);
    }
    this.child = null;
    this.dead = false;
    this.lossNotified = false;
    this.exitSettled = false;
    this.expectingExit = false;
    this.exitPromise = null;
    this.nextId = 1;
    this.pending.clear();
  }

  wireChild(child) {
    child.on("error", (error) => {
      this.notifyLoss(error);
      if (!this.exitSettled) {
        try {
          child.kill();
        } catch {
          // Spawn failures may not have a live process.
        }
      }
    });

    child.stdin?.on("error", () => {
      // EPIPE after exit must not crash the host.
    });
    child.stderr?.on("error", () => {});
    child.stderr?.on("data", () => {
      // Drain stderr so a chatty agent cannot fill the pipe and stall.
    });
    child.stdout?.on("error", (error) => this.notifyLoss(error));

    this.exitPromise = new Promise((resolveExit) => {
      child.once("exit", (code, signal) => {
        this.exitSettled = true;
        this.detachIo();
        resolveExit({ code, signal });
        this.notifyLoss(new Error(`agent acp exited code=${code ?? ""} signal=${signal ?? ""}`));
      });
    });

    if (child.stdout) {
      this.lines = createInterface({ input: child.stdout });
      this.lines.on("line", (line) => this.onLine(line));
      // readline re-emits stdout errors on the interface; the stdout listener above already
      // reports the loss, and an unheard "error" here would crash DeskPet's main process.
      this.lines.on("error", () => {});
    }
  }

  notifyLoss(error) {
    transportFailure(error);
    this.dead = true;
    this.failPending(error);
    if (this.expectingExit || this.lossNotified) return;
    this.lossNotified = true;
    this.onUnexpectedExit?.(error);
  }

  detachIo() {
    if (!this.lines) return;
    this.lines.removeAllListeners();
    try {
      this.lines.close();
    } catch {
      // The reader may already be closed.
    }
    this.lines = null;
  }

  clearKillTimer() {
    if (!this.killTimer) return;
    clearTimeout(this.killTimer);
    this.killTimer = null;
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
      for (const handler of this.handlers) {
        try {
          handler(message);
        } catch {
          if (message.id == null) continue;
          try {
            this.respondError(message.id, -32603, "Cursor adapter failed to handle the request");
          } catch {
            // The process is already gone, so the request cannot be answered.
          }
        }
      }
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

  /**
   * Real agent messages reset an idle session/prompt timer.
   * Returns true when that timer had already reported a stall.
   */
  noteActivity() {
    let resumed = false;
    for (const waiter of this.pending.values()) {
      if (waiter.noteActivity?.()) resumed = true;
    }
    return resumed;
  }

  request(method, params, timeoutMs = this.timeoutMs, options = {}) {
    if (this.closed || this.dead) {
      return Promise.reject(transportFailure(new Error("Cursor ACP process is not running")));
    }
    let child;
    try {
      this.start();
      child = this.child;
    } catch (error) {
      return Promise.reject(transportFailure(error));
    }

    const id = this.nextId++;
    const message = { jsonrpc: "2.0", id, method, params };
    const idle = options.idle === true;
    // Read-only discovery (session/list) must reject on stall without killing the shared child —
    // a later send/resume may already be using that process (Issue #7).
    const terminateOnTimeout = options.terminateOnTimeout !== false;
    return new Promise((resolveResult, rejectResult) => {
      let settled = false;
      let timer = null;
      let idleNotified = false;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        callback(value);
      };
      const arm = () => {
        if (timer) clearTimeout(timer);
        if (!(timeoutMs > 0)) return;
        timer = setTimeout(() => {
          timer = null;
          if (settled || !this.pending.has(id)) return;
          if (idle) {
            if (idleNotified) return;
            let reported = true;
            try {
              // `false` means the silence is expected (the agent waits on a person), so keep
              // watching instead of reporting a stall.
              reported = options.onIdle?.() !== false;
            } catch {
              // A stall notice must not reject the turn or kill the agent.
            }
            if (reported) idleNotified = true;
            else arm();
            return;
          }
          this.pending.delete(id);
          finish(rejectResult, transportFailure(new Error(`Timeout waiting for ${method} after ${timeoutMs}ms`)));
          if (terminateOnTimeout && !this.dead && !this.closed) {
            try {
              child.kill();
            } catch {
              // The process may already have exited.
            }
          }
        }, timeoutMs);
      };
      const noteActivity = () => {
        if (settled || !idle) return false;
        const resumed = idleNotified;
        idleNotified = false;
        arm();
        return resumed;
      };
      arm();
      this.pending.set(id, {
        noteActivity,
        resolve: (result) => finish(resolveResult, result),
        reject: (error) => {
          const messageText = error?.message || JSON.stringify(error);
          const failure = new Error(redact(messageText));
          // A JSON-RPC error object is the agent answering "no". An Error is the
          // process or the pipe failing, which says nothing about the request.
          if (!(error instanceof Error)) failure.rpcError = true;
          else if (error.transportError === true) failure.transportError = true;
          finish(rejectResult, failure);
        },
      });
      try {
        this.writeLine(child, message);
      } catch (error) {
        this.pending.delete(id);
        finish(rejectResult, error);
      }
    });
  }

  notify(method, params) {
    this.writeLine(this.requireChild(), { jsonrpc: "2.0", method, params });
  }

  respond(id, result) {
    this.writeLine(this.requireChild(), { jsonrpc: "2.0", id, result });
  }

  respondError(id, code, message) {
    this.writeLine(this.requireChild(), { jsonrpc: "2.0", id, error: { code, message } });
  }

  requireChild() {
    if (!this.child || this.dead || this.closed || this.exitSettled || !this.child.stdin?.writable) {
      throw new Error("Cursor ACP process is not running");
    }
    return this.child;
  }

  writeLine(child, message) {
    const stdin = child?.stdin;
    if (!stdin || stdin.destroyed || stdin.writable === false) {
      throw transportFailure(new Error("Cursor ACP process is not running"));
    }
    stdin.write(`${JSON.stringify(message)}\n`);
  }

  failPending(error) {
    const waiters = [...this.pending.values()];
    this.pending.clear();
    for (const waiter of waiters) waiter.reject(error);
  }

  async dispose() {
    if (this.closed && !this.child) {
      await this.stopAbandoned();
      return;
    }
    this.expectingExit = true;
    this.closed = true;
    this.failPending(new Error("Cursor ACP connection disposed"));
    const child = this.child;
    if (!child) {
      await this.stopAbandoned();
      return;
    }
    try {
      child.stdin?.end();
    } catch {
      // The pipe may already be closed.
    }
    const exited = await new Promise((resolveExit) => {
      const timer = setTimeout(() => {
        this.killTimer = null;
        try {
          child.kill();
        } catch {
          // The process may already have exited.
        }
        resolveExit("killed");
      }, this.stopTimings.graceMs);
      this.killTimer = timer;
      const finished = this.exitPromise ?? Promise.resolve({ code: null, signal: null });
      finished.then(() => {
        this.clearKillTimer();
        resolveExit("exited");
      });
    });
    if (exited === "killed") {
      let forceTimer = null;
      const killer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // The process may already have exited.
        }
      }, this.stopTimings.killMs);
      try {
        await Promise.race([
          this.exitPromise ?? Promise.resolve(),
          new Promise((resolveExit) => {
            forceTimer = setTimeout(resolveExit, this.stopTimings.killMs + this.stopTimings.forceMs);
          }),
        ]);
      } finally {
        clearTimeout(killer);
        if (forceTimer) clearTimeout(forceTimer);
      }
    }
    this.detachIo();
    this.dead = true;
    await this.stopAbandoned();
  }

  /** Ask every abandoned child to stop again and wait (bounded) for the confirmed exits. */
  async stopAbandoned() {
    if (this.abandoned.size === 0) return;
    const exits = [...this.abandoned].map((dropped) => {
      const exited = new Promise((resolveExit) => dropped.once("exit", resolveExit));
      try {
        dropped.kill("SIGKILL");
      } catch {
        // Already gone.
      }
      return exited;
    });
    let timer = null;
    await Promise.race([Promise.all(exits), new Promise((resolveWait) => {
      timer = setTimeout(resolveWait, this.stopTimings.forceMs);
    })]);
    clearTimeout(timer);
  }
}
