/**
 * What the person sees on the desktop: the panel, the Quick Bubble, Dinosaurio's place and
 * visibility, and the short reply preview. All of it is presentation only: none of it creates a
 * session, starts Cursor, cancels a turn or touches the queue.
 */
import { Settle } from "../providers/cursor/adapter-permissions.mjs";
import { SHUTTING_DOWN } from "./controller-messages.mjs";
import { unsentError } from "./conversation-runtime.mjs";
import { speechPreviewText } from "./messages.mjs";
import { validateMove } from "./validate.mjs";

export const BUBBLE_CLOSED = "The Quick Bubble is closed. Click Dinosaurio to open it.";

/**
 * @typedef {import("./controller.mjs").DeskPetController} Controller
 * @typedef {import("./conversation-runtime.mjs").ConversationRuntime} ConversationRuntime
 * @typedef {{ id: string, content?: unknown }} PreviewMessage
 */

/**
 * Open or close the panel. The panel and the Quick Bubble show the same conversation, so only
 * one is ever open.
 * @param {Controller} controller
 * @param {unknown} open
 */
export function setPanelOpen(controller, open) {
  const next = open === true;
  const changed = next !== controller.panelOpen;
  controller.panelOpen = next;
  if (next) {
    controller.quickBubbleOpen = false;
    clearSpeechPreview(controller);
  }
  if (changed) controller.notePanelShown();
  controller.publish();
  return controller.snapshot();
}

/**
 * Show or hide the Quick Bubble, so dismissing it can never stop work that is running. It
 * cannot open while the panel is open or Dinosaurio is put away, and opening it replaces the
 * short reply preview, because the bubble already shows the reply.
 * @param {Controller} controller
 * @param {unknown} open
 */
export function setQuickBubbleOpen(controller, open) {
  if (controller.closed) return controller.snapshot();
  const next = open === true && !controller.panelOpen && !controller.petHidden;
  if (next === controller.quickBubbleOpen) return controller.snapshot();
  controller.quickBubbleOpen = next;
  if (next) clearSpeechPreview(controller);
  controller.publish();
  return controller.snapshot();
}

/**
 * The pet window may send and stop only through a bubble the person can see.
 * @param {Controller} controller
 */
export function assertQuickBubbleOpen(controller) {
  if (!controller.quickBubbleOpen) throw unsentError(BUBBLE_CLOSED);
}

/**
 * Dinosaurio was dragged to a new place.
 * @param {Controller} controller
 * @param {unknown} position
 */
export function movePet(controller, position) {
  notePetOrigin(controller, position);
  controller.publish();
  return controller.snapshot();
}

/**
 * The person put Dinosaurio away. A reply that finishes while he is hidden is not previewed
 * later, and nothing on screen can show a waiting request any more, so every one is denied. The
 * session, any running turn, and the conversation are untouched.
 * @param {Controller} controller
 * @param {unknown} hidden
 */
export function setPetHidden(controller, hidden) {
  const next = hidden === true;
  if (next === controller.petHidden) return controller.snapshot();
  controller.petHidden = next;
  if (next) {
    controller.quickBubbleOpen = false;
    clearSpeechPreview(controller);
    for (const runtime of controller.trackedRuntimes()) runtime.denyApprovals(Settle.HIDDEN);
  }
  controller.publish();
  return controller.snapshot();
}

/**
 * Remember where Dinosaurio is. Returns whether he moved.
 * @param {Controller} controller
 * @param {unknown} position
 */
export function notePetOrigin(controller, position) {
  const next = validateMove(position);
  const same = controller.petPosition?.x === next.x && controller.petPosition?.y === next.y;
  controller.petPosition = next;
  return !same;
}

/**
 * Open the panel on the newest conversation with an unread reply: the tray's route to it, even
 * while Dinosaurio is hidden. `elsewhere` (the Quick Bubble's "Open") skips the active
 * conversation, which the bubble itself shows. Opening reads nothing by itself.
 * @param {Controller} controller
 * @param {{ elsewhere?: boolean }} [options]
 */
export async function openUnread(controller, { elsewhere = false } = {}) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  const target = controller.unreadSummary().conversations.find((row) => !elsewhere || !row.current) ?? null;
  if (target) await controller.selectConversation(target.current ? null : target.id);
  return setPanelOpen(controller, true);
}

/**
 * Open the panel on the focused conversation itself (the desktop problem bubble's "Open"): a
 * saved conversation being viewed gives way, so the problem is what the panel shows. It starts,
 * resumes and reconnects nothing.
 * @param {Controller} controller
 */
export function showFocusedConversation(controller) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  if (controller.viewing) {
    controller.viewToken += 1;
    controller.closeViewing();
  }
  return setPanelOpen(controller, true);
}

/** @param {Controller} controller */
export function clearSpeechPreview(controller) {
  if (controller.previewTimer) {
    clearTimeout(controller.previewTimer);
    controller.previewTimer = null;
  }
  controller.speechPreview = null;
}

/**
 * Show a short preview of a finished reply beside Dinosaurio, for `previewMs`, only when no
 * panel or bubble shows it already and previews are on.
 * @param {Controller} controller
 * @param {PreviewMessage | null | undefined} message
 * @param {ConversationRuntime | null} runtime
 */
export function armSpeechPreview(controller, message, runtime) {
  if (runtime && runtime !== controller.runtime) return;
  clearSpeechPreview(controller);
  if (controller.panelOpen || controller.quickBubbleOpen || controller.petHidden || !controller.prefs.settings.desktopPreviews) return;
  const text = speechPreviewText(message?.content);
  if (!text || !message) return;
  controller.speechPreview = { messageId: message.id, text, conversationId: runtime?.conversation?.id ?? null };
  if (!(controller.prefs.previewMs > 0)) return;
  const timer = setTimeout(() => {
    controller.previewTimer = null;
    controller.speechPreview = null;
    if (!controller.closed) controller.publish();
  }, controller.prefs.previewMs);
  timer.unref?.();
  controller.previewTimer = timer;
}
