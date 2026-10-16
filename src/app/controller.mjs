import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { CursorAdapter } from "../providers/cursor/adapter.mjs";
import { resolveAgentLaunch } from "../providers/cursor/launch.mjs";
import { TurnQueue } from "../session/turn-queue.mjs";
import { activityLabel, speechPreviewText } from "./messages.mjs";
import { panelPhaseForEvent, petAnimationForEvent } from "./pet-state.mjs";
import { redactTranscript, sanitizeUserText, streamingAssistantText, userInstructionText } from "./text.mjs";
import { validateDirectory, validateMove } from "./validate.mjs";

const MAX_MESSAGE = 100_000;
const MAX_MESSAGES = 80;
const MAX_TOOLS = 40;
const MAX_PERMISSIONS = 8;

export const PERMISSION_REJECTION_EXPLANATION =
  "DeskPet rejected this permission. Shell commands, writes, and other tool requests are not approved automatically, and allow-always is never selected. Interactive approval is not in this version. Some agent reads and searches still run without asking, so the selected folder is not a confinement boundary.";

export function permissionExplanation(decision) {
  if (decision === "reject") return PERMISSION_REJECTION_EXPLANATION;
  if (decision === "cancelled" || decision === "cancelled-no-reject-option") {
    return "DeskPet cancelled this permission request instead of approving it. Interactive approval is not available. Some agent reads and searches can still run without asking, so the selected folder is not a confinement boundary.";
  }
  return "DeskPet did not grant this permission. Interactive approval is not available, and the selected folder is not a confinement boundary.";
}

function mapAuth(auth) {
  const method = auth?.method === "cursor_login" ? "cursor_login" : null;
  if (auth?.authenticated === true) {
    return { checked: true, authenticated: true, method, reasonCode: null, reason: null };
  }
  const reasonCode = auth?.reason === "terminal-login-required" ? "terminal-login-required" : "not-authenticated";
  const reason = reasonCode === "terminal-login-required"
    ? "Cursor needs you to run agent login in a terminal."
    : sanitizeUserText(auth?.reason) || "Cursor CLI is not logged in. Run agent login, then check again.";
  return { checked: true, authenticated: false, method, reasonCode, reason };
}

/**
 * One write-capable Cursor session for the desktop app.
 * `sessions` stays a list so a later milestone can switch sessions.
 * This milestone never opens a second concurrent session.
 * The adapter runs in the trusted main process. Closing the panel does not dispose it.
 */
