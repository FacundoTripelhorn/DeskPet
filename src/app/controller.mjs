import { randomUUID } from "node:crypto";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { CursorAdapter } from "../providers/cursor/adapter.mjs";
import { resolveAgentLaunch } from "../providers/cursor/launch.mjs";
import { TurnQueue } from "../session/turn-queue.mjs";
import { CONVERSATION_VERSION, DEFAULT_TITLE, MAX_UNREAD, isReadableReply, titleFromText } from "./conversation-record.mjs";
import { contextLabel, ensureGeneralChatDirectory } from "./general-chat.mjs";
import { visibleCharacters } from "./hidden-characters.mjs";
import { activityLabel, speechPreviewText } from "./messages.mjs";
import { panelPhaseForEvent, petAnimationForEvent } from "./pet-state.mjs";
import { redactTranscript, sanitizeUserText, streamingAssistantText, userInstructionText } from "./text.mjs";
import { validateDirectory, validateMove } from "./validate.mjs";

const MAX_MESSAGE = 100_000;
/** Live panel window only. The store keeps the complete transcript. */
const MAX_MESSAGES = 80;
const MAX_TOOLS = 40;
const MAX_PERMISSIONS = 8;
/**
 * Allow once counts only after the card has existed, and the panel has been focused, this long
 * (Issue #19), so a click or key meant for something else cannot approve a card that just
 * appeared or a panel that was just brought forward. Deny is never delayed.
 */
export const APPROVAL_ARM_MS = 1_000;
/** A command longer than this is shortened in step titles and desktop hints, never on the card. */
const MAX_STEP_COMMAND = 160;

/**
 * Step and permission titles come from Cursor. Hidden characters (a bidi override, a zero-width
 * space) are written as visible ⟨U+XXXX⟩ markers first, so a title cannot read differently from
 * what it names (Issue #19), then the usual redaction and single-line clean-up apply.
 */
function stepText(value) {
  return sanitizeUserText(visibleCharacters(value));
}

/** What a decision step says after the command, by the adapter's reason (Issue #19). */
const APPROVAL_OUTCOME = Object.freeze({
  denied: "you said no",
  stopped: "stopped",
  expired: "no answer in 10 min",
  disconnected: "Cursor disconnected",
  hidden: "Dinosaurio was put away",
  changed: "the request changed after it was shown",
  ended: "the reply ended first",
  closed: "DeskPet closed",
});

/** Why a permission was rejected without asking (the automatic path), by reason. */
const AUTOMATIC_OUTCOME = Object.freeze({
  "not-command": "DeskPet only asks about commands",
  unverified: "DeskPet couldn't see exactly what it was",
  "too-long": "too long to show in full",
  "too-many": "too many requests at once",
  "no-options": "Cursor offered no one-time choice",
  "other-session": "it wasn't for this conversation",
});

export const PERMISSION_REJECTION_EXPLANATION =
  "DeskPet rejected this permission. Shell commands, writes, and other tool requests are not approved automatically, and allow-always is never selected. Only a command Cursor describes exactly waits for Allow once or Deny. Some agent reads and searches still run without asking, so the selected folder is not a confinement boundary.";

export function permissionExplanation(decision, reason = "") {
  if (decision === "allow-once") {
    return "You allowed this command once. DeskPet sent Cursor's one-time option; a new request asks again. The selected folder is not a confinement boundary.";
  }
  if (reason && Object.hasOwn(APPROVAL_OUTCOME, reason)) {
    return `DeskPet did not allow this command (${APPROVAL_OUTCOME[reason]}). Nothing is approved automatically, and allow-always is never selected.`;
  }
  if (reason && Object.hasOwn(AUTOMATIC_OUTCOME, reason)) {
    return `DeskPet rejected this without asking: ${AUTOMATIC_OUTCOME[reason]}. Only commands Cursor describes exactly can be allowed once. Some agent reads and searches still run without asking, so the selected folder is not a confinement boundary.`;
  }
  if (decision === "reject") return PERMISSION_REJECTION_EXPLANATION;
  if (decision === "cancelled" || decision === "cancelled-no-reject-option") {
    return "DeskPet cancelled this permission request instead of approving it. Some agent reads and searches can still run without asking, so the selected folder is not a confinement boundary.";
  }
  return "DeskPet did not grant this permission. Nothing is approved automatically, and the selected folder is not a confinement boundary.";
}

/**
 * What the panel says when Cursor, the operating system or the launcher fails.
 * Their own error text never reaches the renderer: it can name files, folders,
 * a user name or an account, and no pattern can reliably remove all of that.
 * Each operation shows one of these fixed messages instead, and the main-process
 * log gets only the kind of failure and a system error code (see `noteFailure`).
 */
export const DIAGNOSTIC = Object.freeze({
  cliLaunch: "Cursor CLI could not be launched.",
  cliCheck: "Cursor CLI could not be checked.",
  unreachable: "Cursor could not be reached.",
  notLoggedIn: "Cursor CLI is not logged in. Run agent login, then check again.",
  terminalLogin: "Cursor needs you to run agent login in a terminal.",
  sessionStart: "Could not start a Cursor conversation.",
  send: "Could not send the message.",
  stalled: "The Cursor turn stalled. The session is still open. Cancel to stop the turn.",
  turnFailed: "The Cursor turn failed.",
  disconnected: "Cursor disconnected.",
});

/** Known ACP stop reasons get a plain explanation; anything else is a generic failure. */
const STOP_REASON_TEXT = Object.freeze({
  max_tokens: "The reply reached Cursor's length limit.",
  max_turn_requests: "Cursor stopped after too many steps in one turn.",
  refusal: "Cursor declined to continue this request.",
});

/** An error that carries text from Cursor or the OS rather than from DeskPet. */
function fromProvider(error) {
  return error?.rpcError === true || error?.transportError === true;
}

function mapAuth(auth) {
  const method = auth?.method === "cursor_login" ? "cursor_login" : null;
  if (auth?.authenticated === true) {
    return { checked: true, authenticated: true, method, reasonCode: null, reason: null };
  }
  const reasonCode = auth?.reason === "terminal-login-required" ? "terminal-login-required" : "not-authenticated";
  const reason = reasonCode === "terminal-login-required" ? DIAGNOSTIC.terminalLogin : DIAGNOSTIC.notLoggedIn;
  return { checked: true, authenticated: false, method, reasonCode, reason };
}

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
 * The conversation the composer talks to. It becomes a saved record once its
 * first message reaches Cursor. A new draft always gets a new id and never
 * carries an earlier provider session id.
 */
function draftConversation() {
  return {
    id: randomUUID(),
    title: null,
    titleSource: "auto",
    createdAt: null,
    updatedAt: null,
    status: null,
    providerSessionId: null,
    context: null,
  };
}

function inFlightMessage(message) {
  return message.status === "streaming" || message.status === "pending" || message.status === "queued";
}

/** The message never reached Cursor, so the renderer may put the draft back. */
function unsentError(message) {
  const error = new Error(message);
  error.unsent = true;
  return error;
}

/**
 * One write-capable Cursor session for the desktop app.
 * `sessions` stays a list so a later milestone can switch sessions.
 * This milestone never opens a second concurrent session.
 * The session is created lazily by the first message of a conversation.
 * The adapter runs in the trusted main process. Closing the panel does not dispose it.
 *
 * Three states stay separate: `conversation` and `messages` are the active
 * conversation (the only one that can talk to Cursor), `viewing` is a saved
 * conversation shown read-only, and the store holds the persisted records.
 */
