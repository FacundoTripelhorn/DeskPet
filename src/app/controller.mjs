import { resolveAgentLaunch } from "../providers/cursor/launch.mjs";
/** @typedef {import("./conversation-runtime.mjs").ConversationRuntime} ConversationRuntime */
import { AuthReason, notSignedIn } from "./auth-status.mjs";
import { CapacityRefusal } from "./capacity-refusal.mjs";
import { SHUTTING_DOWN } from "./controller-messages.mjs";
import {
  assertContextChangeAllowed, contextDirectory, directoryForNewConversation, setProjectDirectory, switchContext, useGeneralChat,
} from "./controller-context.mjs";
import { createSession, sendPrompt, startSession } from "./controller-start.mjs";
import { acknowledgeSeen, awaitHistoryWrites, markAllRead, markConversationRead, settleHistoryWrites, trackHistoryWrite } from "./controller-reads.mjs";
import { actOnShown, dismissFailedStart, endSession, runtimeForAction, sendPromptTo } from "./controller-actions.mjs";
import { answerPermission, reportApprovalsPresented, reviewApprovals } from "./controller-approvals.mjs";
import { applyAuth, connectionFailure, noteFailure, readCli, refreshStatus } from "./controller-status.mjs";
import { contextDirectoryFor, createAdapter, createRuntime, focusDraft, focusTarget, trackedRuntimes } from "./controller-runtimes.mjs";
import { shutdown } from "./controller-shutdown.mjs";
import { dismissFirstRunHelp, loadFirstRun, markHelpSeen } from "./controller-first-run.mjs";
import {
  armSpeechPreview, assertQuickBubbleOpen, clearSpeechPreview, movePet, notePetOrigin, openUnread, setPanelOpen, setPetHidden, showFocusedConversation,
  setQuickBubbleOpen,
} from "./controller-surfaces.mjs";
import { closeViewing, deleteConversation, readHistoryOnce, renameConversation, selectConversation, watchSaves } from "./controller-history.mjs";
import { abandonResume, continueConversation } from "./controller-continue.mjs";
import { selectedConversationId, snapshot, unreadSummary } from "./controller-snapshot.mjs";
import { FailedStarts } from "./failed-starts.mjs";
import { liveRows as projectLiveRows } from "./live-rows.mjs";
import { StartAttempts } from "./start-attempts.mjs";
import { SessionManager } from "./session-manager.mjs";
import { asApp } from "./manager-views.mjs";
import { Surface } from "./surface.mjs";

export { DIAGNOSTIC, PERMISSION_REJECTION_EXPLANATION, permissionExplanation } from "./conversation-runtime.mjs";
export * from "./controller-messages.mjs";

/**
 * Allow once counts only after the card has existed, and the panel has been focused, this long
 *, so a click or key meant for something else cannot approve a card that just
 * appeared or a panel that was just brought forward. Deny is never delayed.
 */
export { APPROVAL_ARM_MS } from "./controller-approvals.mjs";

import { STORE_CLOSE_MS } from "./controller-options.mjs";
import { createPrefs, loadSettings, updateSettings } from "./controller-settings.mjs";
import { changeShortcut, setShortcutRecording } from "./controller-shortcuts.mjs";