export class DeskPetController {
  constructor(options = {}) {
    this.resolveLaunch = options.resolveLaunch ?? resolveAgentLaunch;
    this.spawnImpl = options.spawnImpl;
    this.timeoutMs = options.timeoutMs;
    this.adapter = null;
    this.queue = null;
    this.unsubscribeAdapter = null;
    this.adapterLock = Promise.resolve();
    this.ignoreDisconnect = false;
    this.closed = false;
    this.listeners = new Set();
    this.projectDirectory = null;
    this.sessions = [];
    this.phase = "idle";
    this.pet = "idle";
    this.messages = [];
    this.assistantRaw = "";
    this.activity = null;
    this.speechPreview = null;
    this.desktopPreviews = options.desktopPreviews !== false;
    this.previewMs = options.previewMs ?? 8_000;
    this.previewTimer = null;
    this.tools = [];
    this.permissions = [];
    this.pendingPermission = null;
    this.queued = 0;
    this.queueNote = null;
    this.error = null;
    this.statusError = false;
    this.panelOpen = false;
    this.petHidden = false;
    this.petPosition = null;
    this.auth = { checked: false, authenticated: false, method: null, reasonCode: null, reason: null };
    this.cli = this.readCli();
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot() {
    const active = this.sessions.find((session) => session.active) ?? null;
    return {
      cli: { ...this.cli },
      auth: { ...this.auth },
      projectDirectory: this.projectDirectory,
      sessions: this.sessions.map((session) => ({ ...session })),
      activeSessionId: active?.deskpetSessionId ?? null,
      phase: this.phase,
      pet: this.pet,
      messages: this.messages.map((message) => ({ ...message })),
      activity: this.activity,
      speechPreview: this.speechPreview ? { ...this.speechPreview } : null,
      desktopPreviews: this.desktopPreviews === true,
      tools: this.tools.map((tool) => ({ ...tool })),
      permissions: this.permissions.map((item) => ({ ...item })),
      queued: this.queued,
      queueNote: this.queueNote,
      error: this.error,
      panelOpen: this.panelOpen,
      petPosition: this.petPosition ? { ...this.petPosition } : null,
    };
  }

  readCli() {
    try {
      const launch = this.resolveLaunch();
      const note = typeof launch?.note === "string" ? launch.note : "";
      const version = /windows-wrapper-resolution:([0-9][^\s]*)/.exec(note);
      return {
        available: true,
        detail: version ? `Cursor CLI is available (${version[1]}).` : "Cursor CLI is available.",
      };
    } catch (error) {
      const message = String(error?.message ?? "");
      const detail = /not found on PATH/i.test(message)
        ? "Cursor CLI (agent) was not found on PATH."
        : sanitizeUserText(message) || "Cursor CLI could not be launched.";
      return { available: false, detail };
    }
  }

  publish() {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // A disconnected renderer must not tear down the Cursor session.
      }
    }
  }

  setPanelOpen(open) {
    this.panelOpen = open === true;
    if (this.panelOpen) this.clearSpeechPreview();
    this.publish();
    return this.snapshot();
  }

  setDesktopPreviews(enabled) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    this.desktopPreviews = enabled === true;
    if (!this.desktopPreviews) this.clearSpeechPreview();
    this.publish();
    return this.snapshot();
  }

  /**
   * The user put Dinosaurio away. Only desktop previews change: a reply that
   * finishes while he is hidden is not previewed later. The session, any
   * running turn, and the conversation are untouched.
   */
  setPetHidden(hidden) {
    const next = hidden === true;
    if (next === this.petHidden) return this.snapshot();
    this.petHidden = next;
    if (next) this.clearSpeechPreview();
    this.publish();
    return this.snapshot();
  }

  movePet(position) {
    this.notePetOrigin(position);
    this.publish();
    return this.snapshot();
  }

  notePetOrigin(position) {
    const next = validateMove(position);
    const same = this.petPosition?.x === next.x && this.petPosition?.y === next.y;
    this.petPosition = next;
    return !same;
  }

  async setProjectDirectory(directory) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    const next = validateDirectory(directory);
    if (this.sessions.some((session) => session.active) || this.adapter?.sessionId) {
      throw new Error("One Cursor session is already open. Quit DeskPet before choosing another folder.");
    }
    this.projectDirectory = next;
    if (this.adapter && !this.adapter.disposed && resolve(this.adapter.cwd) !== next) {
      await this.withAdapterLock(() => this.replaceAdapter());
    }
    this.publish();
    return this.snapshot();
  }

  async refreshStatus() {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    this.cli = this.readCli();
    if (!this.cli.available) {
      this.auth = {
        checked: true,
        authenticated: false,
        method: null,
        reasonCode: "cli-missing",
        reason: this.cli.detail,
      };
      this.noteStatusError(this.cli.detail);
      this.publish();
      return this.snapshot();
    }
    try {
      this.auth = await this.withAdapterLock(async () => {
        if (this.adapter?.sessionId || this.adapter?.busy || this.adapter?.sessionReservation) {
          return mapAuth(this.adapter.auth);
        }
        const adapter = await this.openAdapter(this.projectDirectory ?? tmpdir());
        return mapAuth(await adapter.recheckAuth());
      });
      this.clearStatusError();
    } catch (error) {
      this.auth = {
        checked: true,
        authenticated: false,
        method: null,
        reasonCode: "not-authenticated",
        reason: sanitizeUserText(error.message) || "Cursor CLI could not be checked.",
      };
      this.noteStatusError(this.auth.reason);
    }
    this.publish();
    return this.snapshot();
  }

  async createSession() {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    if (!this.projectDirectory) throw new Error("Choose a project folder first.");
    if (this.sessions.some((session) => session.active) || this.adapter?.sessionId) {
      throw new Error("One Cursor session is already open.");
    }
    this.cli = this.readCli();
    if (!this.cli.available) {
      this.auth = {
        checked: true,
        authenticated: false,
        method: null,
        reasonCode: "cli-missing",
        reason: this.cli.detail,
      };
      this.noteStatusError(this.cli.detail);
      this.publish();
      throw new Error(this.cli.detail);
    }
    try {
      const adapter = await this.ensureAdapter(this.projectDirectory);
      this.auth = mapAuth(await adapter.getAuthStatus());
      if (!this.auth.authenticated) {
        const failure = new Error(this.auth.reason || "Cursor CLI is not logged in. Run agent login, then check again.");
        failure.statusError = true;
        throw failure;
      }
      const created = await adapter.createSession({ cwd: this.projectDirectory });
      this.sessions = [{
        deskpetSessionId: randomUUID(),
        providerSessionId: created.sessionId,
        cwd: this.projectDirectory,
        active: true,
      }];
      this.messages = [];
      this.assistantRaw = "";
      this.activity = null;
      this.clearSpeechPreview();
      this.tools = [];
      this.permissions = [];
      this.pendingPermission = null;
      this.queued = 0;
      this.queueNote = null;
      this.error = null;
      this.statusError = false;
      this.phase = "idle";
      this.pet = "idle";
      this.publish();
      return this.snapshot();
    } catch (error) {
      const message = sanitizeUserText(error.message) || "Could not create a Cursor session.";
      if (error?.statusError === true) this.noteStatusError(message);
      else this.noteRunError(message);
      this.publish();
      throw new Error(this.error);
    }
  }

  async sendPrompt(text) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    const session = this.sessions.find((item) => item.active);
    if (!session || !this.adapter?.sessionId) throw new Error("Create a Cursor session first.");
    if (this.adapter.disconnected || this.adapter.connection.dead) throw new Error("Cursor is disconnected.");
    this.pushUserMessage(text);
    this.clearSpeechPreview();
    this.publish();
    try {
      const result = await this.queue.submit(session.providerSessionId, text);
      if (result?.queued) this.queued = result.position;
      this.publish();
      return this.snapshot();
    } catch (error) {
      if (error?.reported !== true) this.noteRunError(sanitizeUserText(error.message));
      this.publish();
      throw new Error(sanitizeUserText(error.message));
    }
  }

  cancel() {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    const session = this.sessions.find((item) => item.active);
    if (!session || !this.adapter?.sessionId) throw new Error("No running Cursor session to cancel.");
    this.adapter.cancel(session.providerSessionId);
    this.publish();
    return this.snapshot();
  }

  async shutdown() {
    if (this.closed) return this.snapshot();
    this.closed = true;
    this.clearSpeechPreview();
    const adapter = this.adapter;
    if (adapter && !adapter.disposed) await adapter.dispose();
    for (const session of this.sessions) session.active = false;
    this.publish();
    return this.snapshot();
  }

  async withAdapterLock(fn) {
    const previous = this.adapterLock;
    let release = () => {};
    const gate = new Promise((resolveGate) => {
      release = resolveGate;
    });
    this.adapterLock = gate;
    try {
      await previous;
      return await fn();
    } finally {
      release();
    }
  }

  async ensureAdapter(cwd) {
    return this.withAdapterLock(() => this.openAdapter(cwd));
  }

  async openAdapter(cwd) {
    const next = resolve(cwd);
    if (this.adapter && !this.adapter.disposed) {
      if (resolve(this.adapter.cwd) === next) return this.adapter;
      if (this.adapter.sessionId || this.adapter.sessionReservation) {
        throw new Error("The open Cursor session is bound to a different folder.");
      }
      await this.replaceAdapter();
    }
    const adapter = new CursorAdapter({
      cwd: next,
      spawnImpl: this.spawnImpl,
      timeoutMs: this.timeoutMs,
    });
    this.adapter = adapter;
    this.queue = new TurnQueue(adapter);
    this.unsubscribeAdapter = adapter.subscribe((event) => this.onEvent(event));
    return adapter;
  }

  async replaceAdapter() {
    const previous = this.adapter;
    const unsubscribe = this.unsubscribeAdapter;
    this.adapter = null;
    this.queue = null;
    this.unsubscribeAdapter = null;
    this.ignoreDisconnect = true;
    try {
      unsubscribe?.();
      if (previous && !previous.disposed) await previous.dispose();
    } finally {
      this.ignoreDisconnect = false;
    }
  }

  onEvent(event) {
    if (this.ignoreDisconnect && event?.type === "provider_disconnected") return;
    this.pet = petAnimationForEvent(this.pet, event);
    this.phase = panelPhaseForEvent(this.phase, event);
    switch (event?.type) {
      case "assistant_delta":
        if (typeof event.text === "string" && event.text) this.appendAssistantDelta(event.text);
        break;
      case "tool_started":
      case "tool_updated":
        this.upsertTool(event);
        this.activity = activityLabel(event);
        break;
      case "permission_requested":
        this.activity = activityLabel(event);
        this.pendingPermission = {
          title: sanitizeUserText(event.title || "Tool"),
          kind: sanitizeUserText(event.kind || ""),
          decision: String(event.decision || ""),
        };
        break;
      case "permission_decided": {
        const pending = this.pendingPermission;
        this.pendingPermission = null;
        this.permissions.push({
          title: pending?.title || "Tool",
          kind: pending?.kind || "",
          decision: String(event.decision || pending?.decision || ""),
          explanation: permissionExplanation(event.decision || pending?.decision),
        });
        if (this.permissions.length > MAX_PERMISSIONS) this.permissions.shift();
        this.activity = this.activityFromTools();
        break;
      }
      case "run_started":
        this.tools = [];
        this.activity = null;
        this.beginAssistant();
        this.queued = this.queue?.pending.length ?? 0;
        if (this.queued === 0) this.queueNote = null;
        this.error = null;
        this.statusError = false;
        break;
      case "instruction_queued":
        this.queued = Number(event.position) || this.queued;
        this.queueNote = "Waiting to send. Mid-turn steering is not available.";
        break;
      case "instruction_discarded":
        this.queued = 0;
        this.queueNote = event.reason === "cancelled"
          ? "The queued prompt was discarded because the turn was cancelled."
          : "The queued prompt was discarded because the turn did not finish normally.";
        break;
      case "run_stalled":
        this.activity = null;
        this.noteRunError(sanitizeUserText(event.message || "The Cursor turn stalled. The session is still open. Cancel to stop the turn."));
        break;
      case "run_resumed":
        this.error = null;
        this.statusError = false;
        break;
      case "run_completed": {
        const finished = this.finishAssistant("complete");
        this.activity = null;
        this.error = null;
        this.statusError = false;
        if (finished) this.armSpeechPreview(finished);
        break;
      }
      case "run_cancelled":
        this.finishAssistant("cancelled");
        this.activity = null;
        this.error = null;
        this.statusError = false;
        break;
      case "run_failed":
        this.finishAssistant("error");
        this.activity = null;
        this.noteRunError(sanitizeUserText(event.message || "The Cursor turn failed."));
        break;
      case "provider_disconnected":
        this.finishAssistant("error");
        this.activity = null;
        for (const session of this.sessions) session.active = false;
        this.noteRunError(sanitizeUserText(event.message || "Cursor disconnected."));
        this.queued = 0;
        break;
      default:
        break;
    }
    this.publish();
  }

  pushUserMessage(text) {
    const message = {
      id: randomUUID(),
      role: "user",
      createdAt: Date.now(),
      content: userInstructionText(text),
      status: "complete",
    };
    this.messages.push(message);
    this.trimMessages();
    return message;
  }

  streamingAssistant() {
    for (let index = this.messages.length - 1; index >= 0; index -= 1) {
      const message = this.messages[index];
      if (message.role === "assistant" && message.status === "streaming") return message;
    }
    return null;
  }

  beginAssistant() {
    const existing = this.streamingAssistant();
    if (existing) return existing;
    this.assistantRaw = "";
    const message = {
      id: randomUUID(),
      role: "assistant",
      createdAt: Date.now(),
      content: "",
      status: "streaming",
    };
    this.messages.push(message);
    this.trimMessages();
    return message;
  }

  appendAssistantDelta(text) {
    const piece = String(text ?? "").replaceAll("\u0000", "");
    if (!piece) return;
    const message = this.streamingAssistant() ?? this.beginAssistant();
    this.assistantRaw = `${this.assistantRaw}${piece}`;
    if (this.assistantRaw.length > MAX_MESSAGE) {
      this.assistantRaw = this.assistantRaw.slice(this.assistantRaw.length - MAX_MESSAGE);
    }
    message.content = streamingAssistantText(this.assistantRaw);
  }

  finishAssistant(status) {
    const message = this.streamingAssistant();
    if (!message) {
      this.assistantRaw = "";
      return null;
    }
    message.content = redactTranscript(this.assistantRaw);
    if (message.content.length > MAX_MESSAGE) {
      message.content = message.content.slice(message.content.length - MAX_MESSAGE);
    }
    this.assistantRaw = "";
    message.status = status;
    return message;
  }

  trimMessages() {
    if (this.messages.length > MAX_MESSAGES) {
      this.messages.splice(0, this.messages.length - MAX_MESSAGES);
    }
  }

  activityFromTools() {
    const tool = this.tools.at(-1);
    if (!tool) return null;
    return activityLabel({ type: "tool_started", kind: tool.kind, title: tool.title });
  }

  clearSpeechPreview() {
    if (this.previewTimer) {
      clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    this.speechPreview = null;
  }

  armSpeechPreview(message) {
    this.clearSpeechPreview();
    if (this.panelOpen || this.petHidden || this.desktopPreviews !== true) return;
    const text = speechPreviewText(message?.content);
    if (!text) return;
    this.speechPreview = { messageId: message.id, text };
    if (!(this.previewMs > 0)) return;
    this.previewTimer = setTimeout(() => {
      this.previewTimer = null;
      this.speechPreview = null;
      if (!this.closed) this.publish();
    }, this.previewMs);
    this.previewTimer.unref?.();
  }

  sessionBusy() {
    return Boolean(this.adapter?.sessionId || this.adapter?.busy || this.adapter?.sessionReservation || this.phase === "working");
  }

  noteStatusError(reason) {
    if (this.sessionBusy()) return;
    this.error = reason;
    this.statusError = true;
  }

  noteRunError(reason) {
    this.error = reason;
    this.statusError = false;
  }

  clearStatusError() {
    if (!this.statusError || this.sessionBusy()) return;
    this.error = null;
    this.statusError = false;
  }

  upsertTool(event) {
    const id = sanitizeUserText(event.toolCallId || "") || `tool-${this.tools.length + 1}`;
    const next = {
      id,
      title: sanitizeUserText(event.title || event.kind || "Tool") || "Tool",
      kind: sanitizeUserText(event.kind || ""),
      status: sanitizeUserText(event.status || ""),
    };
    const index = this.tools.findIndex((tool) => tool.id === id);
    if (index === -1) this.tools.push(next);
    else this.tools[index] = { ...this.tools[index], ...next };
    if (this.tools.length > MAX_TOOLS) this.tools.splice(0, this.tools.length - MAX_TOOLS);
  }
}
