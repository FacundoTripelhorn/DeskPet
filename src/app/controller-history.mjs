/**
 * History in the controller: loading it once, showing a saved conversation read-only, and the
 * person's rename and remove. None of it starts, cancels or ends a Cursor session: a running
 * turn keeps running while another conversation is on screen.
 */
import { SAVE_FAILED, SHUTTING_DOWN } from "./controller-messages.mjs";
import { TitleSource } from "./conversation-status.mjs";
import { HistoryStatus } from "./conversation-load.mjs";
import { NOT_IN_HISTORY, RECORD_UNREADABLE } from "./conversation-writes.mjs";
import { asApp } from "./manager-views.mjs";
import { Lifecycle } from "./runtime-records.mjs";

export const HISTORY_SKIPPED = "Some saved conversations could not be read and were left out of History.";
export const HISTORY_UNREADABLE = "DeskPet could not read its saved conversations.";
export const REMOVE_CURRENT = "This is the current conversation. Start a new conversation first, then remove this one.";
/** Why a pending Continue is dropped; only for the reader of the code. */
const SELECTION_CHANGED = "selection changed";
const CONVERSATION_REMOVED = "conversation removed";

/**
 * @typedef {import("./controller.mjs").DeskPetController} Controller
 * @typedef {import("./conversation-runtime.mjs").ConversationRuntime} ConversationRuntime
 * @typedef {import("./conversation-store.mjs").ConversationStore} ConversationStore
 */

/**
 * The store, when it still has this conversation.
 * @param {Controller} controller
 * @param {string} id
 * @returns {ConversationStore}
 */
function requireRecord(controller, id) {
  const store = controller.store;
  if (!store?.has(id)) throw new Error(NOT_IN_HISTORY);
  return store;
}

/**
 * Load History once; every caller shares the one read. The previous selection is shown again,
 * read-only, only when the person has not started a new conversation in the meantime.
 * @param {Controller} controller
 * @returns {Promise<void>}
 */
export function readHistoryOnce(controller) {
  if (controller.historyLoading) return controller.historyLoading;
  controller.historyLoading = readHistory(controller);
  return controller.historyLoading;
}

/** @param {Controller} controller */
async function readHistory(controller) {
  const store = /** @type {ConversationStore} */ (controller.store);
  /** @type {{ status: string, selectedId: string | null }} */
  let result;
  try {
    result = await store.load();
  } catch {
    // The store keeps the unreadable files; History says it could not read them.
    result = { status: HistoryStatus.UNREADABLE, selectedId: null };
  }
  controller.historyLoaded = true;
  if (result.status === HistoryStatus.UNREADABLE) controller.historyNotice = HISTORY_UNREADABLE;
  else if ((store.skipped ?? 0) > 0) controller.historyNotice = HISTORY_SKIPPED;
  const selected = result.selectedId;
  if (selected && selected !== controller.runtime.conversation.id && canRestoreSelection(controller)) {
    const token = ++controller.viewToken;
    const record = await store.read(selected);
    if (record && token === controller.viewToken && canRestoreSelection(controller)) {
      controller.viewing = record;
      controller.notePanelShown();
    }
  }
  if (!controller.closed) controller.publish();
}

/**
 * The saved selection may come back only onto an untouched draft.
 * @param {Controller} controller
 */
export function canRestoreSelection(controller) {
  const runtime = controller.runtime;
  return !controller.closed
    && !controller.viewing
    && runtime.messages.length === 0
    && runtime.sessions.length === 0
    && !controller.sessionInit
    && !controller.shownSetup();
}

/**
 * Show a saved conversation, or `null` for the active one. Selecting away from a pending
 * Continue abandons that restore attempt.
 * @param {Controller} controller
 * @param {string | null} id
 */
export async function selectConversation(controller, id) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  if (id && id !== controller.runtime.conversation.id) {
    const live = controller.focusTarget(id);
    if (live) return focusLive(controller, id, live);
  }
  if (id === null || id === controller.runtime.conversation.id) {
    controller.viewToken += 1;
    controller.abandonResume(SELECTION_CHANGED);
    return showCurrent(controller);
  }
  const store = requireRecord(controller, id);
  const token = ++controller.viewToken;
  if (controller.resume && controller.resume.conversationId !== id) controller.abandonResume(SELECTION_CHANGED);
  const record = await store.read(id);
  if (token !== controller.viewToken || controller.closed) return controller.snapshot();
  // Continue may have promoted this id while the History read was still pending.
  if (id === controller.runtime.conversation.id) return showCurrent(controller);
  if (!record) {
    controller.publish();
    throw new Error(RECORD_UNREADABLE);
  }
  controller.viewing = record;
  store.setSelected(id);
  controller.notePanelShown();
  controller.publish();
  return controller.snapshot();
}