export class DeskPetController {
  constructor(options = {}) {
    this.resolveLaunch = options.resolveLaunch ?? resolveAgentLaunch;
    this.spawnImpl = options.spawnImpl;
    this.timeoutMs = options.timeoutMs;
    /** Absolute path, or a function returning one, for conversations without a project. */
    this.generalChatDirectory = options.generalChatDirectory ?? null;
    this.sessionInit = null;
    this.setup = null;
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
    this.removedMessageIds = new Set();
    /**
     * Finished replies of the active conversation the person has not seen yet (Issue #26), in
     * arrival order. Saved conversations keep theirs in the store. Only `run_completed` adds an
     * id; only a real view on a focused surface, or an explicit "Mark as read", removes one.
     */
    this.unread = new Set();
    /**
     * Replies the person has read whose saved copy is not confirmed yet, each mapped to a promise
     * that settles when its confirmation (and its bookkeeping) is done. Every copy written from now
     * on leaves them out, so no concurrent save can write them back as unread; they leave `unread`
     * (and the marker) only once the store confirms the file has the read state.
     */
    this.readPending = new Map();
    /** In-flight History writes (mark-read / rename) that Continue must wait on before promote. */
    this.historyWritePending = new Map();
    /** Wake callbacks for Continue waits that must unblock when `abandonResume` runs. */
    this.resumeWaiters = new Set();
    this.assistantRaw = "";
    this.activity = null;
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
    this.tools = [];
    this.permissions = [];
    this.pendingPermission = null;
    /**
     * Requests waiting for the person (Issue #19), oldest first. Each keeps the conversation,
     * the adapter that raised it and the reply it belongs to; only `answerPermission` and the
     * adapter's own settling remove one.
     */
    this.approvals = [];
    this.now = typeof options.now === "function" ? options.now : Date.now;
    this.permissionTimeoutMs = options.permissionTimeoutMs;
    this.permissionTimers = options.permissionTimers ?? null;
    this.queued = 0;
    this.queueNote = null;
    this.error = null;
    this.statusError = false;
    this.panelOpen = false;
    /** Quick Bubble visibility (Issue #17). UI state only: it never starts or stops Cursor. */
    this.quickBubbleOpen = false;
    this.petHidden = false;
    this.petPosition = null;
    this.auth = { checked: false, authenticated: false, method: null, reasonCode: null, reason: null };
    this.cli = this.readCli();
    this.conversation = draftConversation();
    this.viewing = null;
    this.viewToken = 0;
    /**
     * Issue #7 phase 3: in-flight or failed Continue in Cursor for a saved conversation.
     * `token` invalidates abandoned resumes when History selection changes.
     */
    this.resume = null;
    this.resumeToken = 0;
    this.resumeInit = null;
    /**
     * Adapter + token for the Continue attempt that opened/owns the ACP process.
     * Survives `abandonResume()` (which clears UI `resume`) so late load-time events
     * from that process are ignored until dispose or successful promote.
     */
    this.resumeOwner = null;
    this.store = options.conversationStore ?? null;
    this.historyLoaded = !this.store;
    this.historyLoading = null;
    this.historyNotice = null;
    this.saveNotice = null;
    if (this.store) {
      this.store.onWriteError = () => this.noteSaveFailed();
      this.store.onWriteOk = () => this.noteSaveOk();
    }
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
      context: {
        kind: this.projectDirectory ? "project" : "general",
        label: contextLabel(this.projectDirectory),
      },
      setup: this.setup,
      sessions: this.sessions.map((session) => ({ ...session })),
      activeSessionId: active?.deskpetSessionId ?? null,
      phase: this.phase,
      pet: this.pet,
      messages: this.messages.map((message) => ({ ...message, ...(message.steps ? { steps: message.steps.map((step) => ({ ...step })) } : {}) })),
      activity: this.activity,
      speechPreview: this.speechPreview ? { ...this.speechPreview } : null,
      desktopPreviews: this.desktopPreviews === true,
      firstRun: { helpDismissed: this.helpDismissed },
      tools: this.tools.map((tool) => ({ ...tool })),
      permissions: this.permissions.map((item) => ({ ...item })),
      approvals: this.approvalsSnapshot(),
      needsYou: this.needsYouSnapshot(),
      queued: this.queued,
      queueNote: this.queueNote,
      error: this.error,
      errorKind: this.error ? (this.statusError ? "status" : "run") : null,
      panelOpen: this.panelOpen,
      quickBubbleOpen: this.quickBubbleOpen,
      petPosition: this.petPosition ? { ...this.petPosition } : null,
      conversation: {
        id: this.conversation.id,
        title: this.conversation.title,
        status: this.conversationStatus(),
        live: Boolean(active),
        saved: Boolean(this.store?.has(this.conversation.id)),
        unreadMessageIds: [...this.unread],
      },
      viewing: this.viewingSnapshot(),
      selectedConversationId: this.selectedConversationId(),
      history: {
        loaded: this.historyLoaded,
        items: this.historyItems(Boolean(active)),
      },
      unread: this.unreadSummary(),
      storageNotice: this.saveNotice ?? this.historyNotice,
    };
  }

  /**
   * Every conversation with unread replies, newest first, and how many replies that is in all.
   * The active conversation counts from memory; saved ones from the store's list, so nothing
   * here reads a file. Desktop previews have no say: turning them off hides no unread reply.
   */
  unreadSummary() {
    const currentId = this.conversation.id;
    const rows = [];
    for (const summary of this.store?.list() ?? []) {
      if (summary.id === currentId || !((summary.unreadCount ?? 0) > 0)) continue;
      rows.push({ id: summary.id, title: summary.title, count: summary.unreadCount, current: false, at: summary.updatedAt });
    }
    if (this.unread.size > 0) {
      rows.push({
        id: currentId,
        title: this.conversation.title ?? DEFAULT_TITLE,
        count: this.unread.size,
        current: true,
        at: this.conversation.updatedAt ?? 0,
      });
    }
    rows.sort((a, b) => b.at - a.at || (a.current === b.current ? 0 : a.current ? -1 : 1));
    return {
      total: rows.reduce((sum, row) => sum + row.count, 0),
      conversations: rows.map(({ at: _at, ...row }) => row),
    };
  }

  conversationStatus() {
    if (this.sessions.some((session) => session.active)) return "active";
    return this.conversation.status;
  }

  historyItems(live) {
    if (!this.store) return [];
    return this.store.list().map((summary) => {
      const current = summary.id === this.conversation.id;
      return {
        id: summary.id,
        title: summary.title,
        context: { kind: summary.context.kind, label: summary.context.label },
        createdAt: summary.createdAt,
        updatedAt: summary.updatedAt,
        status: current ? (this.conversationStatus() ?? summary.status) : summary.status,
        messageCount: summary.messageCount,
        current,
        live: current && live,
        unread: current ? this.unread.size : (summary.unreadCount ?? 0),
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
    const busy = this.conversationStarted() && this.conversation.id !== record.id
      && (Boolean(this.sessionInit) || this.turnInFlight() || Boolean(this.adapter?.busy) || (this.queue?.pending.length ?? 0) > 0);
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
    return this.store?.has(this.conversation.id) ? this.conversation.id : null;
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
    this.panelOpen = open === true;
    if (this.panelOpen) {
      // The panel and the Quick Bubble show the same conversation, so only one is ever open.
      this.quickBubbleOpen = false;
      this.clearSpeechPreview();
    }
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
      // Nothing on screen can show a waiting request any more, so it is denied (Issue #19).
      this.denyApprovals("hidden");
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
    return this.sessions.length > 0
      || Boolean(this.sessionInit)
      || Boolean(this.adapter?.sessionId)
      || Boolean(this.adapter?.sessionReservation);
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
    if (this.adapter && !this.adapter.disposed && resolve(this.adapter.cwd) !== next) {
      await this.withAdapterLock(() => this.replaceAdapter());
    }
    this.publish();
    return this.snapshot();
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
      const next = await this.withAdapterLock(async () => {
        // A first message is already connecting; it reads login itself.
        if (this.sessionInit) return null;
        if (this.adapter?.sessionId || this.adapter?.busy || this.adapter?.sessionReservation) {
          return mapAuth(this.adapter.auth);
        }
        const adapter = await this.openAdapter(this.contextDirectory());
        return mapAuth(await adapter.recheckAuth());
      });
      if (next) {
        this.auth = next;
        // A check that still finds no login must keep saying so.
        if (next.authenticated) this.clearStatusError();
        else this.noteStatusError(next.reason);
      }
    } catch (error) {
      // Cursor could not be reached, which says nothing about whether you are signed in.
      this.auth = {
        checked: true,
        authenticated: false,
        method: null,
        reasonCode: "connection-failed",
        reason: DIAGNOSTIC.cliCheck,
      };
      this.noteFailure("status check", error);
      this.noteStatusError(this.auth.reason);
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
    this.auth = { checked: true, authenticated: false, method: null, reasonCode: "connection-failed", reason };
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
    if (this.sessions.some((session) => session.active) || this.adapter?.sessionId) {
      throw new Error("One Cursor session is already open.");
    }
    if (this.sessions.length > 0) throw new Error(CONVERSATION_ENDED);
    await this.startSession();
    return this.snapshot();
  }

  /**
   * Every caller during setup shares one pending init, so concurrent first
   * messages, a retry click, or createSession cannot open a second session.
   * Not async on purpose: callers must await the same promise so their
   * continuations run in the order they arrived.
   */
  startSession() {
    if (this.sessionInit) return this.sessionInit;
    const pending = this.initSession().finally(() => {
      if (this.sessionInit === pending) this.sessionInit = null;
    });
    this.sessionInit = pending;
    return pending;
  }

  async initSession() {
    this.setup = "connecting";
    this.publish();
    try {
      const cwd = this.contextDirectory();
      this.cli = this.readCli();
      if (!this.cli.available) {
        this.auth = {
          checked: true,
          authenticated: false,
          method: null,
          reasonCode: "cli-missing",
          reason: this.cli.detail,
        };
        const failure = new Error(this.cli.detail);
        failure.statusError = true;
        throw failure;
      }
      const adapter = await this.withAdapterLock(async () => {
        const opened = await this.openAdapter(cwd);
        // A cached failed login would never change, so read it again after `agent login`.
        const recheck = this.auth.checked && !this.auth.authenticated;
        let status;
        try {
          status = recheck ? await opened.recheckAuth() : await opened.getAuthStatus();
        } catch (error) {
          throw this.connectionFailure(error);
        }
        this.auth = mapAuth(status);
        return opened;
      });
      if (!this.auth.authenticated) {
        const failure = new Error(this.auth.reason || "Cursor CLI is not logged in. Run agent login, then check again.");
        failure.statusError = true;
        throw failure;
      }
      if (this.closed) throw new Error("DeskPet is shutting down.");
      this.setup = "starting";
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
      if (this.closed || this.adapter !== adapter) throw new Error("The Cursor session was closed before it could be used.");
      const session = {
        deskpetSessionId: randomUUID(),
        providerSessionId: created.sessionId,
        cwd,
        active: true,
      };
      this.sessions = [session];
      this.conversation.providerSessionId = created.sessionId;
      this.conversation.context = {
        kind: this.projectDirectory ? "project" : "general",
        cwd,
        label: contextLabel(this.projectDirectory),
      };
      this.conversation.status = "active";
      this.activity = null;
      this.tools = [];
      this.permissions = [];
      this.pendingPermission = null;
      this.queued = 0;
      this.queueNote = null;
      this.error = null;
      this.statusError = false;
      this.phase = "idle";
      this.pet = "idle";
      this.setup = null;
      // A new session/new may reuse an adapter that previously owned an abandoned Continue.
      this.clearResumeOwner(adapter);
      // A conversation that really started means the help did its job.
      void this.markHelpSeen();
      this.publish();
      return session;
    } catch (error) {
      this.setup = null;
      // Status errors already carry one of DeskPet's fixed messages.
      const status = error?.statusError === true;
      const message = status ? error.message : DIAGNOSTIC.sessionStart;
      if (status) this.noteStatusError(message);
      else {
        this.noteFailure("session start", error);
        this.noteRunError(message);
      }
      this.publish();
      throw unsentError(message);
    }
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
    const session = this.sessions.find((item) => item.active);
    if (session && this.adapter?.sessionId) return this.submitPrompt(session, text, null);
    if (this.sessions.length > 0) throw unsentError(CONVERSATION_ENDED);
    const pending = this.pushUserMessage(text, "pending");
    this.clearSpeechPreview();
    this.publish();
    let opened;
    try {
      opened = await this.startSession();
    } catch (error) {
      this.removeMessage(pending.id);
      this.publish();
      throw error;
    }
    return this.submitPrompt(opened, text, pending);
  }

  async submitPrompt(session, text, pending) {
    const adapter = this.adapter;
    if (
      !adapter?.sessionId
      || adapter.sessionId !== session.providerSessionId
      || adapter.disconnected
      || adapter.connection.dead
      || !session.active
    ) {
      if (pending) this.removeMessage(pending.id);
      this.publish();
      throw unsentError("Cursor is disconnected.");
    }
    const status = this.queue.wouldQueue() ? "queued" : "complete";
    let message = pending;
    if (pending) {
      // Keep the conversation in send order when several messages waited for setup.
      this.removeMessage(pending.id);
      pending.status = status;
      this.messages.push(pending);
      this.trimMessages();
    } else {
      message = this.pushUserMessage(text, status);
    }
    this.noteConversationMessage(message);
    this.persist(true);
    this.clearSpeechPreview();
    this.publish();
    try {
      // Resolves when the turn ends, or right away when the message is queued.
      const result = await this.queue.submit(session.providerSessionId, text, undefined, message.id);
      if (result?.queued) {
        this.queued = result.position;
        if (message.status === "complete") {
          message.status = "queued";
          this.persist(true);
        }
      }
      this.publish();
      return this.snapshot();
    } catch (error) {
      // DeskPet's own queue and session messages are safe to show; Cursor's are not.
      // The turn may already have reached Cursor, so say what happened to it.
      const provider = fromProvider(error);
      const message = error?.transportError === true ? DIAGNOSTIC.disconnected
        : provider ? DIAGNOSTIC.turnFailed
          : sanitizeUserText(error?.message) || DIAGNOSTIC.send;
      if (provider) this.noteFailure("prompt", error);
      if (error?.reported !== true) this.noteRunError(message);
      this.publish();
      throw new Error(message);
    }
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
    this.assertConversationIdle();
    await this.withAdapterLock(async () => {
      this.assertConversationIdle();
      this.abandonResume("new conversation");
      this.endConversation();
      const reuseDraft = this.messages.length === 0 && this.sessions.length === 0 && !this.store?.has(this.conversation.id);
      this.clearConversation();
      if (!reuseDraft) this.conversation = draftConversation();
      this.closeViewing();
      const adapter = this.adapter;
      if (adapter && !adapter.disposed && (adapter.sessionId || adapter.disconnected || adapter.connection.dead)) {
        await this.replaceAdapter();
      }
    });
    this.publish();
    return this.snapshot();
  }

  /** Write the active conversation one last time as ended before it leaves memory. */
  endConversation() {
    if (this.conversation.status === "active") {
      this.conversation.status = "ended";
      this.touch();
    }
    // A read still being confirmed is saved as unread; commitActiveRead settles it (or not) later.
    this.saveActive(true, { settledOnly: true });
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
      if (selected && selected !== this.conversation.id && this.canRestoreSelection()) {
        const token = ++this.viewToken;
        const record = await this.store.read(selected);
        if (record && token === this.viewToken && this.canRestoreSelection()) this.viewing = record;
      }
      if (!this.closed) this.publish();
    })();
    return this.historyLoading;
  }

  canRestoreSelection() {
    return !this.closed
      && !this.viewing
      && this.messages.length === 0
      && this.sessions.length === 0
      && !this.sessionInit
      && !this.setup;
  }

  /**
   * Show a saved conversation, or `null` for the active one. This never
   * touches the Cursor session: a running turn keeps running and streaming
   * into the active conversation while another one is on screen.
   * Selecting away from a pending Continue abandons that restore attempt.
   */
  async selectConversation(id) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    if (id === null || id === this.conversation.id) {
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
    if (id === this.conversation.id) {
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
    this.publish();
    return this.snapshot();
  }

  closeViewing() {
    this.viewing = null;
    this.store?.setSelected(this.selectedConversationId());
  }

  /**
   * Drop a pending Continue so History selection can move on. Invalidates the resume token,
   * clears Connecting/Restoring UI state, and cancels an in-flight `session/load` reservation.
   * The continue promise disposes any unpromoted adapter once it settles (see
   * `disposeUnpromotedResumeAdapter`). Never promotes the abandoned provider session.
   */
  abandonResume(_reason = "") {
    if (!this.resume && !this.resumeInit) return;
    this.resumeToken += 1;
    const adapter = this.adapter;
    if (adapter && !adapter.disposed && adapter.sessionReservation && !adapter.sessionId) {
      try {
        adapter.cancel("");
      } catch {
        // Reservation cancel is best-effort; dispose runs when the continue promise settles.
      }
    }
    this.resume = null;
    this.resumeInit = null;
    // Leaving setup set would keep the header on Connecting/Restoring after navigation.
    // Keep resumeOwner so late ACP events from this attempt stay suppressed until dispose.
    this.setup = null;
    // Unblock Continue waits (e.g. stalled History writes) so withAdapterLock is released.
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

  /** True while an unpromoted Continue still owns `adapter` (including after UI abandon). */
  isUnpromotedResumeAdapter(adapter) {
    if (!adapter || !this.resumeOwner || this.resumeOwner.adapter !== adapter) return false;
    if (this.sessions.some((session) => (
      session.active && adapter.sessionId && session.providerSessionId === adapter.sessionId
    ))) {
      return false;
    }
    return true;
  }

  clearResumeOwner(adapter = null) {
    if (!this.resumeOwner) return;
    if (adapter && this.resumeOwner.adapter !== adapter) return;
    this.resumeOwner = null;
  }

  /**
   * After an abandoned or failed Continue, drop a Cursor process that never became the
   * active DeskPet session. Does not touch an already-promoted write-capable session.
   *
   * `ownAttempt` is the continue promise being cleaned up. While that attempt is still
   * settling, `resumeInit` still points at it — that must not block dispose. Skip only
   * when a *newer* restore has already started, or when `sessionInit` has claimed the
   * adapter for a new conversation (that path retires orphans in `openAdapter`).
   */
  async disposeUnpromotedResumeAdapter(ownAttempt = null) {
    await this.withAdapterLock(() => this.disposeUnpromotedResumeAdapterLocked(ownAttempt));
  }

  /**
   * Caller must hold `withAdapterLock`. Used from Continue's catch (already locked) so we
   * never nest the adapter lock when cleaning up an abandoned restore.
   */
  async disposeUnpromotedResumeAdapterLocked(ownAttempt = null) {
    if (this.resumeInit && this.resumeInit !== ownAttempt) return;
    if (this.resume?.state === "resuming" && this.resumeInit !== ownAttempt) return;
    // A first message after abandon may already be starting; do not kill its adapter.
    if (this.sessionInit) return;
    const adapter = this.adapter;
    if (!adapter || adapter.disposed) {
      this.clearResumeOwner(adapter);
      return;
    }
    const promoted = this.sessions.some((session) => (
      session.active && adapter.sessionId && session.providerSessionId === adapter.sessionId
    ));
    if (promoted) {
      this.clearResumeOwner(adapter);
      return;
    }
    this.clearResumeOwner(adapter);
    await this.replaceAdapter();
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
    this.assertConversationIdle({ allowOwnResume: true });
    // Box so runContinue can recognize *this* attempt after abandon+retry replaces resumeInit.
    const attempt = { promise: null };
    const pending = this.runContinue(id, attempt).finally(() => {
      if (this.resumeInit === pending) this.resumeInit = null;
    });
    attempt.promise = pending;
    this.resumeInit = pending;
    return pending;
  }

  async runContinue(id, attempt = null) {
    if (!this.store?.has(id)) throw new Error("That conversation is no longer in History.");
    if (id === this.conversation.id && this.sessions.some((session) => session.active)) {
      this.closeViewing();
      this.resume = null;
      this.publish();
      return this.snapshot();
    }
    this.assertConversationIdle({ allowOwnResume: true });
    const token = ++this.resumeToken;
    const viewToken = this.viewToken;
    let record = this.viewing?.id === id ? this.viewing : null;
    if (!record) {
      record = await this.store.read(id);
      if (token !== this.resumeToken || this.closed) return this.snapshot();
      if (!record) throw new Error("DeskPet could not read that saved conversation.");
      this.viewing = record;
      this.store.setSelected(id);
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
    this.setup = "connecting";
    this.publish();

    try {
      await this.withAdapterLock(async () => {
        this.assertConversationIdle({ allowOwnResume: true });
        if (token !== this.resumeToken || this.closed) throw new Error("Cursor session resume was cancelled.");
        if (this.viewToken !== viewToken && this.viewing?.id !== id) {
          throw new Error("Cursor session resume was cancelled.");
        }

        // End any other idle conversation before binding the restored provider session.
        if (this.conversation.id !== id && this.conversationStarted()) {
          this.endConversation();
          this.clearConversation();
          this.conversation = draftConversation();
        }
        if (this.adapter && !this.adapter.disposed) {
          const sameCwd = resolve(this.adapter.cwd) === cwd;
          const sameSession = this.adapter.sessionId === providerSessionId;
          if (this.adapter.sessionId && !sameSession) {
            await this.replaceAdapter();
          } else if (!sameCwd && (this.adapter.sessionId || this.adapter.sessionReservation)) {
            throw new Error("The open Cursor session is bound to a different folder.");
          } else if (!sameCwd) {
            await this.replaceAdapter();
          }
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
          const failure = new Error(this.cli.detail);
          failure.statusError = true;
          throw failure;
        }

        const adapter = await this.openAdapter(cwd);
        if (token !== this.resumeToken || this.closed) throw new Error("Cursor session resume was cancelled.");
        // Own this ACP process for event filtering even if History abandons before load settles.
        this.resumeOwner = { adapter, token, generation: adapter.generation };
        const recheck = this.auth.checked && !this.auth.authenticated;
        let status;
        try {
          status = recheck ? await adapter.recheckAuth() : await adapter.getAuthStatus();
        } catch (error) {
          throw this.connectionFailure(error);
        }
        this.auth = mapAuth(status);
        if (!this.auth.authenticated) {
          const failure = new Error(this.auth.reason || DIAGNOSTIC.notLoggedIn);
          failure.statusError = true;
          throw failure;
        }
        // Abandon during authenticate cannot cancel a reservation yet — recheck before load.
        if (token !== this.resumeToken || this.closed || this.adapter !== adapter) {
          throw new Error("Cursor session resume was cancelled.");
        }
        if (adapter.capabilities.resume !== true) {
          this.resume = { conversationId: id, state: "unavailable", reason: RESUME_UNSUPPORTED };
          throw new Error(RESUME_UNSUPPORTED);
        }

        this.setup = "starting";
        this.publish();
        try {
          await adapter.resumeSession({ cwd, sessionId: providerSessionId });
        } catch (error) {
          if (error?.transportError === true && !this.closed) throw this.connectionFailure(error);
          throw error;
        }
        if (token !== this.resumeToken || this.closed || this.adapter !== adapter) {
          throw new Error("Cursor session resume was cancelled.");
        }
        if (adapter.sessionId !== providerSessionId) {
          throw new Error(RESUME_FAILED);
        }

        // Only after a successful load: promote the saved conversation to the writable active one.
        // Mark-as-read / rename still writing must finish first, or we would re-persist stale fields.
        // Interruptible: abandon must not leave withAdapterLock stuck on a stalled History write.
        await this.awaitHistoryWrites(id, { token });
        const fresh = await this.store.read(id);
        // History may have navigated away, shut down, or removed this conversation during the read.
        if (token !== this.resumeToken || this.closed || this.adapter !== adapter) {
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
        if (this.conversation.id !== id) {
          this.endConversation();
          this.clearConversation();
        }
        this.projectDirectory = source.context.kind === "project" ? resolve(source.context.cwd) : null;
        this.conversation = {
          id: source.id,
          title: source.title,
          titleSource: source.titleSource,
          createdAt: source.createdAt,
          updatedAt: source.updatedAt,
          status: "active",
          providerSessionId,
          context: {
            kind: source.context.kind,
            cwd: resolve(source.context.cwd),
            label: source.context.label,
          },
        };
        this.messages = source.messages.map((message) => ({
          ...message,
          ...(message.steps ? { steps: message.steps.map((step) => ({ ...step })) } : {}),
        }));
        this.trimMessages();
        this.unread = new Set(source.unreadMessageIds ?? []);
        this.readPending.clear();
        this.removedMessageIds.clear();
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
        this.sessions = [{
          deskpetSessionId: randomUUID(),
          providerSessionId,
          cwd: resolve(source.context.cwd),
          active: true,
        }];
        // Invalidate in-flight History selections so a late store.read cannot reinstall a
        // read-only view of the conversation that just became the live active one.
        this.viewToken += 1;
        this.viewing = null;
        this.resume = null;
        this.clearResumeOwner(adapter);
        this.store.setSelected(id);
        this.setup = null;
        void this.markHelpSeen();
        this.persist(true);
        this.publish();
      });
      return this.snapshot();
    } catch (error) {
      this.setup = null;
      const ownAttempt = attempt?.promise ?? null;
      const stillMine = Boolean(ownAttempt) && this.resumeInit === ownAttempt;
      // Load-time permission noise must not leave the panel stuck on a fake working turn.
      // Only reset phase when this attempt still owns the restore — a newer A→B→A retry must keep running.
      if (stillMine || token === this.resumeToken) {
        this.phase = "idle";
        this.pet = "idle";
        this.activity = null;
        this.pendingPermission = null;
      }
      // Selection abandoned this attempt: never promote, and drop any orphan ACP process.
      // Do not clear a newer retry's resume UI. If a newer Continue owns resumeInit, skip dispose
      // here — contending for the adapter lock would race that retry; openAdapter retires the
      // stale resumeOwner when the retry enters.
      if (token !== this.resumeToken) {
        if (stillMine && this.resume?.conversationId === id) this.resume = null;
        else if (!this.resumeInit && this.resume?.conversationId === id) this.resume = null;
        if (stillMine || !this.resumeInit) {
          await this.disposeUnpromotedResumeAdapter(ownAttempt);
        }
        this.publish();
        return this.snapshot();
      }
      const cancelled = /cancelled|shutting down/i.test(String(error?.message ?? ""));
      if (cancelled) {
        if (stillMine && this.resume?.conversationId === id) this.resume = null;
        await this.disposeUnpromotedResumeAdapter(ownAttempt);
        this.publish();
        throw error;
      }
      const status = error?.statusError === true;
      const message = status
        ? error.message
        : (error?.message === RESUME_UNSUPPORTED || error?.message === RESUME_MISSING_FOLDER || error?.message === RESUME_BUSY)
          ? error.message
          : (fromProvider(error) || error?.transportError === true)
            ? RESUME_FAILED
            : (sanitizeUserText(error?.message) || RESUME_FAILED);
      if (!stillMine) {
        await this.disposeUnpromotedResumeAdapter(ownAttempt);
        this.publish();
        throw new Error(message);
      }
      if (status) this.noteStatusError(message);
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
      await this.disposeUnpromotedResumeAdapter(ownAttempt);
      this.publish();
      throw new Error(message);
    }
  }

  async renameConversation(id, title) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    if (!this.store?.has(id)) throw new Error("That conversation is no longer in History.");
    if (id === this.conversation.id) {
      this.conversation.title = title;
      this.conversation.titleSource = "user";
      this.saveActive(true);
    } else {
      await this.trackHistoryWrite(id, this.store.rename(id, title));
      // Continue may have promoted this row while the rename was still writing.
      if (this.conversation.id === id) {
        this.conversation.title = title;
        this.conversation.titleSource = "user";
        this.saveActive(true);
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
    if (id === this.conversation.id) {
      throw new Error("This is the current conversation. Start a new conversation first, then remove this one.");
    }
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

  noteUnread(id) {
    this.unread.delete(id);
    this.unread.add(id);
    while (this.unread.size > MAX_UNREAD) this.unread.delete(this.unread.values().next().value);
  }

  /** Waiting requests of the active conversation, as the panel shows them (Issue #19). */
  approvalsSnapshot() {
    return this.approvals
      .filter((approval) => approval.conversationId === this.conversation.id)
      .map((approval) => ({
        requestId: approval.requestId,
        conversationId: approval.conversationId,
        messageId: approval.messageId,
        command: approval.command,
        details: approval.details.map(([name, text]) => [name, text]),
        fingerprint: approval.fingerprint,
        createdAt: approval.createdAt,
        expiresAt: approval.expiresAt,
      }));
  }

  /**
   * Desktop attention for waiting requests (Issue #19, approved D1 + D2). `count` drives the "!"
   * badge; `desktop` the "Needs you" bubble, which shows only while neither the panel nor the
   * Quick Bubble is open (each shows the request itself) and desktop previews are on. Neither can
   * answer anything: both open the panel.
   */
  needsYouSnapshot() {
    const count = this.approvals.filter((approval) => approval.conversationId === this.conversation.id).length;
    return {
      count,
      desktop: count > 0 && !this.panelOpen && !this.quickBubbleOpen && !this.petHidden && this.desktopPreviews === true,
    };
  }

  /**
   * The adapter holds a request for the person. It belongs to the active conversation and to the
   * adapter that raised it, and to the reply being written. If nothing can show it (Dinosaurio
   * put away, DeskPet quitting) it is denied at once.
   */
  holdApproval(event, source) {
    const requestId = typeof event.requestId === "string" ? event.requestId : "";
    if (!requestId || !source || this.approvals.some((approval) => approval.requestId === requestId)) return;
    const details = Array.isArray(event.details)
      ? event.details.filter((entry) => Array.isArray(entry) && entry.length === 2).map(([name, text]) => [String(name), String(text)])
      : [];
    const createdAt = this.now();
    const approval = {
      requestId,
      conversationId: this.conversation.id,
      messageId: this.beginAssistant().id,
      adapter: source,
      command: String(event.command ?? ""),
      details,
      fingerprint: String(event.fingerprint ?? ""),
      createdAt,
      expiresAt: createdAt + (Number.isFinite(event.timeoutMs) ? event.timeoutMs : 0),
    };
    this.approvals.push(approval);
    if (this.petHidden || this.closed) queueMicrotask(() => this.denyApprovals("hidden"));
  }

  /** The adapter answered a held request: drop it and record what happened on its reply. */
  recordApproval(event) {
    const at = this.approvals.findIndex((approval) => approval.requestId === event.requestId);
    const approval = at >= 0 ? this.approvals.splice(at, 1)[0] : null;
    const allowed = event.decision === "allow-once";
    const reason = typeof event.reason === "string" ? event.reason : "";
    const raw = stepText(approval?.command ?? event.command ?? "") || "a command";
    const command = raw.length > MAX_STEP_COMMAND ? `${raw.slice(0, MAX_STEP_COMMAND - 1)}…` : raw;
    const outcome = APPROVAL_OUTCOME[reason] ?? "not allowed";
    this.permissions.push({
      title: command,
      kind: "execute",
      decision: String(event.decision || ""),
      explanation: permissionExplanation(event.decision, reason),
    });
    if (this.permissions.length > MAX_PERMISSIONS) this.permissions.shift();
    const reply = (approval && this.messages.find((message) => message.id === approval.messageId)) ?? this.streamingAssistant();
    if (reply) {
      reply.steps ??= [];
      reply.steps.push({
        id: `permission-${event.requestId}`,
        title: allowed ? `Allowed once · ${command}` : `Didn't run ${command} · ${outcome}`,
        kind: "execute",
        status: allowed ? "allowed" : reason === "expired" ? "expired" : "denied",
      });
      if (reply.steps.length > MAX_TOOLS) reply.steps.shift();
      this.touch();
      this.persist(true);
    }
    this.activity = this.approvals.length ? "Waiting for permission" : this.activityFromTools();
  }

  /**
   * Show the panel on the conversation whose request waits (tray, Quick Bubble and desktop
   * "Review"). It leaves a saved conversation being viewed, and answers nothing.
   */
  reviewApprovals() {
    if (this.closed) return this.snapshot();
    if (this.approvals.some((approval) => approval.conversationId === this.conversation.id) && this.viewing) {
      this.viewToken += 1;
      this.closeViewing();
    }
    return this.setPanelOpen(true);
  }

  /** Deny every waiting request for one reason. */
  denyApprovals(reason) {
    for (const adapter of new Set(this.approvals.map((approval) => approval.adapter))) {
      if (adapter && !adapter.disposed) adapter.settleAllPermissions(reason);
    }
    // A request whose adapter is already gone cannot be answered any more; forget it.
    this.approvals = this.approvals.filter((approval) => approval.adapter && !approval.adapter.disposed);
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
    const approval = this.approvals.find((entry) => entry.requestId === requestId);
    if (!approval) return refuse("This request is no longer waiting.");
    if (approval.conversationId !== conversationId || approval.conversationId !== this.conversation.id
      || this.shownConversation("panel") !== conversationId) {
      return refuse("This request belongs to another conversation.");
    }
    if (decision === "allow") {
      const now = this.now();
      if (focused !== true) return refuse("Bring the panel forward to allow this.");
      if (!(now - approval.createdAt >= APPROVAL_ARM_MS) || !(now - focusedSince >= APPROVAL_ARM_MS)) {
        return refuse("Allow once isn't ready yet. Try again in a moment.");
      }
    }
    const adapter = approval.adapter;
    const result = adapter && !adapter.disposed
      ? adapter.answerPermission({ requestId, decision, fingerprint })
      : { ok: false, reason: "closed" };
    if (result.reason === "unknown" || result.reason === "closed") {
      // The adapter no longer has it: it was answered elsewhere, or its process is gone.
      this.approvals = this.approvals.filter((entry) => entry.requestId !== requestId);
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
    if (surface === "panel") return this.panelOpen ? (this.viewing?.id ?? this.conversation.id) : null;
    if (surface === "quick") return this.quickBubbleOpen && !this.petHidden ? this.conversation.id : null;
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
    if (conversationId === this.conversation.id) {
      try {
        await this.commitActiveRead(messageIds);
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
    if (id === this.conversation.id) {
      await this.commitActiveRead([...this.unread]);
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
      await this.commitActiveRead([...this.unread]);
    } catch {
      failed = true;
    }
    for (const row of this.unreadSummary().conversations) {
      if (row.current) continue;
      try {
        await this.trackHistoryWrite(row.id, this.store.markRead(row.id, null));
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
   * When `token` is set, abandon (or a bound deadline) interrupts the wait so the adapter lock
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

  /**
   * Mark replies of the active conversation read, and say so only once the conversation file has
   * it (Codex review on #45). Until then the replies stay unread on screen; every copy saved
   * meanwhile already leaves them out. If the write fails they stay unread, the newest copy is
   * saved again with them unread, and this rejects. Reading is not activity: `updatedAt` (and the
   * History order) is unchanged. Without a store there is no disk to wait for.
   */
  async commitActiveRead(messageIds) {
    const wanted = [...new Set(messageIds)];
    const conversationId = this.conversation.id;
    // A reply whose read is being confirmed (by this surface, another one, or another waiter's
    // retry) is not done yet (Codex review on #45). Join every such confirmation until none of
    // these replies has one in flight, then look again: each one is then either read, or still
    // unread and retried here, so the caller always gets the real outcome and never a success
    // that only another waiter's attempt could have earned. Each wait is for a confirmation that
    // really finishes; the bound is only a safeguard.
    for (let round = 0; round < 8; round += 1) {
      const inFlight = [...new Set(wanted.map((id) => this.readPending.get(id)).filter(Boolean))];
      if (inFlight.length > 0) {
        await Promise.all(inFlight);
        continue;
      }
      // The conversation ended while this waited (New conversation): its last copy kept these
      // replies unread unless a confirmation already landed. Read them there, through the store,
      // and report that result, rather than asking the new conversation.
      if (this.conversation.id !== conversationId) {
        if (!this.closed && this.store?.has(conversationId)) await this.store.markRead(conversationId, wanted);
        if (!this.closed) this.publish();
        return;
      }
      // Nothing of these is in flight now, so whatever is not unread really is read.
      const ids = wanted.filter((id) => this.unread.has(id));
      if (ids.length === 0) return;
      if (!this.store) {
        for (const id of ids) this.unread.delete(id);
        this.publish();
        return;
      }
      // Counted as read in every copy saved from here on, so no concurrent save writes them back.
      for (const id of ids) this.readPending.set(id, null);
      const record = this.activeRecord();
      if (!record) {
        for (const id of ids) this.readPending.delete(id);
        return;
      }
      const run = this.confirmActiveRead(record, ids);
      // What a later caller waits for: the whole confirmation, including its bookkeeping.
      const settled = run.then(() => undefined, () => undefined);
      for (const id of ids) this.readPending.set(id, settled);
      await run;
      return;
    }
    throw new Error("DeskPet could not confirm that the reply was read.");
  }

  /** Wait, at most `ms`, for every read confirmation in flight to finish. Never rejects. */
  async settleReads(ms) {
    const inFlight = [...new Set(this.readPending.values())].filter(Boolean);
    if (inFlight.length === 0) return;
    let timer = null;
    const late = new Promise((resolveLate) => {
      timer = setTimeout(resolveLate, ms);
      timer.unref?.();
    });
    await Promise.race([Promise.all(inFlight), late]);
    clearTimeout(timer);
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

  /** Save `record` (with `ids` read) and apply the outcome. Rejects when the save failed. */
  async confirmActiveRead(record, ids) {
    const conversationId = record.id;
    try {
      await this.store.saveConfirmed(record);
    } catch (error) {
      if (this.conversation.id === conversationId) {
        for (const id of ids) this.readPending.delete(id);
        // The failed copy said "read"; replace it with one that says what is true. The snapshot
        // already showed these replies unread, so there is nothing new to publish.
        this.persist(false);
      }
      // A conversation that ended meanwhile was saved with these replies unread, which is still
      // true on disk, so nothing is left to undo for it.
      throw error;
    }
    if (this.conversation.id === conversationId) {
      for (const id of ids) {
        this.readPending.delete(id);
        this.unread.delete(id);
      }
    } else if (!this.closed && this.store.has(conversationId)) {
      // The conversation ended while this was confirmed, and its last copy said unread. The read
      // did reach the disk, so record it there. If that write fails the reply stays unread.
      await this.store.markRead(conversationId, ids);
    }
    if (!this.closed) this.publish();
  }

  applyStoredRead(id, messageIds) {
    // Continue may have promoted this row while mark-read was still settling.
    if (this.conversation.id === id) {
      if (messageIds) {
        for (const messageId of messageIds) this.unread.delete(messageId);
      } else {
        this.unread.clear();
      }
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

  /**
   * Latest live window of the active conversation. The store merges this into
   * the complete persisted transcript; it is not a full-history snapshot.
   */
  /**
   * `settledOnly` writes replies whose read is still being confirmed as unread: the last copy of a
   * conversation that is leaving (New conversation, quit) must not claim a read the disk may never
   * get (Codex review on #45). The confirmation applies its own outcome afterwards.
   */
  activeRecord({ settledOnly = false } = {}) {
    const conversation = this.conversation;
    const messages = this.messages.filter((message) => message.status !== "pending");
    if (!conversation.createdAt || !conversation.status || messages.length === 0) return null;
    return {
      version: CONVERSATION_VERSION,
      id: conversation.id,
      title: conversation.title ?? DEFAULT_TITLE,
      titleSource: conversation.titleSource,
      provider: "cursor",
      providerSessionId: conversation.providerSessionId,
      context: conversation.context
        ? { ...conversation.context }
        : { kind: this.projectDirectory ? "project" : "general", cwd: null, label: contextLabel(this.projectDirectory) },
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt ?? conversation.createdAt,
      status: conversation.status,
      messages: messages.map((message) => ({ ...message })),
      // Always present, even when empty: this copy is the newest and decides what is unread.
      unreadMessageIds: settledOnly ? [...this.unread] : [...this.unread].filter((id) => !this.readPending.has(id)),
      ...(this.removedMessageIds.size ? { removedMessageIds: [...this.removedMessageIds] } : {}),
    };
  }

  /** Never blocks on disk: the store batches the write and reports failures later. */
  saveActive(immediate, options = {}) {
    if (!this.store) return;
    const record = this.activeRecord(options);
    if (!record) return;
    const known = this.store.has(record.id);
    void this.store.save(record, { immediate });
    if (!known && !this.viewing) this.store.setSelected(record.id);
  }

  persist(immediate = false) {
    if (this.closed) return;
    this.saveActive(immediate);
  }

  touch() {
    this.conversation.updatedAt = Date.now();
  }

  noteConversationMessage(message) {
    const conversation = this.conversation;
    if (!conversation.createdAt) conversation.createdAt = message.createdAt;
    if (!conversation.title && conversation.titleSource === "auto") conversation.title = titleFromText(message.content);
    this.touch();
  }

  turnInFlight() {
    return Boolean(this.adapter?.busy)
      || this.phase === "working"
      || this.phase === "stalled"
      || this.messages.some(inFlightMessage);
  }

  /** The turn never finished. Its partial reply stays, and nothing waiting is sent later. */
  markInterrupted() {
    const streaming = this.streamingAssistant();
    if (streaming) {
      streaming.content = redactTranscript(this.assistantRaw);
      if (streaming.content.length > MAX_MESSAGE) streaming.content = streaming.content.slice(streaming.content.length - MAX_MESSAGE);
      streaming.status = "interrupted";
      if (streaming.steps) streaming.steps = streaming.steps.map((step) => ({
        ...step,
        status: step.status === "in_progress" ? "updated" : step.status,
      }));
      this.assistantRaw = "";
    }
    this.markWaitingUnsent();
  }

  markWaitingUnsent() {
    for (const message of this.messages) {
      if (message.role === "user" && message.status === "queued") message.status = "unsent";
    }
  }

  oldestQueued() {
    return this.messages.find((message) => message.role === "user" && message.status === "queued") ?? null;
  }

  /** Remove only a pending queued message; a drained/started turn cannot be unsent. */
  removeQueuedMessage(id) {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    const message = this.messages.find((row) => row.id === id && row.role === "user" && row.status === "queued");
    if (!message || !this.queue?.removePending(id)) {
      throw new Error("This message is no longer waiting to send.");
    }
    this.removeMessage(id);
    this.removedMessageIds.add(id);
    this.queued = this.queue.pending.length;
    this.queueNote = this.queued ? "Waiting to send. Mid-turn steering is not available." : null;
    this.touch();
    this.persist(true);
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
    if (this.sessionInit || (!allowOwnResume && this.adapter?.sessionReservation)) {
      throw new Error("Cursor is still starting this conversation. Try again in a moment.");
    }
    if (this.adapter?.busy || this.queue?.locked || (this.queue?.pending.length ?? 0) > 0) {
      throw new Error("Wait for the reply to finish, or cancel it, before starting a new conversation.");
    }
  }

  clearConversation() {
    for (const session of this.sessions) session.active = false;
    this.sessions = [];
    this.messages = [];
    this.removedMessageIds.clear();
    // The conversation was saved first (endConversation), so its unread replies stay in History.
    this.unread.clear();
    this.readPending.clear();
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
  }

  cancel() {
    if (this.closed) throw new Error("DeskPet is shutting down.");
    const session = this.sessions.find((item) => item.active);
    if (!session || !this.adapter?.sessionId) throw new Error("No running Cursor session to cancel.");
    this.adapter.cancel(session.providerSessionId);
    this.publish();
    return this.snapshot();
  }

  /**
   * Quit: write the active conversation first (interrupted when a turn was
   * still running or queued), stop Cursor, then wait briefly for the write.
   */
  async shutdown() {
    if (this.closed) return this.snapshot();
    this.closed = true;
    this.abandonResume("shutdown");
    this.quickBubbleOpen = false;
    this.clearSpeechPreview();
    if (this.conversation.status === "active") {
      const interrupted = this.turnInFlight();
      if (interrupted) this.markInterrupted();
      this.conversation.status = interrupted ? "interrupted" : "ended";
      this.touch();
    }
    // A read still being confirmed decides the last copy, so wait for it (bounded, like the
    // writes below): one that lands is saved read, one that fails stays unread. Writing the last
    // copy first would let it overwrite a read that succeeded a moment later (Codex review on #45).
    // History mark-read / rename are bounded the same way so a stalled disk write cannot hang Quit.
    await this.settleReads(this.shutdownWaitMs);
    await this.settleHistoryWrites(this.shutdownWaitMs);
    // A request still waiting is answered before the last copy is written, so it records why.
    this.denyApprovals("closed");
    // Anything still unconfirmed after that is not promised: it is saved as unread.
    this.saveActive(true, { settledOnly: true });
    const adapter = this.adapter;
    if (adapter && !adapter.disposed) await adapter.dispose();
    for (const session of this.sessions) session.active = false;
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

  async openAdapter(cwd) {
    const next = resolve(cwd);
    if (this.adapter && !this.adapter.disposed) {
      // A→B→A Continue retry: an abandoned restore may still own this process (cancel mid-load).
      // Only force-retire while a newer Continue is in flight — not for an ordinary session/new.
      if (
        this.resume?.state === "resuming"
        && this.resumeOwner?.adapter === this.adapter
        && this.resumeOwner.token !== this.resumeToken
      ) {
        await this.replaceAdapter();
      }
    }
    if (this.adapter && !this.adapter.disposed) {
      const hasBoundSlot = Boolean(this.adapter.sessionId || this.adapter.sessionReservation);
      const promoted = this.sessions.some((session) => (
        session.active && this.adapter.sessionId && session.providerSessionId === this.adapter.sessionId
      ));
      // Abandoned Continue can leave a loaded/reserved adapter with no DeskPet session.
      // Never reuse that slot for session/new — retire it first.
      if (hasBoundSlot && !promoted) {
        await this.replaceAdapter();
      } else if (resolve(this.adapter.cwd) === next) {
        return this.adapter;
      } else if (hasBoundSlot) {
        throw new Error("The open Cursor session is bound to a different folder.");
      } else {
        await this.replaceAdapter();
      }
    }
    const adapter = new CursorAdapter({
      cwd: next,
      spawnImpl: this.spawnImpl,
      timeoutMs: this.timeoutMs,
      // Issue #19: commands Cursor describes exactly wait for Allow once or Deny.
      interactivePermissions: true,
      ...(Number.isFinite(this.permissionTimeoutMs) ? { permissionTimeoutMs: this.permissionTimeoutMs } : {}),
      ...(this.permissionTimers ? { setTimer: this.permissionTimers.setTimer, clearTimer: this.permissionTimers.clearTimer } : {}),
    });
    this.adapter = adapter;
    this.queue = new TurnQueue(adapter);
    this.unsubscribeAdapter = adapter.subscribe((event) => this.onEvent(event, adapter));
    return adapter;
  }

  async replaceAdapter() {
    const previous = this.adapter;
    this.clearResumeOwner(previous);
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

  onEvent(event, source = this.adapter) {
    // Stale callbacks from a disposed or replaced adapter must not mutate the active conversation.
    if (source !== this.adapter) return;
    if (this.ignoreDisconnect && event?.type === "provider_disconnected") return;
    // Before a conversation has a session there is nothing to disconnect from. Whatever was
    // waiting on Cursor (the first message or a status check) reports its own failure, and
    // the next attempt starts a fresh handshake.
    if (event?.type === "provider_disconnected" && this.sessions.length === 0) return;
    // Provider replay during session/load must not append bubbles, mark unread, or look like a turn.
    if (event?.type === "history_replay") {
      this.publish();
      return;
    }
    // Unpromoted Continue (active or abandoned): load-time noise must not drive turn UI.
    // Ownership is the adapter/token, not UI `resume` — abandon clears resume immediately.
    if (this.isUnpromotedResumeAdapter(source) && (
      event?.type === "assistant_delta"
      || event?.type === "run_started"
      || event?.type === "run_completed"
      || event?.type === "run_failed"
      || event?.type === "tool_started"
      || event?.type === "tool_updated"
      || event?.type === "permission_requested"
      || event?.type === "permission_decided"
    )) {
      return;
    }
    const wasInFlight = this.turnInFlight();
    this.pet = petAnimationForEvent(this.pet, event);
    this.phase = panelPhaseForEvent(this.phase, event);
    switch (event?.type) {
      case "assistant_delta":
        if (typeof event.text === "string" && event.text) {
          this.appendAssistantDelta(event.text);
          this.touch();
          this.persist(false);
        }
        break;
      case "tool_started":
      case "tool_updated":
        this.upsertTool(event);
        this.activity = activityLabel(event);
        this.persist(false);
        break;
      case "permission_requested":
        this.activity = activityLabel(event);
        if (event.interactive === true) {
          this.holdApproval(event, source);
          break;
        }
        this.pendingPermission = {
          title: stepText(event.title || "Tool"),
          kind: sanitizeUserText(event.kind || ""),
          decision: String(event.decision || ""),
        };
        break;
      case "permission_decided": {
        if (event.interactive === true) {
          this.recordApproval(event);
          break;
        }
        const pending = this.pendingPermission;
        this.pendingPermission = null;
        const reason = typeof event.reason === "string" ? event.reason : "";
        this.permissions.push({
          title: pending?.title || "Tool",
          kind: pending?.kind || "",
          decision: String(event.decision || pending?.decision || ""),
          explanation: permissionExplanation(event.decision || pending?.decision, reason),
        });
        if (this.permissions.length > MAX_PERMISSIONS) this.permissions.shift();
        // Persist only the actual denied decision, not the request payload.
        const reply = this.streamingAssistant();
        if (reply) {
          const title = stepText(pending?.title || "Tool") || "Tool";
          reply.steps ??= [];
          reply.steps.push({
            id: `permission-${reply.steps.length}`,
            title: Object.hasOwn(AUTOMATIC_OUTCOME, reason) ? `Didn't run ${title} · ${AUTOMATIC_OUTCOME[reason]}` : title,
            kind: sanitizeUserText(pending?.kind || ""),
            status: "denied",
          });
          if (reply.steps.length > MAX_TOOLS) reply.steps.shift();
          this.persist(false);
        }
        this.activity = this.activityFromTools();
        break;
      }
      case "run_started": {
        this.tools = [];
        this.activity = null;
        // Queued instructions go out in order, so this turn belongs to the oldest one.
        const sent = this.oldestQueued();
        if (sent) sent.status = "complete";
        this.beginAssistant();
        this.queued = this.queue?.pending.length ?? 0;
        if (this.queued === 0) this.queueNote = null;
        this.error = null;
        this.statusError = false;
        this.touch();
        this.persist(false);
        break;
      }
      case "instruction_queued":
        this.queued = Number(event.position) || this.queued;
        this.queueNote = "Waiting to send. Mid-turn steering is not available.";
        break;
      case "instruction_discarded": {
        this.queued = 0;
        this.queueNote = event.reason === "cancelled"
          ? "The queued prompt was discarded because the turn was cancelled."
          : "The queued prompt was discarded because the turn did not finish normally.";
        const dropped = this.oldestQueued();
        if (dropped) dropped.status = "unsent";
        this.touch();
        this.persist(true);
        break;
      }
      case "run_stalled":
        this.activity = null;
        this.noteRunError(DIAGNOSTIC.stalled);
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
        // The one place a reply becomes unread. Partial text never does, and a repeated
        // completion without a streaming reply finishes nothing, so it adds nothing.
        if (finished && isReadableReply(finished)) this.noteUnread(finished.id);
        if (finished) this.armSpeechPreview(finished);
        this.touch();
        this.persist(true);
        break;
      }
      case "run_cancelled":
        this.finishAssistant("cancelled");
        this.activity = null;
        this.error = null;
        this.statusError = false;
        this.touch();
        this.persist(true);
        break;
      case "run_failed":
        this.finishAssistant("error");
        this.activity = null;
        this.noteRunError(Object.hasOwn(STOP_REASON_TEXT, event.stopReason ?? "") ? STOP_REASON_TEXT[event.stopReason] : DIAGNOSTIC.turnFailed);
        this.touch();
        this.persist(true);
        break;
      case "provider_disconnected":
        this.finishAssistant("error");
        this.activity = null;
        for (const session of this.sessions) session.active = false;
        this.noteRunError(DIAGNOSTIC.disconnected);
        this.queued = 0;
        if (!this.closed && this.conversation.status === "active") {
          this.markWaitingUnsent();
          this.conversation.status = wasInFlight ? "interrupted" : "ended";
          this.touch();
          this.persist(true);
        }
        break;
      default:
        break;
    }
    this.publish();
  }

  pushUserMessage(text, status = "complete") {
    const message = {
      id: randomUUID(),
      role: "user",
      createdAt: Date.now(),
      content: userInstructionText(text),
      status,
    };
    this.messages.push(message);
    this.trimMessages();
    return message;
  }

  removeMessage(id) {
    const index = this.messages.findIndex((message) => message.id === id);
    if (index !== -1) this.messages.splice(index, 1);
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
    // Missing tool-finish events are not evidence of successful operations.
    if (message.steps) message.steps = message.steps.map((step) => ({
      ...step,
      status: step.status === "in_progress" ? "updated" : step.status,
    }));
    return message;
  }

  /** Drop older rows from the live panel only. Persisted history is not trimmed. */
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
    if (this.panelOpen || this.quickBubbleOpen || this.petHidden || this.desktopPreviews !== true) return;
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
    const index = this.tools.findIndex((tool) => tool.id === id);
    const previous = index === -1 ? null : this.tools[index];

    // ACP tool_call_update commonly provides only id + status. Do not erase
    // the earlier call title/kind with placeholder values during that update.
    const incomingTitle = stepText(event.title || "");
    const incomingKind = sanitizeUserText(event.kind || "");
    const incomingStatus = sanitizeUserText(event.status || "");
    const merged = {
      id,
      title: incomingTitle || previous?.title || incomingKind || "Tool",
      kind: incomingKind || previous?.kind || "",
      status: incomingStatus || previous?.status || "",
    };
    if (index === -1) this.tools.push(merged);
    else this.tools[index] = merged;
    if (this.tools.length > MAX_TOOLS) this.tools.splice(0, this.tools.length - MAX_TOOLS);

    // Events are attached to their streaming assistant reply, not a global list.
    const reply = this.streamingAssistant();
    if (!reply) return;
    reply.steps ??= [];
    const raw = merged.status.toLowerCase();
    const status = raw === "completed" || raw === "complete" || raw === "success" ? "completed"
      : raw === "in_progress" || raw === "running" || raw === "pending" ? "in_progress"
        : raw === "failed" || raw === "error" ? "error"
          : raw === "cancelled" ? "cancelled" : "updated";
    const step = { id, title: merged.title, kind: merged.kind, status };
    const at = reply.steps.findIndex((entry) => entry.id === id);
    if (at < 0) reply.steps.push(step);
    else reply.steps[at] = step;
    if (reply.steps.length > MAX_TOOLS) reply.steps.splice(0, reply.steps.length - MAX_TOOLS);
  }
}
