// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { CursorAdapter } from "../providers/cursor/adapter.mjs";
import { resolveAgentLaunch } from "../providers/cursor/launch.mjs";
import { DEFAULT_TITLE } from "./conversation-record.mjs";
import {
  ConversationRuntime,
  DIAGNOSTIC,
  draftConversation,
  fromProvider,
  unsentError,
} from "./conversation-runtime.mjs";
import { mapAuth } from "./auth-status.mjs";
import { FailedStarts } from "./failed-starts.mjs";
import { contextLabel, ensureGeneralChatDirectory, startContext } from "./general-chat.mjs";
import { liveRows as projectLiveRows } from "./live-rows.mjs";
import { speechPreviewText } from "./messages.mjs";
import { dominantPet } from "./pet-state.mjs";
import { RECOVERY_PENDING, RECOVERY_UNCONFIRMED } from "./process-ownership.mjs";
import { CAPACITY_REACHED, SessionManager } from "./session-manager.mjs";
import { sanitizeUserText } from "./text.mjs";
import { validateDirectory, validateMove } from "./validate.mjs";

export { DIAGNOSTIC, PERMISSION_REJECTION_EXPLANATION, permissionExplanation } from "./conversation-runtime.mjs";
import { allowsSeveral } from "./session-limits.mjs";

/**
 * Allow once counts only after the card has existed, and the panel has been focused, this long
 * (Issue #19), so a click or key meant for something else cannot approve a card that just
 * appeared or a panel that was just brought forward. Deny is never delayed.
 */
export const APPROVAL_ARM_MS = 1_000;

export const CONVERSATION_ENDED =
  "This conversation's Cursor session has ended. Start a new conversation to keep talking.";

/** Local History is shown; Continue in Cursor may restore the provider session (Issue #7 phase 3). */
export const SAVED_READ_ONLY =
  "Saved on this computer. Continue in Cursor reconnects the same Cursor session.";

export const RESUME_WAITING =
  "Restoring the original Cursor session. Your messages stay as they are.";

export const SAVED_NO_SESSION =
  "This conversation is saved locally. DeskPet has no Cursor session id for it, so Continue in Cursor is unavailable.";

export const RESUME_UNSUPPORTED =
  "Cursor CLI on this machine does not advertise session restore (loadSession). Local history stays available; DeskPet did not start a different session.";

export const RESUME_MISSING_FOLDER =
  "The original project folder is missing or inaccessible. Local history is intact; Continue cannot restore that Cursor session.";

export const RESUME_FAILED =
  "Could not restore the original Cursor session. Local history is intact; DeskPet did not start a different session.";

export const RESUME_BUSY =
  "Wait for the current reply to finish, or cancel it, before continuing another conversation in Cursor.";

export const RESUME_IN_PROGRESS =
  "DeskPet is still restoring a Cursor session. Try again in a moment.";

export const SAVE_FAILED =
  "DeskPet couldn't save conversation history to disk. This conversation stays open here.";

/** One refusal for a session-targeted action that does not name the conversation on screen. */
export const NOT_ON_SCREEN = "That action does not apply to the conversation on screen.";

/** Whether a saved conversation can attempt a real `session/load` (not just show local bubbles). */
export function resumeAvailability(record) {
  if (!record || record.provider !== "cursor") {
    return { available: false, state: "unavailable", reason: SAVED_NO_SESSION };
  }
  if (typeof record.providerSessionId !== "string" || !record.providerSessionId.trim()) {
    return { available: false, state: "unavailable", reason: SAVED_NO_SESSION };
  }
  const cwd = typeof record.context?.cwd === "string" ? record.context.cwd.trim() : "";
  if (!cwd) {
    return { available: false, state: "unavailable", reason: SAVED_NO_SESSION };
  }
  if (record.context?.kind === "project" && !directoryUsable(cwd)) {
    return { available: false, state: "unavailable", reason: RESUME_MISSING_FOLDER };
  }
  return { available: true, state: "idle", reason: null };
}