/**
 * @typedef {import("./controller-options.mjs").ControllerOptions} ControllerOptions
 * @typedef {import("./auth-status.mjs").AuthStatus} AuthStatus
 * @typedef {{ messageId: string, text: string, conversationId: string | null }} SpeechPreview
 */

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
  /** Failed starts, kept for a retry, and each start's folder once it took a slot (not when refused). */
  failedStarts = new FailedStarts();
  startAttempts = new StartAttempts();
  capacityRefusal = new CapacityRefusal();
  closed = false;
  listeners = new Set();
  /**
   * The draft's folder. `null` is General chat. A live conversation does not read or write this:
   * its folder is `conversation.context`, recorded when the session starts or is restored.
   * Only an explicit context switch, a pre-session pick, or New conversation (which adopts the
   * conversation that was on screen) changes it. Focusing another runtime does not.
   */
  /** @type {string | null} */
  projectDirectory = null;
  /** In-flight History writes (mark-read / rename) that Continue must wait on before promote. */
  historyWritePending = new Map();
  /** Wake callbacks for Continue waits that must unblock when `abandonResume` runs. */
  resumeWaiters = new Set();
  /** @type {SpeechPreview | null} */
  speechPreview = null;
  /** The latest first-run write, so shutdown can wait for it. Never rejects. */
  firstRunWrite = Promise.resolve();
  helpDismissed = true;
  /** @type {ReturnType<typeof setTimeout> | null} */
  previewTimer = null;
  panelOpen = false;
  /** Quick Bubble visibility. UI state only: it never starts or stops Cursor. */
  quickBubbleOpen = false;
  petHidden = false;
  /** @type {{ x: number, y: number } | null} */
  petPosition = null;
  /** @type {import("./auth-status.mjs").AuthStatus} */
  auth = { checked: false, authenticated: false, method: null, reasonCode: null, reason: null };
  /**
   * Every handshake (status probe, session start, restore) takes the next `authSeq` when it
   * starts; its login result is applied only if it is newer than `authApplied`, so a slow
   * probe cannot overwrite what a newer handshake reported (`docs/design.md`, "Sessions").
   */
  authSeq = 0;
  authApplied = 0;
  /** @type {import("./conversation-record.mjs").Conversation | null} */
  viewing = null;
  viewToken = 0;
  /**
   * Allow-once arming (`docs/design.md`, "Approvals"). Every timestamp is this clock. `panelShownAt` is when
   * the panel began showing the current focused conversation. `presentedAt` is when main received
   * the panel's report that that specific card is on screen. The renderer never sends a time.
   */
  /** @type {number | null} */
  panelShownAt = null;
  presentedAt = new Map();
  /** Disconnected runtimes kept in `live[]` until the person opens them. They hold no slot. @type {ConversationRuntime[]} */
  disconnectedRuntimes = [];
  /** Coalesced publishes for background transcripts (at most one a second). */
  backgroundTimers = new Map();
  /**
   * In-flight or failed Continue in Cursor for a saved conversation.
   * `token` invalidates abandoned resumes when History selection changes.
   */
  /** @type {import("./resume-availability.mjs").ResumeProgress | null} */
  resume = null;
  resumeToken = 0;
  /** @type {Promise<unknown> | null} */
  resumeInit = null;
  /** The runtime an unpromoted Continue is restoring into; never shown until promoted. @type {ConversationRuntime | null} */
  restoreRuntime = null;
  /** @type {Promise<void> | null} */
  historyLoading = null;
  /** @type {string | null} */
  historyNotice = null;
  /** @type {string | null} */
  saveNotice = null;

  /** @param {ControllerOptions} [options] */
  constructor(options = {}) {
    this.resolveLaunch = options.resolveLaunch ?? resolveAgentLaunch;
    this.spawnImpl = options.spawnImpl;
    this.timeoutMs = options.timeoutMs;
    /** Absolute path, or a function returning one, for conversations without a project. */
    this.generalChatDirectory = options.generalChatDirectory ?? null;
    this.prefs = createPrefs(options); // Preferences, their store and the theme hook (controller-settings.mjs).
    /**
     * Optional first-run help. It stays hidden until a stored preference says it is
     * still wanted, so a missing store or a failed load never shows help by surprise.
     */
    this.firstRunStore = options.firstRunStore ?? null;
    /** @type {number} */
    this.shutdownWaitMs = typeof options.shutdownWaitMs === "number" && Number.isFinite(options.shutdownWaitMs) ? options.shutdownWaitMs : STORE_CLOSE_MS;
    /** Main-process log for failure kinds and codes only; never message text. */
    this.log = typeof options.log === "function" ? options.log : () => {};
    this.now = typeof options.now === "function" ? options.now : Date.now;
    this.permissionTimeoutMs = options.permissionTimeoutMs;
    this.permissionTimers = options.permissionTimers ?? null;
    this.cli = this.readCli();
    /** @type {import("./conversation-store.mjs").ConversationStore | null} */
    this.store = options.conversationStore ?? null;
    this.historyLoaded = !this.store;
    watchSaves(this);
    /**
     * Records every Cursor process in a ledger, starts it through the lifetime guard,
     * and sweeps survivors of an earlier run before anything can spawn, check or restore.
     */
    this.processOwnership = options.processOwnership ?? null;
    // The session limit is `MAX_LIVE_SESSIONS`: not an option, and never an env flag.
    this.manager = new SessionManager({
      createAdapter: (cwd) => this.createAdapter(cwd),
      recovery: this.processOwnership,
    });
    this.runtime = this.createRuntime();
    /** The empty conversation New conversation returns to. No process until its first message. */
    this.draft = this.runtime;
  }

  /** The focused runtime's in-flight setup. */
  get sessionInit() {
    return this.runtime?.sessionInit ?? null;
  }

  /** @param {string} cwd */
  createAdapter(cwd) { return createAdapter(this, cwd); }

  /** A new conversation runtime (controller-runtimes.mjs). @param {import("./runtime-records.mjs").LiveConversation | null} [conversation] */
  createRuntime(conversation = null) { return createRuntime(this, conversation); }

  /** Runtimes that can still show a transcript, a request, or an unread reply. */
  trackedRuntimes() { return trackedRuntimes(this); }

  /** Stamp or clear the "panel is showing this conversation" epoch (`docs/design.md`, "Approvals"). */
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
   * The setup stage the panel shows: the focused runtime's own, so one still starting in the
   * background never marks another.
   */
  shownSetup() {
    return this.runtime?.setup ?? null;
  }

  /** @param {string} id */
  focusTarget(id) { return focusTarget(this, id); }

  focusDraft() { focusDraft(this); }

  /** @param {ConversationRuntime} runtime */
  contextDirectoryFor(runtime) { return contextDirectoryFor(this, runtime); }

  liveRows() {
    const runtimes = [...this.manager.runtimes.values()].map(asApp);
    const failed = this.failedStarts.entries().map(({ runtime, context }) => ({ runtime: asApp(runtime), context }));
    return projectLiveRows([...runtimes, ...this.disconnectedRuntimes], this.runtime, failed);
  }

  /** @param {(snapshot: ReturnType<DeskPetController["snapshot"]>) => void} listener */
  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Folder for the next empty draft (controller-context.mjs). */
  directoryForNewConversation() {
    return directoryForNewConversation(this);
  }

  snapshot() {
    return snapshot(this);
  }

  /** Every conversation with unread replies (controller-snapshot.mjs). */
  unreadSummary() {
    return unreadSummary(this);
  }

  selectedConversationId() {
    return selectedConversationId(this);
  }

  /** Whether the Cursor CLI can be launched (controller-status.mjs). */
  readCli() { return readCli(this); }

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

  /** @param {unknown} open */
  setPanelOpen(open) { return setPanelOpen(this, open); }

  /** Show or hide the Quick Bubble (controller-surfaces.mjs). @param {unknown} open */
  setQuickBubbleOpen(open) { return setQuickBubbleOpen(this, open); }

  assertQuickBubbleOpen() { assertQuickBubbleOpen(this); }
  /** Apply and save a validated settings change (controller-settings.mjs). @param {unknown} patch */
  updateSettings(patch) { return updateSettings(this, patch); }
  /** Change, turn off or reset one global shortcut (controller-shortcuts.mjs). @param {unknown} request */
  changeShortcut(request) { return changeShortcut(this, request); }
  /** Hold the global shortcuts off while the panel records a chord. @param {unknown} request */
  setShortcutRecording(request) { return setShortcutRecording(this, request); }

  /** @param {unknown} hidden */
  setPetHidden(hidden) { return setPetHidden(this, hidden); }

  /** @param {unknown} position */
  movePet(position) { return movePet(this, position); }

  /** @param {unknown} position */
  notePetOrigin(position) { return notePetOrigin(this, position); }

  /** A conversation keeps its context once it has, or is getting, a Cursor session. */
  conversationStarted() { return this.runtime.conversationStarted() || Boolean(this.sessionInit); }

  assertContextChangeAllowed() { assertContextChangeAllowed(this); }

  /** @param {unknown} directory */
  setProjectDirectory(directory) { return setProjectDirectory(this, directory); }

  useGeneralChat() { return useGeneralChat(this); }

  /** @param {unknown} directory */
  switchContext(directory) { return switchContext(this, directory); }

  contextDirectory() { return contextDirectory(this); }

  /** @param {number} seq @param {import("./auth-status.mjs").AuthStatus} auth */
  applyAuth(seq, auth) { return applyAuth(this, seq, auth); }

  /**
   * Start the startup sweep of an earlier run's Cursor processes. Lifecycle steps and
   * status checks wait for it whether or not this was called; main calls it as early as it can.
   */
  startProcessRecovery() {
    return this.manager.ensureRecovery();
  }

  /** A login state known right now, without a handshake (CLI missing). @param {AuthStatus} auth */
  setAuthNow(auth) {
    this.applyAuth(++this.authSeq, auth);
  }

  cliMissingAuth() { return notSignedIn(AuthReason.CLI_MISSING, this.cli.detail); }

  /** "Check again" (controller-status.mjs). */
  refreshStatus() { return refreshStatus(this); }

  /** Log a failure's kind and code, never its message. @param {string} operation @param {unknown} error */
  noteFailure(operation, error) { noteFailure(this, operation, error); }

  /** Cursor could not be reached: a status problem. @param {unknown} error */
  connectionFailure(error) { return connectionFailure(this, error); }

  loadFirstRun() { return loadFirstRun(this); }
  loadSettings() { return loadSettings(this); }

  markHelpSeen() { return markHelpSeen(this); }
  dismissFirstRunHelp() { return dismissFirstRunHelp(this); }

  /** Open the conversation's Cursor session without sending a message. */
  createSession() { return createSession(this); }

  /** @param {ConversationRuntime} [runtime] */
  startSession(runtime = this.runtime) { return startSession(this, runtime); }

  /** @param {unknown} text */
  sendPrompt(text) { return sendPrompt(this, text); }

  /**
   * @param {ConversationRuntime} runtime
   * @param {import("./runtime-records.mjs").RuntimeSession} session
   * @param {string} text
   * @param {import("./runtime-messages.mjs").LiveMessage | null} pending
   */
  async submitPrompt(runtime, session, text, pending) {
    await runtime.submitPrompt(session, text, pending);
    return this.snapshot();
  }

  /**
   * Focus a draft in the context of the conversation that was on screen, so the next message
   * starts a new session with a new id. Presentation only: nothing live is cancelled, ended or
   * forgotten, even during a reply (`docs/design.md`, "Focus and the snapshot"). An empty draft is reused, so
   * repeated clicks add no records.
   */
  async newConversation() {
    if (this.closed) throw new Error(SHUTTING_DOWN);
    this.abandonResume("new conversation");
    const directory = this.directoryForNewConversation();
    this.focusDraft();
    this.projectDirectory = directory;
    if (this.viewing) this.closeViewing();
    this.publish();
    return this.snapshot();
  }

  /** Load History once (controller-history.mjs). No Cursor process is started. */
  async loadHistory() {
    if (this.store) await readHistoryOnce(this);
    return this.snapshot();
  }

  /** @param {string | null} id a saved or live conversation, or `null` for the focused one */
  selectConversation(id) { return selectConversation(this, id); }

  closeViewing() { closeViewing(this); }

  /** Drop a pending Continue so History selection can move on (controller-continue.mjs). */
  abandonResume(_reason = "") {
    abandonResume(this);
  }

  /** Continue a saved conversation in Cursor with `session/load` (controller-continue.mjs). @param {string} id */
  continueConversation(id) {
    return continueConversation(this, id);
  }

  /** @param {string} id @param {string} title */
  renameConversation(id, title) { return renameConversation(this, id, title); }

  /** @param {string} id */
  deleteConversation(id) { return deleteConversation(this, id); }

  /** Show the panel on the conversation whose request waits (controller-approvals.mjs). */
  reviewApprovals() { return reviewApprovals(this); }

  /** @param {{ conversationId: string, requestIds?: string[] | null }} report */
  reportApprovalsPresented(report) { reportApprovalsPresented(this, report); }

  /** @param {string} surface @param {string} conversationId @param {{ unsent?: boolean }} [options] */
  runtimeForAction(surface, conversationId, { unsent = false } = {}) { return runtimeForAction(this, surface, { conversationId, unsent }); }

  /** @param {string} surface @param {string} conversationId @param {unknown} text */
  sendPromptTo(surface, conversationId, text) { return sendPromptTo(this, surface, { conversationId, text }); }

  /** Stop the shown conversation's turn. @param {string} surface @param {string} conversationId */
  cancelTo(surface, conversationId) { return actOnShown(this, surface, { conversationId, change: (runtime) => runtime.cancel() }); }

  /** @param {string} surface @param {string} conversationId @param {string} id */
  removeQueuedTo(surface, conversationId, id) {
    return actOnShown(this, surface, { conversationId, change: (runtime) => runtime.removeQueuedMessage(id) });
  }

  /** End the shown conversation's session (controller-actions.mjs). @param {{ conversationId: string, sessionId: string, stopRunning?: boolean }} request */
  endSession(request) { return endSession(this, request); }

  /** @param {string} conversationId */
  dismissFailedStart(conversationId) { return dismissFailedStart(this, conversationId); }

  /**
   * The person answered a card in the panel (controller-approvals.mjs).
   * @param {import("./controller-approvals.mjs").PermissionReply} reply
   * @param {import("./controller-approvals.mjs").PanelFocus} [focus]
   */
  answerPermission(reply, focus = {}) { return answerPermission(this, reply, focus); }

  /**
   * The conversation a surface is really showing, or null when it shows none. The panel shows
   * the saved conversation it is viewing, else the active one, and only while it is open. The
   * Quick Bubble always shows the active conversation, and only while it is open. Whether the
   * window is focused and visible is checked by the main process before this is asked.
   */
  /** @param {string} surface @returns {string | null} */
  shownConversation(surface) {
    if (surface === Surface.PANEL) return this.panelOpen ? (this.viewing?.id ?? this.runtime.conversation.id) : null;
    if (surface === Surface.QUICK) return this.quickBubbleOpen && !this.petHidden ? this.runtime.conversation.id : null;
    return null;
  }

  /** A focused surface reports these replies seen (controller-reads.mjs). @param {string} surface @param {string} conversationId @param {string[]} messageIds */
  acknowledgeSeen(surface, conversationId, messageIds) { return acknowledgeSeen(this, surface, { conversationId, messageIds }); }

  /** @param {string} id */
  markConversationRead(id) { return markConversationRead(this, id); }

  markAllRead() { return markAllRead(this); }

  /** @template T @param {string} id @param {Promise<T>} run */
  trackHistoryWrite(id, run) { return trackHistoryWrite(this, id, run); }

  /** @param {string} id @param {{ token?: number | null, ms?: number }} [options] */
  awaitHistoryWrites(id, options) { return awaitHistoryWrites(this, id, options); }

  /** @param {number} ms */
  settleHistoryWrites(ms) { return settleHistoryWrites(this, ms); }

  /** @param {{ elsewhere?: boolean }} [options] */
  openUnread(options) { return openUnread(this, options); }

  showFocusedConversation() { return showFocusedConversation(this); }

  /** Remove only a pending queued message; a drained/started turn cannot be unsent. @param {string} id */
  removeQueuedMessage(id) {
    if (this.closed) throw new Error(SHUTTING_DOWN);
    this.runtime.removeQueuedMessage(id);
    this.publish();
    return this.snapshot();
  }

  cancel() {
    if (this.closed) throw new Error(SHUTTING_DOWN);
    this.runtime.cancel();
    this.publish();
    return this.snapshot();
  }

  /** Quit (controller-shutdown.mjs). */
  shutdown() { return shutdown(this); }

  clearSpeechPreview() { clearSpeechPreview(this); }

  /** @param {{ id: string, content?: unknown } | null | undefined} message @param {ConversationRuntime | null} [runtime] */
  armSpeechPreview(message, runtime = this.runtime) { armSpeechPreview(this, message, runtime); }
}