/**
 * Presentation only: focus moves to a live runtime. Opening a disconnected row drops it from
 * Active now.
 * @param {Controller} controller
 * @param {string} id
 * @param {ConversationRuntime} live
 */
function focusLive(controller, id, live) {
  controller.viewToken += 1;
  if (controller.resume && controller.resume.conversationId !== id) controller.abandonResume(SELECTION_CHANGED);
  controller.viewing = null;
  controller.runtime = live;
  if (live.lifecycle === Lifecycle.DISCONNECTED) {
    controller.disconnectedRuntimes = controller.disconnectedRuntimes.filter((runtime) => runtime !== live);
  }
  controller.notePanelShown();
  controller.store?.setSelected(id);
  controller.publish();
  return controller.snapshot();
}

/** @param {Controller} controller */
function showCurrent(controller) {
  closeViewing(controller);
  controller.publish();
  return controller.snapshot();
}

/**
 * Stop showing a saved conversation; the selection becomes the focused one again.
 * @param {Controller} controller
 */
export function closeViewing(controller) {
  const had = controller.viewing != null;
  controller.viewing = null;
  controller.store?.setSelected(controller.selectedConversationId());
  if (had) controller.notePanelShown();
}

/**
 * @param {ConversationRuntime} runtime
 * @param {string} title
 */
function renameLive(runtime, title) {
  runtime.conversation.title = title;
  runtime.conversation.titleSource = TitleSource.USER;
  runtime.saveActive(true);
}

/**
 * Rename a conversation: a live one through its runtime, a saved one in the store.
 * @param {Controller} controller
 * @param {string} id
 * @param {string} title
 */
export async function renameConversation(controller, id, title) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  const store = requireRecord(controller, id);
  const live = controller.trackedRuntimes().find((runtime) => runtime.conversation.id === id
    && (runtime === controller.runtime || controller.manager.runtimes.has(id)));
  if (live) renameLive(live, title);
  else {
    await controller.trackHistoryWrite(id, store.rename(id, title));
    // Continue may have promoted this row while the rename was still writing.
    if (controller.runtime.conversation.id === id) renameLive(controller.runtime, title);
  }
  if (controller.viewing?.id === id) controller.viewing = { ...controller.viewing, title, titleSource: TitleSource.USER };
  controller.publish();
  return controller.snapshot();
}

/**
 * Remove DeskPet's local copy of a saved conversation. The Cursor session, project folders, and
 * other conversations are not touched. The current conversation is refused so a later autosave
 * cannot bring it back.
 * @param {Controller} controller
 * @param {string} id
 */
export async function deleteConversation(controller, id) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  const managed = controller.manager.runtimes.get(id);
  const held = managed ? asApp(managed) : null;
  // An in-flight Continue owns a runtime before it is promoted. Removing that saved
  // conversation must still cancel the restore (it is not the current chat).
  const unpromotedRestore = held != null && held === controller.restoreRuntime && held !== controller.runtime;
  if (!unpromotedRestore && (id === controller.runtime.conversation.id || held)) throw new Error(REMOVE_CURRENT);
  // A process that already exited is not the current conversation once another one is focused.
  // Drop it so a later save cannot put the History row back.
  controller.disconnectedRuntimes = controller.disconnectedRuntimes.filter((runtime) => {
    if (runtime.conversation.id !== id || runtime === controller.runtime) return true;
    runtime.retired = true;
    return false;
  });
  const store = requireRecord(controller, id);
  // Removing the conversation being restored must cancel promotion; otherwise a late
  // session/load would recreate the deleted History entry from the in-memory record.
  if (controller.resume?.conversationId === id) controller.abandonResume(CONVERSATION_REMOVED);
  await store.remove(id);
  if (controller.viewing?.id === id) {
    controller.viewToken += 1;
    closeViewing(controller);
  }
  controller.publish();
  return controller.snapshot();
}

/**
 * Show the "could not save" notice while the store's writes fail, and clear it when one
 * succeeds. It publishes only when the notice changes: a write that keeps failing changes
 * nothing a page shows, and a publish would make pages re-check and retry for no reason.
 * @param {Controller} controller
 */
export function watchSaves(controller) {
  const store = controller.store;
  if (!store) return;
  store.onWriteError = () => {
    if (controller.saveNotice === SAVE_FAILED) return;
    controller.saveNotice = SAVE_FAILED;
    controller.publish();
  };
  store.onWriteOk = () => {
    if (!controller.saveNotice) return;
    controller.saveNotice = null;
    controller.publish();
  };
}
