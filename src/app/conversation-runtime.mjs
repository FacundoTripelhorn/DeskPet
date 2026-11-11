// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
import { randomUUID } from "node:crypto";
import { TurnQueue } from "../session/turn-queue.mjs";
import { CONVERSATION_VERSION, DEFAULT_TITLE, MAX_UNREAD, isReadableReply, titleFromText } from "./conversation-record.mjs";
import { visibleCharacters } from "./hidden-characters.mjs";
import { activityLabel } from "./messages.mjs";
import { panelPhaseForEvent, petAnimationForEvent } from "./pet-state.mjs";
import { redactTranscript, sanitizeUserText, streamingAssistantText, userInstructionText } from "./text.mjs";

const MAX_MESSAGE = 100_000;
/** Live panel window only. The store keeps the complete transcript. */
const MAX_MESSAGES = 80;
const MAX_TOOLS = 40;
const MAX_PERMISSIONS = 8;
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
export function fromProvider(error) {
  return error?.rpcError === true || error?.transportError === true;
}

/** The message never reached Cursor, so the renderer may put the draft back. */
export function unsentError(message) {
  const error = new Error(message);
  error.unsent = true;
  return error;
}

/**
 * The conversation the composer talks to. It becomes a saved record once its
 * first message reaches Cursor. A new draft always gets a new id and never
 * carries an earlier provider session id.
 */
/**
 * User-facing status of one runtime (architecture §5.3). Derived, never stored.
 * @param {ConversationRuntime} runtime
 */
export function runtimeRowStatus(runtime) {
  const life = runtime?.lifecycle;
  if (life === "reserved" || life === "connecting" || life === "starting") return "starting";
  if (life === "restoring") return "restoring";
  if (life === "ending") return "ending";
  if (life === "disconnected") return "disconnected";
  if (typeof runtime?.waitingApprovals === "function" && runtime.waitingApprovals() > 0) return "needs-you";
  if (runtime?.phase === "working" || runtime?.phase === "stalled" || runtime?.adapter?.busy) return "working";
  if (runtime?.phase === "error") return "failed";
  if ((runtime?.unread?.size ?? 0) > 0) return "completed";
  return "ready";
}

