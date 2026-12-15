/**
 * Approvals in the controller: showing the conversation whose request waits, the panel's report
 * of which cards are on screen, and the person's answer. Nothing is approved automatically: Allow
 * once needs the focused panel, a card that has been on screen for `APPROVAL_ARM_MS`, and the
 * fingerprint the person saw (`docs/design.md`, "Approvals").
 */
import { SHUTTING_DOWN } from "./controller-messages.mjs";
import { Decision } from "../providers/cursor/permissions.mjs";
import { Settle } from "../providers/cursor/adapter-permissions.mjs";
import { Surface } from "./surface.mjs";
import { Answer } from "./validate.mjs";

/** How long a card and the panel's focus must both have existed before Allow once counts. */
export const APPROVAL_ARM_MS = 1_000;
export const NO_LONGER_WAITING = "This request is no longer waiting.";
export const OTHER_CONVERSATION = "This request belongs to another conversation.";
export const BRING_PANEL_FORWARD = "Bring the panel forward to allow this.";
export const NOT_ARMED = "Allow once isn't ready yet. Try again in a moment.";
export const CHANGED_DENIED = "The request changed after it was shown, so DeskPet denied it.";
export const NOT_ALLOWED = "This request could not be allowed. Nothing was run.";
/** Answers the adapter gives when it no longer holds the request. */
/** @type {Set<string>} */
const GONE = new Set([Settle.UNKNOWN, Settle.CLOSED]);

/**
 * @typedef {import("./controller.mjs").DeskPetController} Controller
 * @typedef {{ conversationId: string, requestId: string, decision: string, fingerprint: string }} PermissionReply
 * @typedef {{ focused?: boolean, focusedSince?: number }} PanelFocus
 * @typedef {{ ok: boolean, error?: string, snapshot: ReturnType<Controller["snapshot"]> }} AnswerResult
 */

/**
 * Show the panel on the conversation whose request waits (tray, Quick Bubble and desktop
 * "Review"). It leaves a saved conversation being viewed, and answers nothing.
 * @param {Controller} controller
 */
export function reviewApprovals(controller) {
  if (controller.closed) return controller.snapshot();
  const holder = controller.trackedRuntimes().find((runtime) => runtime.waitingApprovals() > 0) ?? null;
  if (holder && holder !== controller.runtime) {
    controller.viewing = null;
    controller.runtime = holder;
    controller.notePanelShown();
  }
  if (controller.runtime.waitingApprovals() > 0 && controller.viewing) {
    controller.viewToken += 1;
    controller.closeViewing();
  }
  return controller.setPanelOpen(true);
}

/**
 * The panel reports which approval cards are actually on screen. Main stamps the receipt time.
 * A report for any other conversation is ignored.
 * @param {Controller} controller
 * @param {{ conversationId: string, requestIds?: string[] | null }} report
 */
export function reportApprovalsPresented(controller, { conversationId, requestIds }) {
  if (controller.shownConversation(Surface.PANEL) !== conversationId || controller.viewing) return;
  if (controller.runtime.conversation.id !== conversationId) return;
  const waiting = new Set(controller.runtime.approvals.map((approval) => approval.requestId));
  const shown = new Set((requestIds ?? []).filter((id) => waiting.has(id)));
  const now = controller.now();
  const presentedAt = controller.presentedAt;
  for (const id of [...presentedAt.keys()]) {
    if (!shown.has(id)) presentedAt.delete(id);
  }
  for (const id of shown) {
    if (!presentedAt.has(id)) presentedAt.set(id, now);
  }
}

/**
 * Why Allow once may not count yet, or null when it may. The latest of the request, the panel
 * showing this conversation, the focus and the card's report must be `APPROVAL_ARM_MS` ago. No
 * renderer clock is read.
 * @param {Controller} controller
 * @param {{ createdAt: number }} approval
 * @param {{ requestId: string, focus: PanelFocus }} answer
 */
function allowRefusal(controller, approval, { requestId, focus }) {
  if (focus.focused !== true) return BRING_PANEL_FORWARD;
  const presented = controller.presentedAt.get(requestId);
  if (controller.panelShownAt == null || presented == null) return NOT_ARMED;
  const armedAt = Math.max(approval.createdAt, controller.panelShownAt, Number(focus.focusedSince), presented);
  return controller.now() - armedAt >= APPROVAL_ARM_MS ? null : NOT_ARMED;
}

/**
 * The person answered a card in the panel. The main process has already checked that the panel
 * sent it; `focused` says whether the panel is visible and focused now and `focusedSince` when it
 * last became so. A request is answered only when it is still waiting and belongs to the
 * conversation the panel shows (never a saved one being viewed), and Allow once only when it is
 * armed and the fingerprint matches. Repeating an answer, or answering one that expired, changes
 * nothing.
 * @param {Controller} controller
 * @param {PermissionReply} reply
 * @param {PanelFocus} [focus]
 * @returns {AnswerResult}
 */
export function answerPermission(controller, reply, focus = {}) {
  const { conversationId, requestId, decision, fingerprint } = reply;
  /** @param {string} error @returns {AnswerResult} */
  const refuse = (error) => ({ ok: false, error, snapshot: controller.snapshot() });
  if (controller.closed) return refuse(SHUTTING_DOWN);
  const runtime = controller.runtime;
  const approval = runtime.findApproval(requestId);
  if (!approval) return refuse(NO_LONGER_WAITING);
  if (approval.conversationId !== conversationId || approval.conversationId !== runtime.conversation.id
    || controller.shownConversation(Surface.PANEL) !== conversationId) {
    return refuse(OTHER_CONVERSATION);
  }
  const allow = decision === Answer.ALLOW;
  const unarmed = allow ? allowRefusal(controller, approval, { requestId, focus }) : null;
  if (unarmed) return refuse(unarmed);
  const adapter = approval.adapter;
  const result = adapter && !adapter.disposed
    ? adapter.answerPermission({ requestId, decision, fingerprint })
    : { ok: false, reason: Settle.CLOSED };
  if (GONE.has(result.reason)) {
    // The adapter no longer has it: it was answered elsewhere, or its process is gone.
    runtime.forgetApproval(requestId);
    controller.publish();
    return refuse(NO_LONGER_WAITING);
  }
  controller.publish();
  if (allow && result.decision !== Decision.ALLOW_ONCE) {
    return refuse(result.reason === Settle.CHANGED ? CHANGED_DENIED : NOT_ALLOWED);
  }
  return { ok: true, snapshot: controller.snapshot() };
}
