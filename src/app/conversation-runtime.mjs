import { randomUUID } from "node:crypto";
import { TurnQueue } from "../session/turn-queue.mjs";
import { ConversationStatus } from "./conversation-status.mjs";
import { PanelPhase, PetAnimation } from "./pet-state.mjs";
import * as approvals from "./runtime-approvals.mjs";
import { applyEvent } from "./runtime-events.mjs";
import { withDefaults } from "./runtime-hooks.mjs";
import * as live from "./runtime-messages.mjs";
import * as prompts from "./runtime-prompts.mjs";
import * as reads from "./runtime-reads.mjs";
import * as records from "./runtime-records.mjs";
import { Lifecycle } from "./runtime-records.mjs";

export { PERMISSION_REJECTION_EXPLANATION, permissionExplanation } from "./runtime-approvals.mjs";
export { DIAGNOSTIC, fromProvider, unsentError } from "./runtime-diagnostics.mjs";
export { Lifecycle, draftConversation } from "./runtime-records.mjs";


/**
 * @typedef {import("../providers/cursor/adapter.mjs").CursorAdapter} RuntimeAdapter
 * @typedef {import("./conversation-record.mjs").Conversation} Conversation
 * @typedef {import("./conversation-record.mjs").ConversationContext} ConversationContext
 * @typedef {import("./runtime-messages.mjs").LiveMessage} LiveMessage
 * @typedef {import("./runtime-messages.mjs").LiveTool} LiveTool
 * @typedef {import("./runtime-approvals.mjs").Approval} Approval
 * @typedef {import("./runtime-approvals.mjs").PermissionRow} PermissionRow
 * @typedef {import("./runtime-approvals.mjs").PendingPermission} PendingPermission
 * @typedef {import("./runtime-records.mjs").RuntimeSession} RuntimeSession
 * @typedef {import("./runtime-records.mjs").BoundSession} BoundSession
 * @typedef {import("./runtime-events.mjs").RuntimeEvent} RuntimeEvent
 * @typedef {import("./runtime-hooks.mjs").RuntimeOptions} RuntimeOptions
 */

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
  /** @param {RuntimeOptions} [options] */
  constructor({ store = null, now = Date.now, hooks = {}, conversation = null } = {}) {
    /** This runtime instance. A later Continue of the same conversation gets a new one. */
    this.runtimeId = randomUUID();
    this.store = store;
    this.now = now;
    this.hooks = withDefaults(hooks);
    /** @type {string} */ this.lifecycle = Lifecycle.DRAFT;
    /** In-flight session start for this runtime only. @type {Promise<unknown> | null} */
    this.sessionInit = null;
    /** The stage while this runtime's own setup runs. @type {import("./controller-start.mjs").SetupStage | null} */
    this.setup = null;
    /** True once the controller no longer shows this as its current conversation. */
    this.retired = false;
    /** @type {RuntimeAdapter | null} */ this.adapter = null;
    /** @type {TurnQueue | null} */ this.queue = null;
    /** @type {(() => unknown) | null} */ this.unsubscribe = null;
    this.conversation = conversation ?? records.draftConversation();
    /** @type {RuntimeSession[]} */ this.sessions = [];
    /** @type {string} */ this.phase = PanelPhase.IDLE;
    /** @type {string} */ this.pet = PetAnimation.IDLE;
    /** @type {LiveMessage[]} */ this.messages = [];
    /** @type {Set<string>} */ this.removedMessageIds = new Set();
    /**
     * Finished replies the person has not seen yet, in arrival order. Only `run_completed` adds
     * one; only a real view on a focused surface, or "Mark as read", removes one.
     * @type {Set<string>}
     */
    this.unread = new Set();
    /**
     * Read replies whose saved copy is not confirmed yet, each with the promise its confirmation
     * settles. Every copy saved meanwhile leaves them out (runtime-reads.mjs).
     * @type {Map<string, Promise<void> | null>}
     */
    this.readPending = new Map();
    this.assistantRaw = "";
    /** @type {string | null} */ this.activity = null;
    /** @type {LiveTool[]} */ this.tools = [];
    /** @type {PermissionRow[]} */ this.permissions = [];
    /** @type {PendingPermission | null} */ this.pendingPermission = null;
    /** Requests waiting for the person, oldest first (runtime-approvals.mjs). @type {Approval[]} */
    this.approvals = [];
    this.queued = 0;
    /** @type {string | null} */ this.queueNote = null;
    /** @type {string | null} */ this.error = null;
    this.statusError = false;
  }

  // ---- adapter ownership (called by the SessionManager only) ------------------------------

  /**
   * Bind the adapter the manager created for this runtime and listen to it alone.
   * @param {RuntimeAdapter} adapter
   * @param {{ restoring?: boolean }} [options]
   */
  bindAdapter(adapter, { restoring = false } = {}) {
    if (this.adapter) throw new Error("This conversation already has a Cursor process.");
    this.adapter = adapter;
    this.queue = new TurnQueue(adapter);
    this.unsubscribe = adapter.subscribe((event) => this.onEvent(event, adapter));
    this.lifecycle = restoring ? Lifecycle.RESTORING : Lifecycle.CONNECTING;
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
    if (this.lifecycle === Lifecycle.CONNECTING) this.lifecycle = Lifecycle.DRAFT;
    else if (this.lifecycle !== Lifecycle.DRAFT) this.lifecycle = Lifecycle.RELEASED;
    return adapter;
  }

  /** Whether the adapter is bound to a provider session or holds a reservation for one. */
  hasBoundSlot() {
    return Boolean(this.adapter && !this.adapter.disposed && (this.adapter.sessionId || this.adapter.sessionReservation));
  }

  // ---- status ------------------------------------------------------------------------------

  conversationStatus() {
    if (this.sessions.some((session) => session.active)) return ConversationStatus.ACTIVE;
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
    return Boolean(this.adapter?.busy) || this.phase === PanelPhase.WORKING || this.phase === PanelPhase.STALLED || live.hasMessageInFlight(this);
  }

  sessionBusy() {
    return Boolean(this.adapter?.sessionId || this.adapter?.busy || this.adapter?.sessionReservation || this.phase === PanelPhase.WORKING);
  }

  /** @param {string} reason */
  noteStatusError(reason) {
    if (this.sessionBusy()) return;
    this.error = reason;
    this.statusError = true;
  }

  /** @param {string} reason */
  noteRunError(reason) {
    this.error = reason;
    this.statusError = false;
  }

  clearStatusError() {
    if (!this.statusError || this.sessionBusy()) return;
    this.error = null;
    this.statusError = false;
  }

  // ---- session start and restore (runtime-records.mjs) -------------------------------------

  /** @param {BoundSession & { context: ConversationContext }} started */
  markSessionStarted(started) {
    return records.markSessionStarted(this, started);
  }

  /** @param {Conversation} source @param {BoundSession} bound */
  promoteFromRecord(source, bound) {
    records.promoteFromRecord(this, source, bound);
  }

  // ---- prompts, queue, cancel (runtime-prompts.mjs) ----------------------------------------

  /** @param {RuntimeSession} session @param {string} text @param {LiveMessage | null} [pending] */
  submitPrompt(session, text, pending) {
    return prompts.submitPrompt(this, session, { text, pending });
  }

  /** @param {string} id */
  removeQueuedMessage(id) {
    prompts.removeQueuedMessage(this, id);
  }

  /** Stop the current turn of this conversation only. */
  cancel() {
    const session = this.activeSession();
    if (!session || !this.adapter?.sessionId) throw new Error("No running Cursor session to cancel.");
    this.adapter.cancel(session.providerSessionId);
  }

  // ---- approvals (runtime-approvals.mjs) ---------------------------------------------------

  approvalsSnapshot() {
    return approvals.approvalsSnapshot(this);
  }

  waitingApprovals() {
    return approvals.waitingApprovals(this);
  }

  /** @param {string} requestId */
  findApproval(requestId) {
    return this.approvals.find((entry) => entry.requestId === requestId) ?? null;
  }

  /** @param {string} requestId */
  forgetApproval(requestId) {
    this.approvals = this.approvals.filter((entry) => entry.requestId !== requestId);
  }

  /** @param {string} reason */
  denyApprovals(reason) {
    approvals.denyApprovals(this, reason);
  }

  // ---- unread (runtime-reads.mjs) ----------------------------------------------------------

  /** @param {string[]} messageIds */
  commitActiveRead(messageIds) {
    return reads.commitActiveRead(this, messageIds);
  }

  /** @param {number} ms */
  settleReads(ms) {
    return reads.settleReads(this, ms);
  }

  /** @param {string[] | null} messageIds */
  applyStoredRead(messageIds) {
    reads.applyStoredRead(this, messageIds);
  }

  // ---- persistence (runtime-records.mjs) ---------------------------------------------------

  /** @param {boolean} immediate @param {{ settledOnly?: boolean }} [options] */
  saveActive(immediate, options = {}) {
    records.saveActive(this, immediate, options);
  }

  persist(immediate = false) {
    if (this.hooks.isClosed()) return;
    records.saveActive(this, immediate);
  }

  touch() {
    this.conversation.updatedAt = Date.now();
  }

  endConversation() {
    records.endConversation(this);
  }

  /** The turn never finished. Its partial reply stays, and nothing waiting is sent later. */
  markInterrupted() {
    live.markInterrupted(this);
  }

  /**
   * One normalized event from the adapter (runtime-events.mjs).
   * @param {RuntimeEvent | null | undefined} event
   * @param {RuntimeAdapter | null} [source]
   */
  onEvent(event, source = this.adapter) {
    applyEvent(this, event, source);
  }

  // ---- messages (runtime-messages.mjs) -----------------------------------------------------

  /** @param {string} text @param {string} [status] */
  pushUserMessage(text, status) {
    return live.pushUserMessage(this, text, status);
  }

  /** @param {string} id */
  removeMessage(id) {
    live.removeMessage(this, id);
  }
}