export function draftConversation() {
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

/** Load-time events of a restore that has not been promoted yet; they must not drive turn UI. */
const RESTORE_NOISE = new Set([
  "assistant_delta",
  "run_started",
  "run_completed",
  "run_failed",
  "tool_started",
  "tool_updated",
  "permission_requested",
  "permission_decided",
]);

/**
 * Everything that belongs to one DeskPet conversation while it can talk to Cursor: its record,
 * the live message window, streaming reply, tools, approvals, queue, unread replies, run errors,
 * and the one Cursor adapter it owns (Issue #30, architecture §3.2).
 *
 * A runtime never reads or writes another runtime, the focus, or any window state. It reports to
 * the controller only through `hooks`. Only the SessionManager creates and disposes adapters; a
 * runtime binds the one the manager gave it and subscribes to that adapter's events only.
 *
 * Lifecycle: `draft` (no adapter) → `connecting` (handshake-only adapter) or `restoring`
 * (session/load, not promoted yet) → `live` (a provider session is bound) → `disconnected`
 * (process exited) or `released` (the manager stopped its process). Once a session is reserved or
 * bound, the adapter never changes. Before that, a handshake-only adapter may be released (a
 * context change, or a restore needing the slot) and the runtime goes back to `draft`; an adapter
 * never moves to another runtime.
 */
export class ConversationRuntime {
  /**
   * @param {object} options
   * @param {object|null} [options.store] ConversationStore
   * @param {() => number} [options.now] clock for approval times
   * @param {object} [options.hooks]
   */
  constructor({ store = null, now = Date.now, hooks = {}, conversation = null } = {}) {
    /** This runtime instance. A later Continue of the same conversation gets a new one. */
    this.runtimeId = randomUUID();
    this.store = store;
    this.now = now;
    this.hooks = {
      publish: hooks.publish ?? (() => {}),
      isClosed: hooks.isClosed ?? (() => false),
      armPreview: hooks.armPreview ?? (() => {}),
      clearPreview: hooks.clearPreview ?? (() => {}),
      shouldDenyApprovals: hooks.shouldDenyApprovals ?? (() => false),
      onNewRecord: hooks.onNewRecord ?? (() => {}),
      contextFallback: hooks.contextFallback ?? (() => ({ kind: "general", cwd: null, label: "General chat" })),
      noteFailure: hooks.noteFailure ?? (() => {}),
      onDisconnected: hooks.onDisconnected ?? (() => {}),
    };
    this.lifecycle = "draft";
    /** In-flight session start for this runtime only. Independent runtimes do not share one. */
    this.sessionInit = null;
    /** "connecting" | "starting" while this runtime's own setup runs; otherwise null. */
    this.setup = null;
    /** True once the controller no longer shows this as its current conversation. */
    this.retired = false;
    this.adapter = null;
    this.queue = null;
    this.unsubscribe = null;
    this.conversation = conversation ?? draftConversation();
    this.sessions = [];
    this.phase = "idle";
    this.pet = "idle";
    this.messages = [];
    this.removedMessageIds = new Set();
    /**
     * Finished replies of this conversation the person has not seen yet (Issue #26), in arrival
     * order. Only `run_completed` adds an id; only a real view on a focused surface, or an
     * explicit "Mark as read", removes one.
     */
    this.unread = new Set();
    /**
     * Replies the person has read whose saved copy is not confirmed yet, each mapped to a promise
     * that settles when its confirmation (and its bookkeeping) is done. Every copy written from now
     * on leaves them out, so no concurrent save can write them back as unread; they leave `unread`
     * (and the marker) only once the store confirms the file has the read state.
     */
    this.readPending = new Map();
    this.assistantRaw = "";
    this.activity = null;
    this.tools = [];
    this.permissions = [];
    this.pendingPermission = null;
    /**
     * Requests waiting for the person (Issue #19), oldest first. Each keeps the conversation,
     * the adapter that raised it and the reply it belongs to; only `answerPermission` and the
     * adapter's own settling remove one.
     */
    this.approvals = [];
    this.queued = 0;
    this.queueNote = null;
    this.error = null;
    this.statusError = false;
  }

  // ---- adapter ownership (called by the SessionManager only) ------------------------------

  /** Bind the adapter the manager created for this runtime and listen to it alone. */
  bindAdapter(adapter, { restoring = false } = {}) {
    if (this.adapter) throw new Error("This conversation already has a Cursor process.");
    this.adapter = adapter;
    this.queue = new TurnQueue(adapter);
    this.unsubscribe = adapter.subscribe((event) => this.onEvent(event, adapter));
    this.lifecycle = restoring ? "restoring" : "connecting";
  }

  /**
   * Stop listening before the manager disposes the adapter, so its own disposal is not
   * reported as a disconnect. Returns the adapter for the manager to dispose.
   */
  unbindAdapter() {
    const adapter = this.adapter;
    const unsubscribe = this.unsubscribe;
    this.adapter = null;
    this.queue = null;
    this.unsubscribe = null;
    unsubscribe?.();
    if (this.lifecycle === "connecting") this.lifecycle = "draft";
    else if (this.lifecycle !== "draft") this.lifecycle = "released";
    return adapter;
  }

  /** Whether the adapter is bound to a provider session or holds a reservation for one. */
  hasBoundSlot() {
    return Boolean(this.adapter && !this.adapter.disposed && (this.adapter.sessionId || this.adapter.sessionReservation));
  }

  // ---- status ------------------------------------------------------------------------------

  conversationStatus() {
    if (this.sessions.some((session) => session.active)) return "active";
    return this.conversation.status;
  }

  activeSession() {
    return this.sessions.find((session) => session.active) ?? null;
  }

  /** A conversation keeps its context once it has, or is getting, a Cursor session. */
  conversationStarted() {
    return this.sessions.length > 0
      || Boolean(this.adapter?.sessionId)
      || Boolean(this.adapter?.sessionReservation);
  }

  turnInFlight() {
    return Boolean(this.adapter?.busy)
      || this.phase === "working"
      || this.phase === "stalled"
      || this.messages.some(inFlightMessage);
  }

  /** A turn is running, about to run, or waiting in the queue. */
  busy() {
    return Boolean(this.adapter?.busy) || Boolean(this.queue?.locked) || (this.queue?.pending.length ?? 0) > 0;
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

  // ---- session start and restore -----------------------------------------------------------

  /** `session/new` returned: this conversation now has a write-capable Cursor session. */
  markSessionStarted({ providerSessionId, cwd, context }) {
    const session = {
      deskpetSessionId: this.runtimeId,
      providerSessionId,
      cwd,
      active: true,
    };
    this.sessions = [session];
    this.conversation.providerSessionId = providerSessionId;
    this.conversation.context = context;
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
    this.lifecycle = "live";
    return session;
  }

  /** `session/load` succeeded: take the saved record as this live conversation. */
  promoteFromRecord(source, { providerSessionId, cwd }) {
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
        cwd,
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
      deskpetSessionId: this.runtimeId,
      providerSessionId,
      cwd,
      active: true,
    }];
    this.lifecycle = "live";
  }

  // ---- prompts, queue, cancel --------------------------------------------------------------

  /**
   * Send one message on the open session. `pending` is a message that waited for setup.
   * Resolves when the turn ends, or right away when the message is queued.
   */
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
      this.hooks.publish();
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
    this.hooks.clearPreview();
    this.hooks.publish();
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
      this.hooks.publish();
    } catch (error) {
      // DeskPet's own queue and session messages are safe to show; Cursor's are not.
      // The turn may already have reached Cursor, so say what happened to it.
      const provider = fromProvider(error);
      const shown = error?.transportError === true ? DIAGNOSTIC.disconnected
        : provider ? DIAGNOSTIC.turnFailed
          : sanitizeUserText(error?.message) || DIAGNOSTIC.send;
      if (provider) this.hooks.noteFailure("prompt", error);
      if (error?.reported !== true) this.noteRunError(shown);
      this.hooks.publish();
      throw new Error(shown);
    }
  }

  /** Remove only a pending queued message; a drained/started turn cannot be unsent. */
  removeQueuedMessage(id) {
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
  }

  /** Stop the current turn of this conversation only. */
  cancel() {
    const session = this.activeSession();
    if (!session || !this.adapter?.sessionId) throw new Error("No running Cursor session to cancel.");
    this.adapter.cancel(session.providerSessionId);
  }

  // ---- approvals (Issue #19) ---------------------------------------------------------------

  /** Waiting requests of this conversation, as the panel shows them. */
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

  waitingApprovals() {
    return this.approvals.filter((approval) => approval.conversationId === this.conversation.id).length;
  }

  findApproval(requestId) {
    return this.approvals.find((entry) => entry.requestId === requestId) ?? null;
  }

  forgetApproval(requestId) {
    this.approvals = this.approvals.filter((entry) => entry.requestId !== requestId);
  }

  /**
   * The adapter holds a request for the person. It belongs to this conversation and to the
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
    if (this.hooks.shouldDenyApprovals()) queueMicrotask(() => this.denyApprovals("hidden"));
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

  /** Deny every waiting request of this conversation for one reason. */
  denyApprovals(reason) {
    for (const adapter of new Set(this.approvals.map((approval) => approval.adapter))) {
      if (adapter && !adapter.disposed) adapter.settleAllPermissions(reason);
    }
    // A request whose adapter is already gone cannot be answered any more; forget it.
    this.approvals = this.approvals.filter((approval) => approval.adapter && !approval.adapter.disposed);
  }

  // ---- unread (Issue #26) ------------------------------------------------------------------

  noteUnread(id) {
    this.unread.delete(id);
    this.unread.add(id);
    while (this.unread.size > MAX_UNREAD) this.unread.delete(this.unread.values().next().value);
  }

  /**
   * Mark replies of this conversation read, and say so only once the conversation file has it
   * (Codex review on #45). Until then the replies stay unread on screen; every copy saved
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
      if (this.retired) {
        if (!this.hooks.isClosed() && this.store?.has(conversationId)) await this.store.markRead(conversationId, wanted);
        if (!this.hooks.isClosed()) this.hooks.publish();
        return;
      }
      // Nothing of these is in flight now, so whatever is not unread really is read.
      const ids = wanted.filter((id) => this.unread.has(id));
      if (ids.length === 0) return;
      if (!this.store) {
        for (const id of ids) this.unread.delete(id);
        this.hooks.publish();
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

  /** Save `record` (with `ids` read) and apply the outcome. Rejects when the save failed. */
  async confirmActiveRead(record, ids) {
    const conversationId = record.id;
    try {
      await this.store.saveConfirmed(record);
    } catch (error) {
      if (!this.retired) {
        for (const id of ids) this.readPending.delete(id);
        // The failed copy said "read"; replace it with one that says what is true. The snapshot
        // already showed these replies unread, so there is nothing new to publish.
        this.persist(false);
      }
      // A conversation that ended meanwhile was saved with these replies unread, which is still
      // true on disk, so nothing is left to undo for it.
      throw error;
    }
    if (!this.retired) {
      for (const id of ids) {
        this.readPending.delete(id);
        this.unread.delete(id);
      }
    } else if (!this.hooks.isClosed() && this.store.has(conversationId)) {
      // The conversation ended while this was confirmed, and its last copy said unread. The read
      // did reach the disk, so record it there. If that write fails the reply stays unread.
      await this.store.markRead(conversationId, ids);
    }
    if (!this.hooks.isClosed()) this.hooks.publish();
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

  /** A read that History already stored for this conversation. `null` means every reply. */
  applyStoredRead(messageIds) {
    if (messageIds) {
      for (const messageId of messageIds) this.unread.delete(messageId);
    } else {
      this.unread.clear();
    }
  }

  // ---- persistence -------------------------------------------------------------------------

  /**
   * Latest live window of this conversation. The store merges this into the complete persisted
   * transcript; it is not a full-history snapshot.
   *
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
      context: conversation.context ? { ...conversation.context } : this.hooks.contextFallback(),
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
    // New conversation already wrote the ended copy. A later save must not recreate a removed one.
    if (this.retired || !this.store) return;
    const record = this.activeRecord(options);
    if (!record) return;
    const known = this.store.has(record.id);
    void this.store.save(record, { immediate });
    if (!known) this.hooks.onNewRecord(record.id);
  }

  persist(immediate = false) {
    if (this.hooks.isClosed()) return;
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

  /** Write this conversation one last time as ended before it leaves memory. */
  endConversation() {
    if (this.conversation.status === "active") {
      this.conversation.status = "ended";
      this.touch();
    }
    // A read still being confirmed is saved as unread; commitActiveRead settles it (or not) later.
    this.saveActive(true, { settledOnly: true });
  }

  /** Reset the live state of an empty draft that is kept for the next conversation. */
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

  // ---- provider events -----------------------------------------------------------------------

  onEvent(event, source = this.adapter) {
    // Stale callbacks from a disposed or replaced adapter must not mutate this conversation.
    if (source !== this.adapter) return;
    // Defense in depth: an event that names a different provider session is not this conversation.
    const providerId = this.conversation.providerSessionId;
    if (providerId && event?.sessionId && event.sessionId !== providerId) return;
    // Before a conversation has a session there is nothing to disconnect from. Whatever was
    // waiting on Cursor (the first message or a restore) reports its own failure, and the next
    // attempt starts a fresh handshake.
    if (event?.type === "provider_disconnected" && this.sessions.length === 0) return;
    // Provider replay during session/load must not append bubbles, mark unread, or look like a turn.
    if (event?.type === "history_replay") {
      this.hooks.publish();
      return;
    }
    // An unpromoted restore: load-time noise must not drive turn UI.
    if (this.lifecycle === "restoring" && RESTORE_NOISE.has(event?.type)) return;
    const wasInFlight = this.turnInFlight();
    this.pet = petAnimationForEvent(this.pet, event);
    this.phase = panelPhaseForEvent(this.phase, event);
    // Streamed text and tool updates are not in a background snapshot (architecture §14.2).
    let backgroundVisible = event?.type !== "assistant_delta" && event?.type !== "tool_started" && event?.type !== "tool_updated";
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
        if (finished) this.hooks.armPreview(finished);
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
        if (this.lifecycle === "live") this.lifecycle = "disconnected";
        this.noteRunError(DIAGNOSTIC.disconnected);
        this.queued = 0;
        if (!this.hooks.isClosed() && this.conversation.status === "active") {
          this.markWaitingUnsent();
          this.conversation.status = wasInFlight ? "interrupted" : "ended";
          this.touch();
          this.persist(true);
        }
        this.hooks.onDisconnected(this);
        backgroundVisible = true;
        break;
      default:
        break;
    }
    this.hooks.publish({ visible: backgroundVisible, runtime: this });
  }

  // ---- messages ------------------------------------------------------------------------------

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
