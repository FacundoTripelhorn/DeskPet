/**
 * The states a conversation, its messages and their steps can be in, as saved and as shown.
 */

/** A saved conversation is active (it has a live session), ended, or was interrupted mid-turn. */
export const ConversationStatus = Object.freeze({ ACTIVE: "active", ENDED: "ended", INTERRUPTED: "interrupted" });
/** Who wrote a message. */
export const Role = Object.freeze({ USER: "user", ASSISTANT: "assistant" });
/** Where a message is: the person's are pending, queued, complete or unsent; a reply streams, then ends. */
export const MessageStatus = Object.freeze({
  PENDING: "pending",
  QUEUED: "queued",
  COMPLETE: "complete",
  UNSENT: "unsent",
  STREAMING: "streaming",
  CANCELLED: "cancelled",
  ERROR: "error",
  INTERRUPTED: "interrupted",
});
/** What happened to one step of a reply: a tool call or a permission decision. */
export const StepStatus = Object.freeze({
  IN_PROGRESS: "in_progress",
  COMPLETED: "completed",
  DENIED: "denied",
  ERROR: "error",
  UPDATED: "updated",
  CANCELLED: "cancelled",
  ALLOWED: "allowed",
  EXPIRED: "expired",
});
/** Whether the title came from the first message or from the person. */
export const TitleSource = Object.freeze({ USER: "user", AUTO: "auto" });
/** The only provider a saved conversation can name. */
export const CURSOR_PROVIDER = "cursor";
