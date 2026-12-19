/**
 * The snapshot the renderer draws from: the focused conversation, History, unread replies,
 * requests waiting elsewhere, and the saved conversation being viewed. Reading it changes nothing.
 */
import { checkingCursor } from "./controller-status.mjs";
import { shownContext } from "./controller-context.mjs";
import { DEFAULT_TITLE } from "./conversation-record.mjs";
import { Lifecycle } from "./conversation-runtime.mjs";
import { choosingFolder } from "./folder-choice.mjs";
import { walkFacing, walkGait } from "./pet-walking.mjs";
import { conversationPet, desktopPet } from "./pet-state.mjs";
import { settingsSnapshot } from "./controller-settings.mjs";
import { shortcutsSnapshot } from "./controller-shortcuts.mjs";
import { resumeSnapshotFor } from "./resume-availability.mjs";

/** A held runtime in one of these has no process running for it. */
/** @type {Set<string | undefined>} */
const NOT_RUNNING = new Set([Lifecycle.DISCONNECTED, Lifecycle.RELEASED, Lifecycle.DRAFT]);
const STATUS_ERROR = "status";
const RUN_ERROR = "run";

/**
 * @typedef {import("./controller.mjs").DeskPetController} Controller
 * @typedef {import("./conversation-runtime.mjs").ConversationRuntime} ConversationRuntime
 * @typedef {{ id: string, title: string, count: number, current: boolean }} UnreadRow
 */

/**
 * Dinosaurio's state across every live conversation, or the focused one's while none is live,
 * with the folder search and the attentive pose the desktop adds (docs/interface.md 7.2).
 * @param {Controller} controller
 * @returns {string}
 */
export function summaryPet(controller) {
  return desktopSummary(controller, walkGait(controller));
}

/**
 * What Dinosaurio would show if he were not out for a walk: a walk goes on only while this
 * stays the resting state it started from (src/main/pet-walking.ts).
 * @param {Controller} controller
 * @returns {string}
 */
export function petBesideWalk(controller) {
  return desktopSummary(controller, null);
}

/**
 * @param {Controller} controller
 * @param {import("../pet/catalog.mjs").Gait | null} gait
 */
function desktopSummary(controller, gait) {
  const runtimes = controller.trackedRuntimes();
  /** @type {string[]} */
  const pets = [];
  for (const row of controller.liveRows()) {
    const runtime = runtimes.find((candidate) => candidate.conversation.id === row.conversationId);
    if (runtime?.pet) pets.push(conversationPet(runtime.pet, runtime.setup != null));
  }
  if (pets.length === 0) pets.push(conversationPet(controller.runtime.pet, controller.runtime.setup != null));
  const attentive = controller.panelOpen || controller.quickBubbleOpen;
  const viewing = controller.panelOpen && controller.viewing != null;
  return desktopPet(pets, { choosingFolder: choosingFolder(controller), attentive, viewing, gait });
}

/**
 * Every conversation with unread replies, newest first, and how many replies that is in all.
 * The active conversation counts from memory; saved ones from the store's list, so nothing
 * here reads a file. Desktop previews have no say: turning them off hides no unread reply.
 * @param {Controller} controller
 * @returns {{ total: number, conversations: UnreadRow[] }}
 */