function directoryUsable(directory) {
  try {
    const path = resolve(directory);
    if (!existsSync(path) || !statSync(path).isDirectory()) return false;
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

const HISTORY_SKIPPED = "Some saved conversations could not be read and were left out of History.";
const HISTORY_UNREADABLE = "DeskPet could not read its saved conversations.";
const STORE_CLOSE_MS = 3_000;

/**
 * Cursor sessions for the desktop app: up to `maxLiveSessions` live at once, one of them focused.
 *
 * The controller is the façade the IPC layer talks to. It owns presentation and orchestration:
 * CLI and login status, first-run help, the panel, the Quick Bubble and Dinosaurio, desktop
 * previews, History and the read-only `viewing` overlay, Continue in Cursor, and the snapshot.
 *
 * Conversation work belongs to `runtime`, the current conversation (a `ConversationRuntime`):
 * its messages, streaming reply, tools, approvals, queue, unread replies, run errors, and the
 * Cursor adapter it uses. Every adapter is created and disposed by `manager` (a
 * `SessionManager`), which also enforces the session capacity and serializes session start,
 * restore and ending. A "Check again" uses the manager's transient probe, never a runtime adapter.
 *
 * Three states stay separate: `runtime` is the focused conversation (the only one the panel can
 * act on), `viewing` is a saved conversation shown read-only, and the store holds the
 * persisted records. The session is created lazily by the first message of a conversation.
 */
export class DeskPetController {
  /** Starts that failed after focus moved on, kept reachable for a retry (`failed-starts.mjs`). */
  failedStarts = new FailedStarts();
  constructor(options = {}) {
    this.resolveLaunch = options.resolveLaunch ?? resolveAgentLaunch;
    this.spawnImpl = options.spawnImpl;
    this.timeoutMs = options.timeoutMs;
    /** Absolute path, or a function returning one, for conversations without a project. */
    this.generalChatDirectory = options.generalChatDirectory ?? null;
    this.setup = null;
    this.closed = false;
    this.listeners = new Set();
    /**
     * The draft's folder. `null` is General chat. A live conversation does not read or write this:
     * its folder is `conversation.context`, recorded when the session starts or is restored.
     * Only an explicit context switch, a pre-session pick, or New conversation (which adopts the
     * conversation that was on screen) changes it. Focusing another runtime does not.
     */
    this.projectDirectory = null;
    /** In-flight History writes (mark-read / rename) that Continue must wait on before promote. */
    this.historyWritePending = new Map();
    /** Wake callbacks for Continue waits that must unblock when `abandonResume` runs. */
    this.resumeWaiters = new Set();
    this.speechPreview = null;
    this.desktopPreviews = options.desktopPreviews !== false;
    /**
     * Optional first-run help. It stays hidden until a stored preference says it is
     * still wanted, so a missing store or a failed load never shows help by surprise.
     */
    this.firstRunStore = options.firstRunStore ?? null;
    /** The latest first-run write, so shutdown can wait for it. Never rejects. */
    this.firstRunWrite = Promise.resolve();
    this.shutdownWaitMs = Number.isFinite(options.shutdownWaitMs) ? options.shutdownWaitMs : STORE_CLOSE_MS;
    /** Main-process log for failure kinds and codes only; never message text. */
    this.log = typeof options.log === "function" ? options.log : () => {};
    this.helpDismissed = true;
    this.previewMs = options.previewMs ?? 8_000;
    this.previewTimer = null;
    this.now = typeof options.now === "function" ? options.now : Date.now;
    this.permissionTimeoutMs = options.permissionTimeoutMs;
    this.permissionTimers = options.permissionTimers ?? null;
    this.panelOpen = false;
    /** Quick Bubble visibility (Issue #17). UI state only: it never starts or stops Cursor. */
    this.quickBubbleOpen = false;
    this.petHidden = false;
    this.petPosition = null;
    this.auth = { checked: false, authenticated: false, method: null, reasonCode: null, reason: null };
    /**
     * Every handshake (status probe, session start, restore) takes the next `authSeq` when it
     * starts; its login result is applied only if it is newer than `authApplied`, so a slow
     * probe cannot overwrite what a newer handshake reported (architecture §6.3).
     */
    this.authSeq = 0;
    this.authApplied = 0;
    this.cli = this.readCli();
    this.viewing = null;
    this.viewToken = 0;
    /**
     * Allow-once arming (architecture §10.3). Every timestamp is this clock. `panelShownAt` is when
     * the panel began showing the current focused conversation. `presentedAt` is when main received
     * the panel's report that that specific card is on screen. The renderer never sends a time.
     */
    this.panelShownAt = null;
    this.presentedAt = new Map();
    /** Disconnected runtimes kept in `live[]` until the person opens them. They hold no slot. */
    this.disconnectedRuntimes = [];
    /** Coalesced publishes for background transcripts (at most one a second). */
    this.backgroundTimers = new Map();
    /**
     * Issue #7 phase 3: in-flight or failed Continue in Cursor for a saved conversation.
     * `token` invalidates abandoned resumes when History selection changes.
     */
    this.resume = null;
    this.resumeToken = 0;
    this.resumeInit = null;
    /** The runtime an unpromoted Continue is restoring into; never shown until promoted. */
    this.restoreRuntime = null;
    this.store = options.conversationStore ?? null;
    this.historyLoaded = !this.store;
    this.historyLoading = null;
    this.historyNotice = null;
    this.saveNotice = null;
    if (this.store) {
      this.store.onWriteError = () => this.noteSaveFailed();
      this.store.onWriteOk = () => this.noteSaveOk();
    }
    /**
     * Issue #52: records every Cursor process in a ledger, starts it through the lifetime guard,
     * and sweeps survivors of an earlier run before anything can spawn, check or restore.
     */
    this.processOwnership = options.processOwnership ?? null;
    // Default 1 (compatibility mode); the app passes SHIPPED_MAX_LIVE_SESSIONS. Never an env flag.
    const maxLiveSessions = options.maxLiveSessions ?? undefined;
    this.manager = new SessionManager({
      createAdapter: (cwd) => this.createAdapter(cwd),
      recovery: this.processOwnership,
      ...(maxLiveSessions == null ? {} : { maxLiveSessions }),
    });
    this.runtime = this.createRuntime();
    /** The empty conversation New conversation returns to. No process until its first message. */
    this.draft = this.runtime;
  }

  /** The focused runtime's in-flight setup, so existing single-session checks keep working. */
  get sessionInit() {
    return this.runtime?.sessionInit ?? null;
  }

  createAdapter(cwd) {
    const ownership = this.processOwnership;
    return new CursorAdapter({
      cwd,
      spawnImpl: this.spawnImpl ?? (ownership ? (directory) => ownership.spawn(directory) : undefined),
      timeoutMs: this.timeoutMs,
      // Issue #19: commands Cursor describes exactly wait for Allow once or Deny.
      interactivePermissions: true,
      ...(Number.isFinite(this.permissionTimeoutMs) ? { permissionTimeoutMs: this.permissionTimeoutMs } : {}),
      ...(this.permissionTimers ? { setTimer: this.permissionTimers.setTimer, clearTimer: this.permissionTimers.clearTimer } : {}),
    });
  }

  /** A new conversation runtime that reports to this controller only through its hooks. */
  createRuntime(conversation = null) {
    let runtime = null;
    runtime = new ConversationRuntime({
      store: this.store,
      now: this.now,
      conversation,
      hooks: {
        publish: (info) => this.onRuntimeChange(runtime, info),
        isClosed: () => this.closed,
        armPreview: (message) => this.armSpeechPreview(message, runtime),
        clearPreview: () => {
          if (runtime === this.runtime) this.clearSpeechPreview();
        },
        // Nothing on screen can show a request while Dinosaurio is put away or DeskPet quits.
        shouldDenyApprovals: () => this.petHidden || this.closed,
        onNewRecord: (id) => {
          if (!this.viewing && this.runtime?.conversation.id === id) this.store?.setSelected(id);
        },
        contextFallback: () => ({
          kind: this.projectDirectory ? "project" : "general",
          cwd: null,
          label: contextLabel(this.projectDirectory),
        }),
        noteFailure: (operation, error) => this.noteFailure(operation, error),
        onDisconnected: (source) => this.noteRuntimeDisconnected(source),
      },
    });
    return runtime;
  }

  /**
   * Focused events publish as today. A background runtime publishes only when a page can see the
   * change; streamed text is coalesced to at most one publish a second (architecture §14.2).
   */
  onRuntimeChange(runtime, info) {
    const focused = !runtime || runtime === this.runtime;
    const visible = !info || info.visible !== false;
    if (focused || visible) {
      const pending = runtime ? this.backgroundTimers.get(runtime) : null;
      if (pending) {
        clearTimeout(pending);
        this.backgroundTimers.delete(runtime);
      }
      this.publish();
      return;
    }
    if (!runtime || this.backgroundTimers.has(runtime)) return;
    const timer = setTimeout(() => {
      this.backgroundTimers.delete(runtime);
      if (!this.closed) this.publish();
    }, 1000);
    timer.unref?.();
    this.backgroundTimers.set(runtime, timer);
  }

  noteRuntimeDisconnected(runtime) {
    this.manager.noteProcessExit(runtime);
    if (runtime && !this.disconnectedRuntimes.includes(runtime)) this.disconnectedRuntimes.push(runtime);
  }

  /**
   * The current conversation leaves memory: it no longer receives provider events through the
   * controller, and a new empty runtime takes its place. The caller releases its process.
   */
  retireRuntime() {
    const previous = this.runtime;
    previous.retired = true;
    for (const session of previous.sessions) session.active = false;
    // It was saved first (endConversation), so its unread replies stay in History. A read still
    // being confirmed now settles through the store (ConversationRuntime.commitActiveRead).
    previous.unread.clear();
    previous.readPending.clear();
    this.clearSpeechPreview();
    this.runtime = this.createRuntime();
    this.draft = this.runtime;
    return previous;
  }

  /** Runtimes that can still show a transcript, a request, or an unread reply. */
  trackedRuntimes() {
    const list = [];
    const seen = new Set();
    const add = (runtime) => {
      if (!runtime || seen.has(runtime)) return;
      seen.add(runtime);
      list.push(runtime);
    };
    add(this.runtime);
    for (const runtime of this.manager.runtimes.values()) add(runtime);
    for (const runtime of this.disconnectedRuntimes) add(runtime);
    add(this.restoreRuntime);
    return list;
  }

  /** Stamp or clear the "panel is showing this conversation" epoch (architecture §10.3, C2). */
  notePanelShown() {
    if (!this.panelOpen || this.viewing) {
      this.panelShownAt = null;
      this.presentedAt.clear();
      return;
    }
    this.panelShownAt = this.now();
    this.presentedAt.clear();
  }

  /**
   * The setup stage the panel shows. With one live session it is the controller's own field. With
   * more, each runtime keeps its own, so one still starting in the background never marks another.
   */
  shownSetup() {
    if (!allowsSeveral(this.manager.maxLiveSessions)) return this.setup;
    return this.runtime?.setup ?? null;
  }

  /**
   * What `select-conversation` can focus: live, disconnected, or a failed start (retried in its own folder).
   * @param {string} id
   * @returns {ConversationRuntime | null}
   */
  focusTarget(id) {
    // A failed start has no recorded folder: restore its own even while its process is still
    // stopping (it is then also in `runtimes`), so a retry never runs in another project.
    const failed = this.failedStarts.get(id);
    if (failed) this.projectDirectory = failed.directory;
    const live = this.manager.runtimes.get(id) ?? this.disconnectedRuntimes.find((runtime) => runtime.conversation.id === id);
    return live ?? failed?.runtime ?? null;
  }

  /** Move focus to the empty draft. Presentation only: no adapter, queue, or cancel. */
  focusDraft() {
    const draft = this.draft;
    const empty = draft
      && !draft.conversationStarted()
      && draft.messages.length === 0
      && !this.store?.has(draft.conversation.id)
      && !this.manager.runtimes.has(draft.conversation.id)
      && (draft.lifecycle === "draft" || draft.lifecycle == null);
    if (!empty) this.draft = this.createRuntime();
    if (this.runtime !== this.draft) {
      this.runtime = this.draft;
      this.notePanelShown();
    }
  }

  contextDirectoryFor(runtime) {
    const recorded = runtime?.conversation?.context?.cwd;
    if (typeof recorded === "string" && recorded.trim()) return resolve(recorded);
    return this.contextDirectory();
  }

  liveRows() { return projectLiveRows([...this.manager.runtimes.values(), ...this.disconnectedRuntimes], this.runtime, this.failedStarts.entries()); }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Context a conversation recorded for itself. A draft has none until its session starts.
   * @returns {{ kind: "project" | "general", directory: string | null, label: string } | null}
   */
  ownedContext(runtime = this.runtime) {
    const recorded = runtime?.conversation?.context;
    if (!runtime || !recorded) return null;
    const owned = runtime.conversationStarted()
      || runtime.lifecycle === "live"
      || runtime.lifecycle === "disconnected"
      || runtime.lifecycle === "restoring";
    if (!owned) return null;
    if (recorded.kind === "project" && typeof recorded.cwd === "string" && recorded.cwd.trim()) {
      const directory = resolve(recorded.cwd);
      return { kind: "project", directory, label: recorded.label || contextLabel(directory) };
    }
    if (recorded.kind === "general") {
      return { kind: "general", directory: null, label: recorded.label || contextLabel(null) };
    }
    return null;
  }

  /** The draft folder, as the snapshot describes it when the draft is what is on screen. */
  draftContextProjection() {
    return {
      projectDirectory: this.projectDirectory,
      context: {
        kind: this.projectDirectory ? "project" : "general",
        label: contextLabel(this.projectDirectory),
      },
    };
  }

  /**
   * The context the panel shows for the focused conversation. A started conversation uses the
   * folder it recorded. A draft uses the draft folder. Focusing a runtime does not copy that
   * folder onto `projectDirectory`.
   */
  shownContext() {
    const owned = this.ownedContext(this.runtime);
    if (!owned) return this.draftContextProjection();
    return {
      projectDirectory: owned.directory,
      context: { kind: owned.kind, label: owned.label },
    };
  }

  /**
   * Folder for the next empty draft. New conversation inherits the conversation on screen
   * (architecture §5.4). An unstarted draft keeps its own folder.
   */
  directoryForNewConversation() {
    const owned = this.ownedContext(this.runtime);
    if (owned) return owned.directory;
    return this.projectDirectory;
  }

  snapshot() {
    const runtime = this.runtime;
    const active = runtime.activeSession();
    const shown = this.shownContext();
    const livePets = this.liveRows().map((row) => {
      const runtimeForRow = this.trackedRuntimes().find((candidate) => candidate.conversation.id === row.conversationId);
      return runtimeForRow?.pet;
    }).filter(Boolean);
    return {
      cli: { ...this.cli },
      auth: { ...this.auth },
      projectDirectory: shown.projectDirectory,
      context: shown.context,
      setup: this.shownSetup(),
      sessions: runtime.sessions.map((session) => ({ ...session })),
      activeSessionId: active?.deskpetSessionId ?? null,
      phase: runtime.phase,
      pet: livePets.length > 0 ? dominantPet(livePets) : runtime.pet,
      messages: runtime.messages.map((message) => ({ ...message, ...(message.steps ? { steps: message.steps.map((step) => ({ ...step })) } : {}) })),
      activity: runtime.activity,
      speechPreview: this.speechPreview ? { ...this.speechPreview } : null,
      desktopPreviews: this.desktopPreviews === true,
      firstRun: { helpDismissed: this.helpDismissed },
      tools: runtime.tools.map((tool) => ({ ...tool })),
      permissions: runtime.permissions.map((item) => ({ ...item })),
      approvals: runtime.approvalsSnapshot(),
      needsYou: this.needsYouSnapshot(),
      queued: runtime.queued,
      queueNote: runtime.queueNote,
      error: runtime.error,
      errorKind: runtime.error ? (runtime.statusError ? "status" : "run") : null,
      panelOpen: this.panelOpen,
      quickBubbleOpen: this.quickBubbleOpen,
      petPosition: this.petPosition ? { ...this.petPosition } : null,
      conversation: {
        id: runtime.conversation.id,
        title: runtime.conversation.title,
        status: runtime.conversationStatus(),
        live: Boolean(active),
        saved: Boolean(this.store?.has(runtime.conversation.id)),
        unreadMessageIds: [...runtime.unread],
      },
      viewing: this.viewingSnapshot(),
      selectedConversationId: this.selectedConversationId(),
      history: {
        loaded: this.historyLoaded,
        items: this.historyItems(Boolean(active)),
      },
      unread: this.unreadSummary(),
      storageNotice: this.saveNotice ?? this.historyNotice,
      focusedConversationId: runtime.conversation.id,
      capacity: { used: this.manager.used, limit: this.manager.maxLiveSessions },
      live: this.liveRows(),
    };
  }

  /**
   * Every conversation with unread replies, newest first, and how many replies that is in all.
   * The active conversation counts from memory; saved ones from the store's list, so nothing
   * here reads a file. Desktop previews have no say: turning them off hides no unread reply.
   */
  unreadSummary() {
    const runtime = this.runtime;
    const liveIds = new Set(
      this.trackedRuntimes()
        .filter((candidate) => !candidate.retired)
        .map((candidate) => candidate.conversation.id),
    );
    const rows = [];
    for (const summary of this.store?.list() ?? []) {
      if (liveIds.has(summary.id) || !((summary.unreadCount ?? 0) > 0)) continue;
      rows.push({ id: summary.id, title: summary.title, count: summary.unreadCount, current: false, at: summary.updatedAt });
    }
    for (const candidate of this.trackedRuntimes()) {
      if (candidate.retired || candidate.unread.size === 0) continue;
      rows.push({
        id: candidate.conversation.id,
        title: candidate.conversation.title ?? DEFAULT_TITLE,
        count: candidate.unread.size,
        current: candidate === runtime,
        at: candidate.conversation.updatedAt ?? 0,
      });
    }
    rows.sort((a, b) => b.at - a.at || (a.current === b.current ? 0 : a.current ? -1 : 1));
    return {
      total: rows.reduce((sum, row) => sum + row.count, 0),
      conversations: rows.map(({ at: _at, ...row }) => row),
    };
  }

  historyItems(live) {
    if (!this.store) return [];
    const runtime = this.runtime;
    return this.store.list().map((summary) => {
      const current = summary.id === runtime.conversation.id;
      const held = this.manager.runtimes.get(summary.id);
      const running = Boolean(held && held.lifecycle !== "disconnected" && held.lifecycle !== "released" && held.lifecycle !== "draft");
      return {
        id: summary.id,
        title: summary.title,
        context: { kind: summary.context.kind, label: summary.context.label },
        createdAt: summary.createdAt,
        updatedAt: summary.updatedAt,
        status: current ? (runtime.conversationStatus() ?? summary.status) : summary.status,
        messageCount: summary.messageCount,
        current,
        live: running || (current && live),
        unread: current ? runtime.unread.size : (summary.unreadCount ?? 0),
      };
    });
  }

  viewingSnapshot() {
    const record = this.viewing;
    if (!record) return null;
    const resume = this.resumeSnapshotFor(record);
    return {
      id: record.id,
      title: record.title,
      context: { kind: record.context.kind, label: record.context.label },
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      status: record.status,
      readOnly: true,
      note: resume.note,
      resume,
      messages: record.messages.map((message) => ({ ...message })),
      unreadMessageIds: [...(record.unreadMessageIds ?? [])],
    };
  }

  /**
   * UI-facing Continue state for a saved conversation. Local History stays browsable without
   * Cursor; `available` means a real `session/load` can be attempted for this record.
   */
  resumeSnapshotFor(record) {
    const progress = this.resume?.conversationId === record.id ? this.resume : null;
    if (progress?.state === "resuming") {
      return {
        available: true,
        state: "resuming",
        reason: null,
        note: RESUME_WAITING,
      };
    }
    const base = resumeAvailability(record);
    if (progress?.state === "failed") {
      // Keep Continue when the record is still eligible so the person can retry.
      return {
        available: base.available,
        state: "failed",
        reason: progress.reason,
        note: progress.reason || RESUME_FAILED,
      };
    }
    if (progress?.state === "unavailable" || !base.available) {
      const reason = progress?.reason || base.reason;
      return { available: false, state: "unavailable", reason, note: reason };
    }
    const runtime = this.runtime;
    const busy = this.conversationStarted() && runtime.conversation.id !== record.id
      && (Boolean(this.sessionInit) || runtime.turnInFlight() || Boolean(runtime.adapter?.busy) || (runtime.queue?.pending.length ?? 0) > 0);
    if (busy) {
      return { available: false, state: "unavailable", reason: RESUME_BUSY, note: RESUME_BUSY };
    }
    return {
      available: true,
      state: "idle",
      reason: null,
      note: SAVED_READ_ONLY,
    };
  }

  selectedConversationId() {
    if (this.viewing) return this.viewing.id;
    return this.store?.has(this.runtime.conversation.id) ? this.runtime.conversation.id : null;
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
      // The launcher's own messages name install folders, which can include a user name.
      const detail = /not found on PATH/i.test(message)
        ? "Cursor CLI (agent) was not found on PATH."
        : /Refusing to install software/i.test(message)
          ? "Cursor CLI was found, but its install looks incomplete."
          : DIAGNOSTIC.cliLaunch;
      if (detail === DIAGNOSTIC.cliLaunch) this.noteFailure("CLI launch", error);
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
    const next = open === true;
    const changed = next !== this.panelOpen;
    this.panelOpen = next;
    if (this.panelOpen) {
      // The panel and the Quick Bubble show the same conversation, so only one is ever open.
      this.quickBubbleOpen = false;
      this.clearSpeechPreview();
    }
    if (changed) this.notePanelShown();
    this.publish();
    return this.snapshot();
  }

  /**
   * Show or hide the Quick Bubble. This is presentation only, like `panelOpen`:
   * it does not create a session, start Cursor, cancel a turn, or touch the queue,
   * so dismissing the bubble can never stop work that is running. It cannot open
   * while the panel is open or Dinosaurio is put away, and opening it replaces the
   * short reply preview, because the bubble already shows the reply.
   */
  setQuickBubbleOpen(open) {
    if (this.closed) return this.snapshot();
    const next = open === true && !this.panelOpen && !this.petHidden;
    if (next === this.quickBubbleOpen) return this.snapshot();
    this.quickBubbleOpen = next;
    if (next) this.clearSpeechPreview();
    this.publish();
    return this.snapshot();
  }

  /** The pet window may send and stop only through a bubble the person can see. */
  assertQuickBubbleOpen() {
    if (!this.quickBubbleOpen) throw unsentError("The Quick Bubble is closed. Click Dinosaurio to open it.");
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
    if (next) {
      this.quickBubbleOpen = false;
      this.clearSpeechPreview();
      // Nothing on screen can show a waiting request any more, so every one is denied (Issue #19).
      for (const runtime of this.trackedRuntimes()) runtime.denyApprovals("hidden");
    }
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

  /** A conversation keeps its context once it has, or is getting, a Cursor session. */
  conversationStarted() {
    return this.runtime.conversationStarted() || Boolean(this.sessionInit);
  }

  assertContextChangeAllowed() {
    if (this.conversationStarted()) {
      throw new Error("This conversation already uses Cursor. Start a new conversation to change between General chat and a project.");
    }
  }

  async setProjectDirectory(directory) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    const next = validateDirectory(directory);
    this.assertContextChangeAllowed();
    this.projectDirectory = next;
    const adapter = this.runtime.adapter;
    if (adapter && !adapter.disposed && resolve(adapter.cwd) !== next) {
      await this.manager.serialize(() => this.releaseHandshake());
    }
    this.publish();
    return this.snapshot();
  }

  /**
   * Stop the current conversation's handshake-only process (it never opened a session) so the
   * next start gets a fresh one. A process bound to a session is never touched here.
   */
  async releaseHandshake() {
    const runtime = this.runtime;
    if (!runtime.adapter || runtime.hasBoundSlot()) return;
    await this.manager.release(runtime);
  }

  /** Go back to General chat before the conversation has a session. */
  useGeneralChat() {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    this.assertContextChangeAllowed();
    this.projectDirectory = null;
    this.publish();
    return this.snapshot();
  }

  /**
   * Explicitly confirmed context switch: old session stays intact when busy,
   * and its transcript is saved before starting a new, empty conversation.
   * Only main-process-selected directories are accepted by the IPC boundary.
   */
  async switchContext(directory) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    const next = directory == null ? null : validateDirectory(directory);
    if (this.manager.maxLiveSessions > 1) {
      // The live runtime keeps its own folder. This only moves the draft (architecture §5.4).
      if (next === this.projectDirectory && !this.viewing && this.runtime === this.draft) return this.snapshot();
      this.abandonResume("context switch");
      this.projectDirectory = next;
      this.focusDraft();
      if (this.viewing) this.closeViewing();
      this.publish();
      return this.snapshot();
    }
    if (next === this.projectDirectory) return this.snapshot();
    this.assertConversationIdle();
    if (this.conversationStarted()) await this.newConversation();
    if (next) return this.setProjectDirectory(next);
    return this.useGeneralChat();
  }

  /**
   * The working directory for the current conversation: the selected project,
   * or the general-chat folder under userData. Never a temp dir or the app folder.
   */
  contextDirectory() {
    if (this.projectDirectory) return validateDirectory(this.projectDirectory);
    const configured = typeof this.generalChatDirectory === "function"
      ? this.generalChatDirectory()
      : this.generalChatDirectory;
    return ensureGeneralChatDirectory(configured);
  }

  /** Apply a login result if its handshake started after the last one applied (§6.3). */
  applyAuth(seq, auth) {
    if (seq <= this.authApplied) return false;
    this.authApplied = seq;
    this.auth = auth;
    return true;
  }

  /**
   * Start the startup sweep of an earlier run's Cursor processes (Issue #52). Lifecycle steps and
   * status checks wait for it whether or not this was called; main calls it as early as it can.
   */
  startProcessRecovery() {
    return this.manager.ensureRecovery();
  }

  /** A login state known right now, without a handshake (CLI missing). */
  setAuthNow(auth) {
    this.applyAuth(++this.authSeq, auth);
  }

  cliMissingAuth() {
    return {
      checked: true,
      authenticated: false,
      method: null,
      reasonCode: "cli-missing",
      reason: this.cli.detail,
    };
  }

  /**
   * "Check again". With a live session, its cached login is reported; while a session is being
   * set up or restored, that setup reads login itself. Otherwise a transient probe owned by the
   * manager runs `initialize` + `authenticate` and is disposed: it is never reused by the next
   * conversation (architecture §6.3, the one deliberate behavior change of Issue #30 PR 3).
   */
  async refreshStatus() {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    this.cli = this.readCli();
    if (!this.cli.available) {
      this.setAuthNow(this.cliMissingAuth());
      this.runtime.noteStatusError(this.cli.detail);
      this.publish();
      return this.snapshot();
    }
    const seq = ++this.authSeq;
    try {
      let next = null;
      // A first message or a restore is already connecting; it reads login itself.
      if (!this.sessionInit && !this.resumeInit && !this.manager.setupInProgress()) {
        const live = this.manager.liveAuth();
        next = live ? mapAuth(live) : mapAuth(await this.manager.checkStatus(this.contextDirectory()));
      }
      if (this.closed) throw new Error("DeskPet is shutting down.");
      if (next && this.applyAuth(seq, next)) {
        // A check that still finds no login must keep saying so.
        if (next.authenticated) this.runtime.clearStatusError();
        else this.runtime.noteStatusError(next.reason);
      }
    } catch (error) {
      if (this.closed) throw new Error("DeskPet is shutting down.");
      // Cursor could not be reached, which says nothing about whether you are signed in.
      const failed = {
        checked: true,
        authenticated: false,
        method: null,
        reasonCode: "connection-failed",
        reason: DIAGNOSTIC.cliCheck,
      };
      this.noteFailure("status check", error);
      if (this.applyAuth(seq, failed)) this.runtime.noteStatusError(failed.reason);
    }
    this.publish();
    return this.snapshot();
  }

  /**
   * Log that an operation failed, without its message: only whether Cursor
   * answered with an error or the connection failed, and a system code such as
   * ENOENT when there is one.
   */
  noteFailure(operation, error) {
    const kind = error?.rpcError === true ? "Cursor returned an error"
      : error?.transportError === true ? "connection failed"
        : "failed";
    const code = typeof error?.code === "string" && /^E[A-Z0-9_]{1,30}$/.test(error.code) ? ` (${error.code})` : "";
    try {
      this.log(`Cursor ${operation}: ${kind}${code}.`);
    } catch {
      // Logging must never change what happens next.
    }
  }

  /**
   * Cursor could not be reached or did not finish its handshake. Like a failed
   * status check, this is a status problem: "Check again" can clear it, and it
   * says nothing about whether you are signed in.
   */
  connectionFailure(error) {
    const reason = DIAGNOSTIC.unreachable;
    this.noteFailure("connection", error);
    // An observation made now, like the old direct write: it is newer than any result so far.
    this.applyAuth(++this.authSeq, { checked: true, authenticated: false, method: null, reasonCode: "connection-failed", reason });
    const failure = new Error(reason);
    failure.statusError = true;
    return failure;
  }

  /** Read the stored first-run preference. Nothing here starts Cursor. */
  async loadFirstRun() {
    if (!this.firstRunStore) return this.snapshot();
    const { record } = await this.firstRunStore.load();
    this.helpDismissed = record ? record.helpDismissed : false;
    this.publish();
    return this.snapshot();
  }

  /** Remember that the optional help is no longer needed. Safe to repeat. */
  markHelpSeen() {
    if (this.helpDismissed) return Promise.resolve();
    this.helpDismissed = true;
    if (!this.firstRunStore) return Promise.resolve();
    this.firstRunWrite = this.firstRunStore.save({ version: 1, helpDismissed: true }).then(() => undefined, () => undefined);
    return this.firstRunWrite;
  }

  /** The panel's own dismiss control. It changes only the help, never the conversation. */
  async dismissFirstRunHelp() {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    const saved = this.markHelpSeen();
    this.publish();
    await saved;
    return this.snapshot();
  }

  /** Open the conversation's Cursor session without sending a message. */
  async createSession() {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    const runtime = this.runtime;
    if (runtime.activeSession() || runtime.adapter?.sessionId) {
      throw new Error(CAPACITY_REACHED);
    }
    if (runtime.sessions.length > 0) throw new Error(CONVERSATION_ENDED);
    await this.startSession();
    return this.snapshot();
  }

  /**
   * Every caller during setup shares one pending init, so concurrent first
   * messages, a retry click, or createSession cannot open a second session.
   * The directory is captured now. The slot is reserved inside the lifecycle
   * lock, after the startup sweep and after any process that is still
   * stopping, and before auth or session/new. Two starts therefore cannot
   * both take the last slot, and a start during the sweep waits instead of
   * failing (architecture §6.1, Issue #52).
   */
  startSession(runtime = this.runtime) {
    if (runtime.sessionInit) return runtime.sessionInit;
    const cwd = this.contextDirectoryFor(runtime);
    // Visible immediately, before the lifecycle lock yields. A failed reservation clears it.
    runtime.setup = "connecting";
    if (runtime === this.runtime) this.setup = "connecting";
    this.publish();
    const context = startContext(runtime.conversation?.context, cwd, this.projectDirectory);
    let pending;
    pending = this.manager.serialize(async () => {
      if (runtime.adapter || this.closed) return;
      // A process whose stop was never confirmed still holds its slot. Retry it before
      // refusing, so the next message can take the slot once the process is actually gone.
      if (this.manager.unresolved.size > 0) await this.manager.retryUnresolved();
      if (this.manager.releasing.size > 0) await Promise.all([...this.manager.releasing.values()]);
      if (runtime.adapter || this.closed) return;
      this.cli = this.readCli();
      if (!this.cli.available) {
        this.setAuthNow(this.cliMissingAuth());
        runtime.noteStatusError(this.cli.detail);
        const failure = unsentError(this.cli.detail);
        failure.statusError = true;
        throw failure;
      }
      try {
        this.manager.attach(runtime, cwd);
      } catch (error) {
        throw this.recordStartFailure(runtime, error);
      }
    }).then(() => this.initSession(runtime, { cwd, context }), (error) => {
      if (runtime.setup === "connecting") {
        runtime.setup = null;
        if (this.runtime === runtime && this.setup === "connecting") this.setup = null;
      }
      this.publish();
      throw error;
    }).finally(() => {
      if (runtime.sessionInit === pending) runtime.sessionInit = null;
    });
    runtime.sessionInit = pending;
    return pending;
  }

  /** A start that never reached init still has to show DeskPet's own message. */
  recordStartFailure(runtime, error) {
    const status = error?.statusError === true;
    const known = status || error?.capacity === true || error?.workspace === true;
    const message = known ? error.message : DIAGNOSTIC.sessionStart;
    if (status) runtime.noteStatusError(message);
    else {
      this.noteFailure("session start", error);
      runtime.noteRunError(message);
    }
    const failure = unsentError(message);
    if (status) failure.statusError = true;
    if (error?.capacity === true) failure.capacity = true;
    if (error?.workspace === true) failure.workspace = true;
    return failure;
  }

  async initSession(runtime = this.runtime, start = null) {
    const cwd = start?.cwd ?? this.contextDirectoryFor(runtime);
    const context = start?.context ?? startContext(null, cwd, this.projectDirectory);
    runtime.setup = "connecting";
    if (runtime === this.runtime) this.setup = "connecting";
    this.publish();
    try {
      this.cli = this.readCli();
      if (!this.cli.available) {
        this.setAuthNow(this.cliMissingAuth());
        const failure = new Error(this.cli.detail);
        failure.statusError = true;
        throw failure;
      }
      const seq = ++this.authSeq;
      const { adapter, auth } = await this.manager.serialize(async () => {
        let opened = runtime.adapter;
        // A process kept from a failed start is reused in its folder; one in another folder is
        // stopped first (the context changed). A process with a session never reaches here.
        if (opened && (opened.disposed || resolve(opened.cwd) !== resolve(cwd))) {
          if (runtime.hasBoundSlot()) throw new Error("The open Cursor session is bound to a different folder.");
          await this.manager.release(runtime);
          opened = null;
        }
        if (!opened) {
          // A process whose stop was never confirmed still holds its slot; try stopping it again.
          if (this.manager.unresolved.size > 0) await this.manager.retryUnresolved();
          opened = this.manager.attach(runtime, cwd);
        }
        // A cached failed login would never change, so read it again after `agent login`.
        const recheck = (this.auth.checked && !this.auth.authenticated) || opened.auth?.authenticated !== true;
        let status;
        try {
          status = recheck ? await opened.recheckAuth() : await opened.getAuthStatus();
        } catch (error) {
          throw this.connectionFailure(error);
        }
        const mapped = mapAuth(status);
        this.applyAuth(seq, mapped);
        return { adapter: opened, auth: mapped };
      });
      if (!auth.authenticated) {
        const failure = new Error(auth.reason || "Cursor CLI is not logged in. Run agent login, then check again.");
        failure.statusError = true;
        throw failure;
      }
      if (this.closed) throw new Error("DeskPet is shutting down.");
      runtime.setup = "starting";
      if (runtime === this.runtime) this.setup = "starting";
      this.publish();
      let created;
      try {
        created = await adapter.createSession({ cwd });
      } catch (error) {
        // Cursor exiting or not answering is a connection problem. The agent
        // refusing session/new, or a cancelled start, stays a run error.
        if (error?.transportError === true && !this.closed) throw this.connectionFailure(error);
        throw error;
      }
      if (this.closed || runtime.adapter !== adapter || (this.manager.maxLiveSessions === 1 && this.runtime !== runtime)) {
        throw new Error("The Cursor session was closed before it could be used.");
      }
      const session = runtime.markSessionStarted({
        providerSessionId: created.sessionId,
        cwd,
        context,
      });
      runtime.setup = null;
      if (runtime === this.runtime) this.setup = null;
      // A conversation that really started means the help did its job.
      void this.markHelpSeen();
      this.publish();
      return session;
    } catch (error) {
      throw this.failedStart(runtime, error, context);
    }
  }

  /**
   * Record why a start failed and return the unsent error for the caller.
   * @param {ConversationRuntime} runtime
   * @param {{ message?: string, statusError?: boolean, capacity?: boolean } | null | undefined} error
   *   what the start threw
   * @param {import("./general-chat.mjs").StartContext} context where the start was made
   * @returns {Error}
   */
  failedStart(runtime, error, context) {
    runtime.setup = null;
    if (runtime === this.runtime) this.setup = null;
    // Status errors already carry one of DeskPet's fixed messages.
    const status = error?.statusError === true;
    // Capacity refusals carry one of the manager's fixed DeskPet messages.
    const message = status || error?.capacity === true ? error.message : DIAGNOSTIC.sessionStart;
    if (status) runtime.noteStatusError(message);
    else {
      this.noteFailure("session start", error);
      runtime.noteRunError(message);
    }
    // With several sessions a failed start keeps no process: its slot and writer lock would stay
    // taken once focus moves on (architecture §5.1). A retry starts a fresh one. Never rejects.
    if (allowsSeveral(this.manager.maxLiveSessions) && !runtime.activeSession()) {
      // Not the reusable draft (even if it is on screen again): keep it reachable from Active
      // now, or its unsent text is lost once focus moves on. The draft stays where New chat leads.
      const failed = runtime === this.draft ? null : this.failedStarts.add(runtime, context);
      // Focus may have come back before it failed, after another folder was chosen: restore its own.
      if (failed && runtime === this.runtime) this.projectDirectory = failed.directory;
      void this.manager.release(runtime).then(() => this.publish());
    }
    this.publish();
    return unsentError(message);
  }

  /**
   * Send one validated message. With no session yet, the message waits in the
   * conversation as `pending` while the session starts, then goes to Cursor
   * exactly once. If setup fails it is removed again and nothing was sent.
   */
  async sendPrompt(text) {
    if (this.closed) throw unsentError("DeskPet is shutting down.");
    if (typeof text !== "string" || !text.trim()) throw unsentError("Prompt text is empty.");
    // A saved conversation is read-only; a message must never look like it continues one.
    if (this.viewing) throw unsentError(`${SAVED_READ_ONLY} Go back to the current chat or start a new one to send a message.`);
    const runtime = this.runtime;
    const session = runtime.activeSession();
    if (session && runtime.adapter?.sessionId) return this.submitPrompt(runtime, session, text, null);
    if (runtime.sessions.length > 0) throw unsentError(CONVERSATION_ENDED);
    const pending = runtime.pushUserMessage(text, "pending");
    this.clearSpeechPreview();
    this.publish();
    let opened;
    try {
      opened = await this.startSession(runtime);
    } catch (error) {
      runtime.removeMessage(pending.id);
      this.publish();
      throw error;
    }
    return this.submitPrompt(runtime, opened, text, pending);
  }

  async submitPrompt(runtime, session, text, pending) {
    await runtime.submitPrompt(session, text, pending);
    return this.snapshot();
  }

  /**
   * Save the current conversation to History and open an empty one, so the
   * next message starts a new session with a new id. Refused while a session
   * is starting or a turn is running or queued, so it never interrupts work.
   * The previous idle `agent acp` process is stopped. The selected context is
   * kept. An empty draft is reused, so repeated clicks add no records.
   */
  async newConversation() {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    if (this.manager.maxLiveSessions > 1) {
      // Focus a draft in the context of the conversation that was on screen.
      // Nothing live is cancelled, disposed, or forgotten (architecture §5.4).
      this.abandonResume("new conversation");
      const directory = this.directoryForNewConversation();
      this.focusDraft();
      this.projectDirectory = directory;
      if (this.viewing) this.closeViewing();
      this.publish();
      return this.snapshot();
    }
    this.assertConversationIdle();
    await this.manager.serialize(async () => {
      this.assertConversationIdle();
      this.abandonResume("new conversation");
      const runtime = this.runtime;
      runtime.endConversation();
      const reuseDraft = runtime.messages.length === 0 && runtime.sessions.length === 0 && !this.store?.has(runtime.conversation.id);
      if (reuseDraft) {
        runtime.clearConversation();
        this.clearSpeechPreview();
        this.closeViewing();
        const adapter = runtime.adapter;
        if (adapter && !adapter.disposed && (adapter.sessionId || adapter.disconnected || adapter.connection.dead)) {
          await this.manager.release(runtime);
        }
        return;
      }
      const previous = this.retireRuntime();
      this.closeViewing();
      await this.manager.release(previous);
    });
    this.publish();
    return this.snapshot();
  }

  /**
   * Load History once. No Cursor process is started. The previous selection
   * is shown again, read-only, only when the user has not started typing a
   * new conversation in the meantime.
   */
  async loadHistory() {
    if (this.store) await this.readHistoryOnce();
    return this.snapshot();
  }

  readHistoryOnce() {
    if (this.historyLoading) return this.historyLoading;
    this.historyLoading = (async () => {
      let result = null;
      try {
        result = await this.store.load();
      } catch {
        result = { status: "unreadable", selectedId: null };
      }
      this.historyLoaded = true;
      if (result.status === "unreadable") this.historyNotice = HISTORY_UNREADABLE;
      else if ((this.store.skipped ?? 0) > 0) this.historyNotice = HISTORY_SKIPPED;
      const selected = result.selectedId;
      if (selected && selected !== this.runtime.conversation.id && this.canRestoreSelection()) {
        const token = ++this.viewToken;
        const record = await this.store.read(selected);
        if (record && token === this.viewToken && this.canRestoreSelection()) {
          this.viewing = record;
          this.notePanelShown();
        }
      }
      if (!this.closed) this.publish();
    })();
    return this.historyLoading;
  }

  canRestoreSelection() {
    return !this.closed
      && !this.viewing
      && this.runtime.messages.length === 0
      && this.runtime.sessions.length === 0
      && !this.sessionInit
      && !this.shownSetup();
  }

  /**
   * Show a saved conversation, or `null` for the active one. This never
   * touches the Cursor session: a running turn keeps running and streaming
   * into the active conversation while another one is on screen.
   * Selecting away from a pending Continue abandons that restore attempt.
   */
  async selectConversation(id) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    if (this.manager.maxLiveSessions > 1 && id && id !== this.runtime.conversation.id) {
      const live = this.focusTarget(id);
      if (live) {
        // Presentation only (I11). Opening a disconnected row drops it from Active now.
        this.viewToken += 1;
        if (this.resume && this.resume.conversationId !== id) this.abandonResume("selection changed");
        this.viewing = null;
        this.runtime = live;
        if (live.lifecycle === "disconnected") {
          this.disconnectedRuntimes = this.disconnectedRuntimes.filter((runtime) => runtime !== live);
        }
        this.notePanelShown();
        this.store?.setSelected(id);
        this.publish();
        return this.snapshot();
      }
    }
    if (id === null || id === this.runtime.conversation.id) {
      this.viewToken += 1;
      this.abandonResume("selection changed");
      this.closeViewing();
      this.publish();
      return this.snapshot();
    }
    if (!this.store?.has(id)) throw new Error("That conversation is no longer in History.");
    const token = ++this.viewToken;
    if (this.resume && this.resume.conversationId !== id) this.abandonResume("selection changed");
    const record = await this.store.read(id);
    if (token !== this.viewToken || this.closed) return this.snapshot();
    // Continue may have promoted this id while the History read was still pending.
    if (id === this.runtime.conversation.id) {
      this.closeViewing();
      this.publish();
      return this.snapshot();
    }
    if (!record) {
      this.publish();
      throw new Error("DeskPet could not read that saved conversation.");
    }
    this.viewing = record;
    this.store.setSelected(id);
    this.notePanelShown();
    this.publish();
    return this.snapshot();
  }

  closeViewing() {
    const had = this.viewing != null;
    this.viewing = null;
    this.store?.setSelected(this.selectedConversationId());
    if (had) this.notePanelShown();
  }

  /**
   * Drop a pending Continue so History selection can move on. Invalidates the resume token,
   * clears Connecting/Restoring UI state, and cancels an in-flight `session/load` reservation.
   * The continue attempt stops its own restore runtime once it settles. Never promotes the
   * abandoned provider session.
   */
  abandonResume(_reason = "") {
    if (!this.resume && !this.resumeInit) return;
    this.resumeToken += 1;
    const adapter = this.restoreRuntime?.adapter;
    if (adapter && !adapter.disposed && adapter.sessionReservation && !adapter.sessionId) {
      try {
        adapter.cancel("");
      } catch {
        // Reservation cancel is best-effort; the attempt releases its runtime when it settles.
      }
    }
    this.resume = null;
    this.resumeInit = null;
    // Leaving setup set would keep the header on Connecting/Restoring after navigation.
    this.setup = null;
    // Unblock Continue waits (e.g. stalled History writes) so the lifecycle lock is released.
    this.wakeResumeWaiters();
  }

  wakeResumeWaiters() {
    if (this.resumeWaiters.size === 0) return;
    const waiters = [...this.resumeWaiters];
    this.resumeWaiters.clear();
    for (const wake of waiters) wake();
  }

  /**
   * Resolves when `resumeToken` no longer matches `token`, or DeskPet is closed.
   * Call `dispose()` once the wait settles for any reason so the callback cannot linger
   * after a successful History write or a timeout (abandon already removes via wake).
   */
  whenResumeAbandoned(token) {
    let wake = null;
    const promise = new Promise((resolve) => {
      if (token !== this.resumeToken || this.closed) {
        resolve();
        return;
      }
      wake = () => {
        this.resumeWaiters.delete(wake);
        wake = null;
        resolve();
      };
      this.resumeWaiters.add(wake);
    });
    return {
      promise,
      dispose: () => {
        if (!wake) return;
        this.resumeWaiters.delete(wake);
        wake = null;
      },
    };
  }

  /**
   * Continue a saved DeskPet conversation by calling Cursor `session/load` with its original
   * provider session id and cwd. Local History alone never implies provider continuity.
   * Never falls back to `session/new`.
   */
  continueConversation(id) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    if (this.resumeInit && this.resume?.conversationId === id) return this.resumeInit;
    if (this.resumeInit) throw new Error(RESUME_IN_PROGRESS);
    // Refuse while another turn or setup is busy; History browsing itself stays allowed.
    // Limit 1 refuses while the only conversation is busy. A higher limit restores into a free slot.
    if (this.manager.maxLiveSessions === 1) this.assertConversationIdle({ allowOwnResume: true });
    // Box so runContinue can recognize *this* attempt after abandon+retry replaces resumeInit.
    const attempt = { promise: null };
    const pending = this.runContinue(id, attempt).finally(() => {
      if (this.resumeInit === pending) this.resumeInit = null;
    });
    attempt.promise = pending;
    this.resumeInit = pending;
    return pending;
  }

  /**
   * The restore runs in its own runtime with its own Cursor process. The current conversation
   * is ended (or its handshake-only process stopped) first, so the restore takes the only slot.
   * The restored runtime replaces the current one only after `session/load` succeeded and the
   * saved record was read again; an attempt that fails or is abandoned stops its own runtime
   * before the lifecycle lock is released, so a retry always starts from a free slot.
   */
  async runContinue(id, attempt = null) {
    if (!this.store?.has(id)) throw new Error("That conversation is no longer in History.");
    if (this.manager.maxLiveSessions > 1) {
      const existing = [...this.manager.runtimes.values()].find((runtime) => runtime.conversation.id === id && runtime.activeSession());
      if (existing) {
        this.runtime = existing;
        this.viewing = null;
        this.resume = null;
        this.notePanelShown();
        this.publish();
        return this.snapshot();
      }
    }
    if (id === this.runtime.conversation.id && this.runtime.activeSession()) {
      this.closeViewing();
      this.resume = null;
      this.publish();
      return this.snapshot();
    }
    if (this.manager.maxLiveSessions === 1) this.assertConversationIdle({ allowOwnResume: true });
    const token = ++this.resumeToken;
    const viewToken = this.viewToken;
    let record = this.viewing?.id === id ? this.viewing : null;
    if (!record) {
      record = await this.store.read(id);
      if (token !== this.resumeToken || this.closed) return this.snapshot();
      if (!record) throw new Error("DeskPet could not read that saved conversation.");
      this.viewing = record;
      this.store.setSelected(id);
      this.notePanelShown();
    }

    const eligibility = resumeAvailability(record);
    if (!eligibility.available) {
      this.resume = { conversationId: id, state: "unavailable", reason: eligibility.reason };
      this.publish();
      throw new Error(eligibility.reason);
    }

    const cwd = resolve(record.context.cwd);
    const providerSessionId = record.providerSessionId;
    if (record.context.kind === "project" && !directoryUsable(cwd)) {
      this.resume = { conversationId: id, state: "unavailable", reason: RESUME_MISSING_FOLDER };
      this.publish();
      throw new Error(RESUME_MISSING_FOLDER);
    }
    if (record.context.kind === "general") {
      try {
        ensureGeneralChatDirectory(cwd);
      } catch {
        this.resume = { conversationId: id, state: "unavailable", reason: RESUME_MISSING_FOLDER };
        this.publish();
        throw new Error(RESUME_MISSING_FOLDER);
      }
    }

    this.resume = { conversationId: id, state: "resuming", reason: null };
    if (this.manager.maxLiveSessions === 1) this.setup = "connecting";
    this.publish();

    try {
      await this.manager.serialize(async () => {
        let restoring = null;
        try {
          if (this.manager.maxLiveSessions === 1) this.assertConversationIdle({ allowOwnResume: true });
          if (token !== this.resumeToken || this.closed) throw new Error("Cursor session resume was cancelled.");
          // Issue #52: never `session/load` while a process of an earlier run may still hold the
          // session. Checked before the current conversation is ended, so a refusal changes nothing.
          await this.manager.retryRecovery();
          if (token !== this.resumeToken || this.closed) throw new Error("Cursor session resume was cancelled.");
          const blocked = this.processOwnership?.blockedReason?.() ?? null;
          if (blocked) throw new Error(blocked);
          if (this.viewToken !== viewToken && this.viewing?.id !== id) {
            throw new Error("Cursor session resume was cancelled.");
          }

          // Limit 1 keeps today's behavior: the only slot is freed before the restore.
          // Limit 2 restores into its own runtime and never ends another conversation.
          if (this.manager.maxLiveSessions === 1) {
            if (this.runtime.conversation.id !== id && this.conversationStarted()) {
              this.runtime.endConversation();
              await this.manager.release(this.retireRuntime());
            }
            if (this.runtime.adapter) await this.manager.release(this.runtime);
          }

          this.cli = this.readCli();
          if (!this.cli.available) {
            this.setAuthNow(this.cliMissingAuth());
            const failure = new Error(this.cli.detail);
            failure.statusError = true;
            throw failure;
          }

          if (this.manager.unresolved.size > 0) await this.manager.retryUnresolved();
          restoring = this.createRuntime({ ...draftConversation(), id });
          this.restoreRuntime = restoring;
          const adapter = this.manager.attach(restoring, cwd, { restoring: true, providerSessionId });
          const seq = ++this.authSeq;
          if (token !== this.resumeToken || this.closed) throw new Error("Cursor session resume was cancelled.");
          const recheck = (this.auth.checked && !this.auth.authenticated) || adapter.auth?.authenticated !== true;
          let status;
          try {
            status = recheck ? await adapter.recheckAuth() : await adapter.getAuthStatus();
          } catch (error) {
            throw this.connectionFailure(error);
          }
          const auth = mapAuth(status);
          this.applyAuth(seq, auth);
          if (!auth.authenticated) {
            const failure = new Error(auth.reason || DIAGNOSTIC.notLoggedIn);
            failure.statusError = true;
            throw failure;
          }
          // Abandon during authenticate cannot cancel a reservation yet — recheck before load.
          if (token !== this.resumeToken || this.closed || restoring.adapter !== adapter) {
            throw new Error("Cursor session resume was cancelled.");
          }
          if (adapter.capabilities.resume !== true) {
            this.resume = { conversationId: id, state: "unavailable", reason: RESUME_UNSUPPORTED };
            throw new Error(RESUME_UNSUPPORTED);
          }

          if (this.manager.maxLiveSessions === 1) {
            this.setup = "starting";
            this.publish();
          }
          try {
            await adapter.resumeSession({ cwd, sessionId: providerSessionId });
          } catch (error) {
            if (error?.transportError === true && !this.closed) throw this.connectionFailure(error);
            throw error;
          }
          if (token !== this.resumeToken || this.closed || restoring.adapter !== adapter) {
            throw new Error("Cursor session resume was cancelled.");
          }
          if (adapter.sessionId !== providerSessionId) {
            throw new Error(RESUME_FAILED);
          }

          // Only after a successful load: promote the saved conversation to the writable active one.
          // Mark-as-read / rename still writing must finish first, or we would re-persist stale fields.
          // Interruptible: abandon must not leave the lifecycle lock stuck on a stalled History write.
          await this.awaitHistoryWrites(id, { token });
          const fresh = await this.store.read(id);
          // History may have navigated away, shut down, or removed this conversation during the read.
          if (token !== this.resumeToken || this.closed || restoring.adapter !== adapter) {
            throw new Error("Cursor session resume was cancelled.");
          }
          // Cursor may have exited while the transcript read was pending — do not promote a dead session.
          if (adapter.disconnected || adapter.disposed || adapter.connection?.dead) {
            throw this.connectionFailure(new Error("agent acp exited"));
          }
          if (adapter.sessionId !== providerSessionId) {
            throw new Error(RESUME_FAILED);
          }
          if (!fresh) {
            // The local copy was removed while session/load ran — never revive it from memory.
            throw new Error("Cursor session resume was cancelled.");
          }
          const source = fresh;
          if (this.manager.maxLiveSessions === 1) {
            const previous = this.runtime;
            if (previous.conversation.id !== id) previous.endConversation();
            this.retireRuntime();
            if (previous.adapter) await this.manager.release(previous);
            this.projectDirectory = source.context.kind === "project" ? resolve(source.context.cwd) : null;
            restoring.promoteFromRecord(source, { providerSessionId, cwd: resolve(source.context.cwd) });
            this.runtime = restoring;
          } else {
            const follow = this.viewing?.id === id || this.runtime.conversation.id === id;
            // session/load already used the saved cwd. Focusing the restored runtime does not
            // rewrite the draft folder, and the runtime keeps the cwd it recorded.
            restoring.promoteFromRecord(source, { providerSessionId, cwd: resolve(source.context.cwd) });
            if (follow) this.runtime = restoring;
          }
          this.restoreRuntime = null;
          const followed = this.runtime === restoring;
          if (this.manager.maxLiveSessions === 1 || followed) {
            this.clearSpeechPreview();
            // Invalidate in-flight History selections so a late store.read cannot reinstall a
            // read-only view of the conversation that just became the live active one.
            this.viewToken += 1;
            this.viewing = null;
            this.store.setSelected(id);
            // Viewing the saved row cleared the panel epoch. The restored chat is on screen now.
            this.notePanelShown();
          }
          this.resume = null;
          if (this.manager.maxLiveSessions === 1) this.setup = null;
          void this.markHelpSeen();
          restoring.persist(true);
          this.publish();
        } catch (error) {
          // Never promoted: stop this attempt's own process before the lock lets a retry in.
          if (restoring && this.runtime !== restoring) {
            if (this.restoreRuntime === restoring) this.restoreRuntime = null;
            await this.manager.release(restoring);
          }
          throw error;
        }
      });
      return this.snapshot();
    } catch (error) {
      if (this.manager.maxLiveSessions === 1) this.setup = null;
      const ownAttempt = attempt?.promise ?? null;
      const stillMine = Boolean(ownAttempt) && this.resumeInit === ownAttempt;
      // Load-time permission noise must not leave the panel stuck on a fake working turn.
      // Only reset phase when this attempt still owns the restore — a newer A→B→A retry must keep running.
      if (this.manager.maxLiveSessions === 1 && (stillMine || token === this.resumeToken)) {
        this.runtime.phase = "idle";
        this.runtime.pet = "idle";
        this.runtime.activity = null;
        this.runtime.pendingPermission = null;
      }
      // Selection abandoned this attempt: never promote. Do not clear a newer retry's resume UI.
      if (token !== this.resumeToken) {
        if (stillMine && this.resume?.conversationId === id) this.resume = null;
        else if (!this.resumeInit && this.resume?.conversationId === id) this.resume = null;
        this.publish();
        return this.snapshot();
      }
      const cancelled = /cancelled|shutting down/i.test(String(error?.message ?? ""));
      if (cancelled) {
        if (stillMine && this.resume?.conversationId === id) this.resume = null;
        this.publish();
        throw error;
      }
      const status = error?.statusError === true;
      const message = status || error?.capacity === true || error?.workspace === true
        ? error.message
        : (error?.message === RESUME_UNSUPPORTED || error?.message === RESUME_MISSING_FOLDER || error?.message === RESUME_BUSY
          || error?.message === RECOVERY_UNCONFIRMED || error?.message === RECOVERY_PENDING)
          ? error.message
          : (fromProvider(error) || error?.transportError === true)
            ? RESUME_FAILED
            : (sanitizeUserText(error?.message) || RESUME_FAILED);
      if (!stillMine) {
        this.publish();
        throw new Error(message);
      }
      if (status) this.runtime.noteStatusError(message);
      else if (fromProvider(error) || error?.transportError === true) this.noteFailure("session resume", error);
      this.resume = {
        conversationId: id,
        state: message === RESUME_UNSUPPORTED || message === RESUME_MISSING_FOLDER ? "unavailable" : "failed",
        reason: message,
      };
      // Keep viewing the local transcript; never invent a different provider session.
      if (this.viewing?.id !== id && this.store?.has(id)) {
        const kept = await this.store.read(id).catch(() => null);
        if (kept && token === this.resumeToken) this.viewing = kept;
      }
      this.publish();
      throw new Error(message);
    }
  }

  async renameConversation(id, title) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    if (!this.store?.has(id)) throw new Error("That conversation is no longer in History.");
    const live = this.trackedRuntimes().find((runtime) => runtime.conversation.id === id && (runtime === this.runtime || this.manager.runtimes.has(id)));
    if (live) {
      live.conversation.title = title;
      live.conversation.titleSource = "user";
      live.saveActive(true);
    } else {
      await this.trackHistoryWrite(id, this.store.rename(id, title));
      // Continue may have promoted this row while the rename was still writing.
      if (this.runtime.conversation.id === id) {
        this.runtime.conversation.title = title;
        this.runtime.conversation.titleSource = "user";
        this.runtime.saveActive(true);
      }
    }
    if (this.viewing?.id === id) this.viewing = { ...this.viewing, title, titleSource: "user" };
    this.publish();
    return this.snapshot();
  }

  /**
   * Remove DeskPet's local copy of a saved conversation. The Cursor session,
   * project folders, and other conversations are not touched. The current
   * conversation is refused so a later autosave cannot bring it back.
   */
  async deleteConversation(id) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    const held = this.manager.runtimes.get(id);
    // An in-flight Continue owns a runtime before it is promoted. Removing that
    // saved conversation must still cancel the restore (it is not the current chat).
    const unpromotedRestore = held != null && held === this.restoreRuntime && held !== this.runtime;
    if (
      !unpromotedRestore
      && (id === this.runtime.conversation.id || held)
    ) {
      throw new Error("This is the current conversation. Start a new conversation first, then remove this one.");
    }
    // A process that already exited is not the current conversation once another one is focused.
    // Drop it so a later save cannot put the History row back.
    this.disconnectedRuntimes = this.disconnectedRuntimes.filter((runtime) => {
      if (runtime.conversation.id !== id || runtime === this.runtime) return true;
      runtime.retired = true;
      return false;
    });
    if (!this.store?.has(id)) throw new Error("That conversation is no longer in History.");
    // Removing the conversation being restored must cancel promotion; otherwise a late
    // session/load would recreate the deleted History entry from the in-memory record.
    if (this.resume?.conversationId === id) {
      this.abandonResume("conversation removed");
    }
    await this.store.remove(id);
    if (this.viewing?.id === id) {
      this.viewToken += 1;
      this.closeViewing();
    }
    this.publish();
    return this.snapshot();
  }

  /**
   * Desktop attention for waiting requests (Issue #19, approved D1 + D2). `count` drives the "!"
   * badge; `desktop` the "Needs you" bubble, which shows only while neither the panel nor the
   * Quick Bubble is open (each shows the request itself) and desktop previews are on. Neither can
   * answer anything: both open the panel.
   */
  needsYouSnapshot() {
    const count = this.trackedRuntimes().reduce((sum, runtime) => sum + runtime.waitingApprovals(), 0);
    return {
      count,
      desktop: count > 0 && !this.panelOpen && !this.quickBubbleOpen && !this.petHidden && this.desktopPreviews === true,
    };
  }

  /**
   * Show the panel on the conversation whose request waits (tray, Quick Bubble and desktop
   * "Review"). It leaves a saved conversation being viewed, and answers nothing.
   */
  reviewApprovals() {
    if (this.closed) return this.snapshot();
    const holder = this.trackedRuntimes().find((runtime) => runtime.waitingApprovals() > 0) ?? null;
    if (holder && holder !== this.runtime && this.manager.maxLiveSessions > 1) {
      this.viewing = null;
      this.runtime = holder;
      this.notePanelShown();
    }
    if (this.runtime.waitingApprovals() > 0 && this.viewing) {
      this.viewToken += 1;
      this.closeViewing();
    }
    return this.setPanelOpen(true);
  }

  /**
   * The panel reports which approval cards are actually on screen (architecture §10.3).
   * Main stamps the receipt time. A report for any other conversation is ignored.
   */
  reportApprovalsPresented({ conversationId, requestIds }) {
    if (this.shownConversation("panel") !== conversationId || this.viewing) return;
    if (this.runtime.conversation.id !== conversationId) return;
    const waiting = new Set(this.runtime.approvals.map((approval) => approval.requestId));
    const shown = new Set((requestIds ?? []).filter((id) => waiting.has(id)));
    const now = this.now();
    for (const id of [...this.presentedAt.keys()]) {
      if (!shown.has(id)) this.presentedAt.delete(id);
    }
    for (const id of shown) {
      if (!this.presentedAt.has(id)) this.presentedAt.set(id, now);
    }
  }

  /** The conversation a surface is showing, resolved only when `conversationId` is that one. */
  runtimeForAction(surface, conversationId, { unsent = false } = {}) {
    const mismatch = this.shownConversation(surface) !== conversationId || this.runtime.conversation.id !== conversationId;
    if (mismatch) throw unsent ? unsentError(NOT_ON_SCREEN) : new Error(NOT_ON_SCREEN);
    return this.runtime;
  }

  sendPromptTo(surface, conversationId, text) {
    const runtime = this.runtimeForAction(surface, conversationId, { unsent: true });
    if (surface === "panel" && this.viewing) {
      throw unsentError(`${SAVED_READ_ONLY} Go back to the current chat or start a new one to send a message.`);
    }
    // `sendPrompt` reads `this.runtime`, which the check above just proved is this conversation.
    return this.sendPrompt(text);
  }

  cancelTo(surface, conversationId) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    const runtime = this.runtimeForAction(surface, conversationId);
    runtime.cancel();
    this.publish();
    return this.snapshot();
  }

  removeQueuedTo(surface, conversationId, id) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    const runtime = this.runtimeForAction(surface, conversationId);
    runtime.removeQueuedMessage(id);
    this.publish();
    return this.snapshot();
  }

  /**
   * End the shown conversation's exact runtime instance (architecture §5.5). A stale session id
   * or a confirmation that did not mention a running turn never stops anything.
   */
  async endSession({ conversationId, sessionId, stopRunning }) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    const runtime = this.runtimeForAction("panel", conversationId);
    if ((!runtime.adapter && runtime.sessions.length === 0) || sessionId !== runtime.runtimeId) {
      throw new Error(NOT_ON_SCREEN);
    }
    const running = runtime.phase === "working"
      || runtime.phase === "stalled"
      || runtime.lifecycle === "connecting"
      || runtime.lifecycle === "restoring"
      || runtime.lifecycle === "starting"
      || Boolean(runtime.adapter?.busy)
      || Boolean(runtime.adapter?.sessionReservation)
      || Boolean(runtime.sessionInit);
    if (running && stopRunning !== true) throw new Error(NOT_ON_SCREEN);
    runtime.lifecycle = "ending";
    if (running) {
      try {
        if (runtime.activeSession()) runtime.cancel();
        else runtime.adapter?.cancel("");
      } catch {
        // The process may already be gone. Disposal still runs.
      }
      const deadline = Date.now() + 5_000;
      while (runtime.turnInFlight() && Date.now() < deadline) {
        await new Promise((resolveWait) => {
          setTimeout(resolveWait, 20);
        });
      }
    }
    const settled = !runtime.turnInFlight();
    if (!settled) runtime.markInterrupted();
    if (runtime.conversation.status === "active") {
      runtime.conversation.status = settled ? "ended" : "interrupted";
      runtime.touch();
    }
    runtime.endConversation();
    for (const session of runtime.sessions) session.active = false;
    await this.manager.release(runtime);
    this.disconnectedRuntimes = this.disconnectedRuntimes.filter((candidate) => candidate !== runtime);
    this.publish();
    return this.snapshot();
  }

  /**
   * The person answered a card in the panel (Issue #19). The main process has already checked
   * that the panel sent it; `focused` says whether the panel is visible and focused right now and
   * `focusedSince` when it last became so. A request is answered only when it is still waiting,
   * belongs to the conversation the panel shows (never a saved one being viewed), and, for Allow
   * once, the panel is focused, the card and the focus have both existed for `APPROVAL_ARM_MS`,
   * and the fingerprint matches. Repeating an answer, or answering one that expired, changes
   * nothing. Returns `{ ok, snapshot, error? }`.
   */
  answerPermission({ conversationId, requestId, decision, fingerprint }, { focused = false, focusedSince = Number.NaN } = {}) {
    const refuse = (error) => ({ ok: false, error, snapshot: this.snapshot() });
    if (this.closed) return refuse("DeskPet is shutting down.");
    const runtime = this.runtime;
    const approval = runtime.findApproval(requestId);
    if (!approval) return refuse("This request is no longer waiting.");
    if (approval.conversationId !== conversationId || approval.conversationId !== runtime.conversation.id
      || this.shownConversation("panel") !== conversationId) {
      return refuse("This request belongs to another conversation.");
    }
    if (decision === "allow") {
      const now = this.now();
      if (focused !== true) return refuse("Bring the panel forward to allow this.");
      const presented = this.presentedAt.get(requestId);
      // C1–C4: the latest of these epochs must be APPROVAL_ARM_MS ago. No renderer clock is read.
      if (this.panelShownAt == null || presented == null) {
        return refuse("Allow once isn't ready yet. Try again in a moment.");
      }
      const armedAt = Math.max(approval.createdAt, this.panelShownAt, Number(focusedSince), presented);
      if (!(now - armedAt >= APPROVAL_ARM_MS)) {
        return refuse("Allow once isn't ready yet. Try again in a moment.");
      }
    }
    const adapter = approval.adapter;
    const result = adapter && !adapter.disposed
      ? adapter.answerPermission({ requestId, decision, fingerprint })
      : { ok: false, reason: "closed" };
    if (result.reason === "unknown" || result.reason === "closed") {
      // The adapter no longer has it: it was answered elsewhere, or its process is gone.
      runtime.forgetApproval(requestId);
      this.publish();
      return refuse("This request is no longer waiting.");
    }
    this.publish();
    const allowed = decision === "allow" && result.decision === "allow-once";
    if (decision === "allow" && !allowed) {
      return refuse(result.reason === "changed"
        ? "The request changed after it was shown, so DeskPet denied it."
        : "This request could not be allowed. Nothing was run.");
    }
    return { ok: true, snapshot: this.snapshot() };
  }

  /**
   * The conversation a surface is really showing, or null when it shows none. The panel shows
   * the saved conversation it is viewing, else the active one, and only while it is open. The
   * Quick Bubble always shows the active conversation, and only while it is open. Whether the
   * window is focused and visible is checked by the main process before this is asked.
   */
  shownConversation(surface) {
    if (surface === "panel") return this.panelOpen ? (this.viewing?.id ?? this.runtime.conversation.id) : null;
    if (surface === "quick") return this.quickBubbleOpen && !this.petHidden ? this.runtime.conversation.id : null;
    return null;
  }

  /**
   * A focused surface reports that the end of these replies is on screen (Issue #26). Only
   * replies of the conversation that surface shows right now are cleared; anything else in the
   * report is ignored, so a late report after switching conversations, closing the panel, or a
   * background window can never mark a reply read. Repeating a report changes nothing.
   * Reports are passive, so a failed save is shown as the usual storage notice, not thrown.
   */
  async acknowledgeSeen(surface, conversationId, messageIds) {
    if (this.closed) return this.snapshot();
    if (this.shownConversation(surface) !== conversationId) return this.snapshot();
    if (conversationId === this.runtime.conversation.id) {
      try {
        await this.runtime.commitActiveRead(messageIds);
      } catch {
        // Still unread on disk, so it stays unread here. The store raised the save notice.
      }
      return this.snapshot();
    }
    const viewing = this.viewing;
    if (!this.store || viewing?.id !== conversationId) return this.snapshot();
    const unread = new Set(viewing.unreadMessageIds ?? []);
    const seen = messageIds.filter((id) => unread.has(id));
    if (seen.length === 0) return this.snapshot();
    try {
      await this.trackHistoryWrite(conversationId, this.store.markRead(conversationId, seen));
      this.applyStoredRead(conversationId, seen);
    } catch {
      // Still unread on disk, so it stays unread here. The store raised the save notice. Nothing
      // a page shows changed, so nothing is published: a page re-checks on its own triggers.
      return this.snapshot();
    }
    if (!this.closed) this.publish();
    return this.snapshot();
  }

  /** The person's explicit "Mark as read" for one conversation. */
  async markConversationRead(id) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    if (id === this.runtime.conversation.id) {
      await this.runtime.commitActiveRead([...this.runtime.unread]);
      return this.snapshot();
    }
    const background = this.trackedRuntimes().find((candidate) => !candidate.retired && candidate.conversation.id === id);
    if (background) {
      await background.commitActiveRead([...background.unread]);
      this.applyStoredRead(id, null);
      this.publish();
      return this.snapshot();
    }
    if (!this.store?.has(id)) throw new Error("That conversation is no longer in History.");
    await this.trackHistoryWrite(id, this.store.markRead(id, null));
    this.applyStoredRead(id, null);
    this.publish();
    return this.snapshot();
  }

  /** The person's explicit "Mark all as read". A conversation that fails to save stays unread. */
  async markAllRead() {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    let failed = false;
    try {
      await this.runtime.commitActiveRead([...this.runtime.unread]);
    } catch {
      failed = true;
    }
    for (const row of this.unreadSummary().conversations) {
      if (row.current) continue;
      try {
        const background = this.trackedRuntimes().find((candidate) => !candidate.retired && candidate.conversation.id === row.id);
        if (background) await background.commitActiveRead([...background.unread]);
        else await this.trackHistoryWrite(row.id, this.store.markRead(row.id, null));
        this.applyStoredRead(row.id, null);
      } catch {
        failed = true;
      }
    }
    this.publish();
    if (failed) throw new Error("DeskPet could not mark every reply as read.");
    return this.snapshot();
  }

  /**
   * Remember an in-flight History write (mark-read / rename) so Continue can wait before promoting.
   * Chains with any prior pending write for the same id. Callers still see the real outcome via `await run`.
   */
  trackHistoryWrite(id, run) {
    const previous = this.historyWritePending.get(id) ?? Promise.resolve();
    const settled = previous
      .catch(() => undefined)
      .then(() => Promise.resolve(run).then(() => undefined, () => undefined));
    this.historyWritePending.set(id, settled);
    settled.finally(() => {
      if (this.historyWritePending.get(id) === settled) this.historyWritePending.delete(id);
    });
    return run;
  }

  /**
   * Wait for in-flight History writes for `id` before Continue promotes.
   * When `token` is set, abandon (or a bound deadline) interrupts the wait so the lifecycle lock
   * cannot be held indefinitely after the user navigates away from a stalled mark-read/rename.
   */
  async awaitHistoryWrites(id, { token = null, ms = this.shutdownWaitMs } = {}) {
    const pending = this.historyWritePending.get(id);
    if (!pending) return;
    if (token == null) {
      await pending;
      return;
    }
    let timer = null;
    const abandon = this.whenResumeAbandoned(token);
    try {
      const deadline = new Promise((resolveLate) => {
        timer = setTimeout(resolveLate, ms);
        timer.unref?.();
      });
      const outcome = await Promise.race([
        pending.then(() => "done"),
        abandon.promise.then(() => "abandoned"),
        deadline.then(() => "timeout"),
      ]);
      if (outcome === "done" && token === this.resumeToken && !this.closed) return;
      throw new Error("Cursor session resume was cancelled.");
    } finally {
      clearTimeout(timer);
      abandon.dispose();
    }
  }

  /** Wait, at most `ms`, for History mark-read / rename writes. Never rejects; Quit must not hang. */
  async settleHistoryWrites(ms) {
    const inFlight = [...this.historyWritePending.values()];
    if (inFlight.length === 0) return;
    let timer = null;
    const late = new Promise((resolveLate) => {
      timer = setTimeout(resolveLate, ms);
      timer.unref?.();
    });
    await Promise.race([Promise.all(inFlight), late]);
    clearTimeout(timer);
  }

  applyStoredRead(id, messageIds) {
    // A background runtime keeps its own unread set. Clearing only the focused one would let
    // its next save put the reply back (architecture §14).
    for (const runtime of this.trackedRuntimes()) {
      if (!runtime.retired && runtime.conversation.id === id) runtime.applyStoredRead(messageIds);
    }
    if (this.viewing?.id !== id) return;
    const drop = messageIds ? new Set(messageIds) : null;
    const remaining = drop ? (this.viewing.unreadMessageIds ?? []).filter((messageId) => !drop.has(messageId)) : [];
    const { unreadMessageIds: _old, ...rest } = this.viewing;
    this.viewing = remaining.length ? { ...rest, unreadMessageIds: remaining } : rest;
  }

  /**
   * Open the panel on the newest conversation with an unread reply: the tray's route to it,
   * even while Dinosaurio is hidden. `elsewhere` (the Quick Bubble's "Open") skips the active
   * conversation, which the bubble itself shows. Opening reads nothing by itself: the reply is
   * read once the focused panel actually shows it.
   */
  async openUnread({ elsewhere = false } = {}) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    const target = this.unreadSummary().conversations.find((row) => !elsewhere || !row.current) ?? null;
    if (target) await this.selectConversation(target.current ? null : target.id);
    return this.setPanelOpen(true);
  }

  /** Remove only a pending queued message; a drained/started turn cannot be unsent. */
  removeQueuedMessage(id) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    this.runtime.removeQueuedMessage(id);
    this.publish();
    return this.snapshot();
  }

  noteSaveFailed() {
    // Publish only when the notice appears: a write that keeps failing changes nothing a page
    // shows, and a publish would make pages re-check and retry for no reason (Issue #26).
    if (this.saveNotice === SAVE_FAILED) return;
    this.saveNotice = SAVE_FAILED;
    this.publish();
  }

  noteSaveOk() {
    if (!this.saveNotice) return;
    this.saveNotice = null;
    this.publish();
  }

  assertConversationIdle({ allowOwnResume = false } = {}) {
    if (!allowOwnResume && (this.resumeInit || this.resume?.state === "resuming")) {
      throw new Error(RESUME_IN_PROGRESS);
    }
    if (this.sessionInit || (!allowOwnResume && this.runtime.adapter?.sessionReservation)) {
      throw new Error("Cursor is still starting this conversation. Try again in a moment.");
    }
    if (this.runtime.busy()) {
      throw new Error("Wait for the reply to finish, or cancel it, before starting a new conversation.");
    }
  }

  cancel() {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    this.runtime.cancel();
    this.publish();
    return this.snapshot();
  }

  /**
   * Quit: write the active conversation first (interrupted when a turn was
   * still running or queued), stop every Cursor process DeskPet started, then
   * wait briefly for the write.
   */
  async shutdown() {
    if (this.closed) return this.snapshot();
    this.closed = true;
    this.abandonResume("shutdown");
    this.quickBubbleOpen = false;
    this.clearSpeechPreview();
    const runtimes = this.trackedRuntimes();
    for (const runtime of runtimes) {
      if (runtime.conversation.status === "active") {
        const interrupted = runtime.turnInFlight();
        if (interrupted) runtime.markInterrupted();
        runtime.conversation.status = interrupted ? "interrupted" : "ended";
        runtime.touch();
      }
    }
    // A read still being confirmed decides the last copy, so wait for it (bounded, like the
    // writes below): one that lands is saved read, one that fails stays unread. Writing the last
    // copy first would let it overwrite a read that succeeded a moment later (Codex review on #45).
    // History mark-read / rename are bounded the same way so a stalled disk write cannot hang Quit.
    for (const runtime of runtimes) await runtime.settleReads(this.shutdownWaitMs);
    await this.settleHistoryWrites(this.shutdownWaitMs);
    // A request still waiting is answered before the last copy is written, so it records why.
    for (const runtime of runtimes) {
      runtime.denyApprovals("closed");
      // Anything still unconfirmed after that is not promised: it is saved as unread.
      runtime.saveActive(true, { settledOnly: true });
    }
    // Every process DeskPet started: this conversation's, a restore in flight, a status probe.
    // One whose exit could not be confirmed stays tracked; it is logged, never reported stopped.
    const { unresolved } = await this.manager.disposeAll();
    if (unresolved > 0) {
      try {
        this.log(`Cursor shutdown: ${unresolved} process(es) did not confirm exit.`);
      } catch {
        // Logging must never change what happens next.
      }
    }
    for (const runtime of runtimes) {
      for (const session of runtime.sessions) session.active = false;
    }
    // Let pending writes (History, and the first-run preference saved when the first
    // conversation started) reach the disk, for a bounded time so Quit never hangs.
    const writes = [this.firstRunWrite];
    if (this.store) writes.push(Promise.resolve().then(() => this.store.close()).catch(() => {}));
    let timer = null;
    const late = new Promise((resolveLate) => {
      timer = setTimeout(resolveLate, this.shutdownWaitMs);
      timer.unref?.();
    });
    await Promise.race([Promise.all(writes), late]).catch(() => {});
    clearTimeout(timer);
    this.publish();
    return this.snapshot();
  }

  clearSpeechPreview() {
    if (this.previewTimer) {
      clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    this.speechPreview = null;
  }

  armSpeechPreview(message, runtime = this.runtime) {
    if (runtime && runtime !== this.runtime) return;
    this.clearSpeechPreview();
    if (this.panelOpen || this.quickBubbleOpen || this.petHidden || this.desktopPreviews !== true) return;
    const text = speechPreviewText(message?.content);
    if (!text) return;
    this.speechPreview = { messageId: message.id, text, conversationId: runtime?.conversation?.id ?? null };
    if (!(this.previewMs > 0)) return;
    this.previewTimer = setTimeout(() => {
      this.previewTimer = null;
      this.speechPreview = null;
      if (!this.closed) this.publish();
    }, this.previewMs);
    this.previewTimer.unref?.();
  }
}
