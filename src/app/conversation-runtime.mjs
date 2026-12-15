// @ts-nocheck -- not type-clean yet; remove this line once `npm run typecheck` passes without it (see tsconfig.core.json).
import { randomUUID } from "node:crypto";
import { TurnQueue } from "../session/turn-queue.mjs";
import { READ_NOT_SAVED } from "./controller-messages.mjs";
import { CONVERSATION_VERSION, DEFAULT_TITLE, MAX_UNREAD, isReadableReply, titleFromText } from "./conversation-record.mjs";
import { activityLabel } from "./messages.mjs";
import { panelPhaseForEvent, petAnimationForEvent } from "./pet-state.mjs";
import * as approvals from "./runtime-approvals.mjs";
import { DIAGNOSTIC, fromProvider, stopReasonText, unsentError } from "./runtime-diagnostics.mjs";
import * as live from "./runtime-messages.mjs";
import { sanitizeUserText } from "./text.mjs";

export { PERMISSION_REJECTION_EXPLANATION, permissionExplanation } from "./runtime-approvals.mjs";
export { DIAGNOSTIC, fromProvider, unsentError } from "./runtime-diagnostics.mjs";

/**
 * The conversation the composer talks to. It becomes a saved record once its
 * first message reaches Cursor. A new draft always gets a new id and never
 * carries an earlier provider session id.
 */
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
 * and the one Cursor adapter it owns (`docs/design.md`, "Sessions").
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
     * Finished replies of this conversation the person has not seen yet, in arrival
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
     * Requests waiting for the person, oldest first. Each keeps the conversation,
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
      || live.hasMessageInFlight(this);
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
    live.trimMessages(this);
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
      live.trimMessages(this);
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

  // ---- approvals ---------------------------------------------------------------

  /** Waiting requests of this conversation, as the panel shows them. */
  approvalsSnapshot() {
    return approvals.approvalsSnapshot(this);
  }

  waitingApprovals() {
    return approvals.waitingApprovals(this);
  }

  findApproval(requestId) {
    return this.approvals.find((entry) => entry.requestId === requestId) ?? null;
  }

  forgetApproval(requestId) {
    this.approvals = this.approvals.filter((entry) => entry.requestId !== requestId);
  }

  /** Deny every waiting request of this conversation for one reason. */
  denyApprovals(reason) {
    approvals.denyApprovals(this, reason);
  }

  // ---- unread ------------------------------------------------------------------

  noteUnread(id) {
    this.unread.delete(id);
    this.unread.add(id);
    while (this.unread.size > MAX_UNREAD) this.unread.delete(this.unread.values().next().value);
  }

  /**
   * Mark replies of this conversation read, and say so only once the conversation file has it
   *. Until then the replies stay unread on screen; every copy saved
   * meanwhile already leaves them out. If the write fails they stay unread, the newest copy is
   * saved again with them unread, and this rejects. Reading is not activity: `updatedAt` (and the
   * History order) is unchanged. Without a store there is no disk to wait for.
   */
  async commitActiveRead(messageIds) {
    const wanted = [...new Set(messageIds)];
    const conversationId = this.conversation.id;
    // A reply whose read is being confirmed (by this surface, another one, or another waiter's
    // retry) is not done yet. Join every such confirmation until none of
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
      // The runtime was retired while this waited: its last copy kept these replies unread unless
      // a confirmation already landed. Read them there, through the store, and report that result.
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

  /** Save `record` (with `ids` read) and apply the outcome. Rejects with `READ_NOT_SAVED` if it failed. */
  async confirmActiveRead(record, ids) {
    const conversationId = record.id;
    try {
      await this.store.saveConfirmed(record);
    } catch {
      if (!this.retired) {
        for (const id of ids) this.readPending.delete(id);
        // The failed copy said "read"; save one that says what is true (already shown unread).
        this.persist(false);
      }
      // An ended conversation was saved with these unread, so nothing is left to undo. The store
      // raised the save notice; the page gets DeskPet's own message, never the OS's error text.
      throw new Error(READ_NOT_SAVED);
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
   * get. The confirmation applies its own outcome afterwards.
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

  /** The turn never finished. Its partial reply stays, and nothing waiting is sent later. */
  markInterrupted() {
    live.markInterrupted(this);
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
    // Streamed text and tool updates are not in a background snapshot (`docs/design.md`, "Focus and the snapshot").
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
        live.upsertTool(this, event);
        this.activity = activityLabel(event);
        this.persist(false);
        break;
      case "permission_requested":
        approvals.noteRequest(this, event, source);
        break;
      case "permission_decided":
        approvals.noteDecision(this, event);
        break;
      case "run_started": {
        this.tools = [];
        this.activity = null;
        // Queued instructions go out in order, so this turn belongs to the oldest one.
        const sent = live.oldestQueued(this);
        if (sent) sent.status = "complete";
        live.beginAssistant(this);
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
        const dropped = live.oldestQueued(this);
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
        this.noteRunError(stopReasonText(event.stopReason));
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
          live.markWaitingUnsent(this);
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
    return live.pushUserMessage(this, text, status);
  }

  removeMessage(id) {
    live.removeMessage(this, id);
  }

  streamingAssistant() {
    return live.streamingAssistant(this);
  }

  appendAssistantDelta(text) {
    live.appendAssistantDelta(this, text);
  }

  finishAssistant(status) {
    return live.finishAssistant(this, status);
  }
}