export function unreadSummary(controller) {
  const runtime = controller.runtime;
  const held = controller.trackedRuntimes().filter((candidate) => !candidate.retired);
  const liveIds = new Set(held.map((candidate) => candidate.conversation.id));
  /** @type {Array<UnreadRow & { at: number }>} */
  const rows = [];
  for (const summary of controller.store?.list() ?? []) {
    const count = summary.unreadCount ?? 0;
    if (liveIds.has(summary.id) || !(count > 0)) continue;
    rows.push({ id: summary.id, title: summary.title, count, current: false, at: summary.updatedAt });
  }
  for (const candidate of held) {
    if (candidate.unread.size === 0) continue;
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

/**
 * History's rows: every saved conversation, with the focused one's live status and unread count.
 * @param {Controller} controller
 * @param {boolean} live whether the focused conversation has an active session
 */
export function historyItems(controller, live) {
  const store = controller.store;
  if (!store) return [];
  const runtime = controller.runtime;
  return store.list().map((summary) => {
    const current = summary.id === runtime.conversation.id;
    const held = controller.manager.runtimes.get(summary.id);
    const running = Boolean(held && !NOT_RUNNING.has(held.lifecycle));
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

/**
 * The saved conversation shown read-only, with its Continue state, or null.
 * @param {Controller} controller
 */
export function viewingSnapshot(controller) {
  const record = controller.viewing;
  if (!record) return null;
  const resume = resumeSnapshotFor(record, controller.resume);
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
 * The History row the panel marks as selected: the viewed record, or the focused conversation once saved.
 * @param {Controller} controller
 * @returns {string | null}
 */
export function selectedConversationId(controller) {
  if (controller.viewing) return controller.viewing.id;
  const id = controller.runtime.conversation.id;
  return controller.store?.has(id) ? id : null;
}

/**
 * Desktop attention for waiting requests. `count` drives the "!" badge; `desktop` the "Needs
 * you" bubble, which shows only while neither the panel nor the Quick Bubble is open (each shows
 * the request itself) and desktop previews are on. Neither can answer anything: both open the panel.
 * @param {Controller} controller
 */
export function needsYouSnapshot(controller) {
  const count = controller.trackedRuntimes().reduce((sum, runtime) => sum + runtime.waitingApprovals(), 0);
  const elsewhere = !controller.panelOpen && !controller.quickBubbleOpen && !controller.petHidden;
  return { count, desktop: count > 0 && elsewhere && controller.prefs.settings.desktopPreviews };
}

/**
 * The focused conversation's own part of the snapshot.
 * @param {Controller} controller
 * @param {ConversationRuntime} runtime
 */
function conversationPart(controller, runtime) {
  const active = runtime.activeSession();
  return {
    sessions: runtime.sessions.map((session) => ({ ...session })),
    activeSessionId: active?.deskpetSessionId ?? null,
    phase: runtime.phase,
    messages: runtime.messages.map((message) => ({ ...message, ...(message.steps ? { steps: message.steps.map((step) => ({ ...step })) } : {}) })),
    activity: runtime.activity,
    tools: runtime.tools.map((tool) => ({ ...tool })),
    permissions: runtime.permissions.map((item) => ({ ...item })),
    approvals: runtime.approvalsSnapshot(),
    queued: runtime.queued,
    queueNote: runtime.queueNote,
    error: runtime.error,
    errorKind: runtime.error ? (runtime.statusError ? STATUS_ERROR : RUN_ERROR) : null,
    conversation: {
      id: runtime.conversation.id,
      title: runtime.conversation.title,
      status: runtime.conversationStatus(),
      live: Boolean(active),
      saved: Boolean(controller.store?.has(runtime.conversation.id)),
      unreadMessageIds: [...runtime.unread],
    },
    focusedConversationId: runtime.conversation.id,
  };
}

/**
 * Everything the renderer shows, as plain copies.
 * @param {Controller} controller
 */
export function snapshot(controller) {
  const runtime = controller.runtime;
  const shown = shownContext(controller);
  const { used, maxLiveSessions: limit } = controller.manager;
  return {
    cli: { ...controller.cli },
    checkingCursor: checkingCursor(controller),
    auth: { ...controller.auth },
    projectDirectory: shown.projectDirectory,
    context: shown.context,
    setup: controller.shownSetup(),
    pet: summaryPet(controller),
    petFacing: walkFacing(controller),
    speechPreview: controller.speechPreview ? { ...controller.speechPreview } : null,
    settings: settingsSnapshot(controller),
    shortcuts: shortcutsSnapshot(controller),
    firstRun: { helpDismissed: controller.helpDismissed },
    needsYou: needsYouSnapshot(controller),
    panelOpen: controller.panelOpen,
    quickBubbleOpen: controller.quickBubbleOpen,
    petPosition: controller.petPosition ? { ...controller.petPosition } : null,
    ...conversationPart(controller, runtime),
    viewing: viewingSnapshot(controller),
    selectedConversationId: selectedConversationId(controller),
    history: { loaded: controller.historyLoaded, items: historyItems(controller, Boolean(runtime.activeSession())) },
    unread: unreadSummary(controller),
    storageNotice: controller.saveNotice ?? controller.historyNotice,
    capacity: { used, limit },
    capacityRefused: controller.capacityRefusal.shown(runtime, { viewing: Boolean(controller.viewing), used, limit }),
    live: controller.liveRows(),
  };
}
