/**
 * DeskPet's own fixed messages for the controller's refusals and notes. They are safe to show:
 * none carries Cursor's or the OS's text. `controller.mjs` re-exports every one of them.
 */

export const CONVERSATION_ENDED =
  "This conversation's Cursor session has ended. Start a new conversation to keep talking.";

/** Local History is shown; Continue in Cursor may restore the provider session. */
export const SAVED_READ_ONLY =
  "Saved on this computer. Continue in Cursor reconnects the same Cursor session.";

/** A message sent while a saved conversation is on screen. */
export const SEND_IN_SAVED = `${SAVED_READ_ONLY} Go back to the current chat or start a new one to send a message.`;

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

export const RESUME_IN_PROGRESS =
  "DeskPet is still restoring a Cursor session. Try again in a moment.";

export const SAVE_FAILED =
  "DeskPet couldn't save conversation history to disk. This conversation stays open here.";

/** One refusal for a session-targeted action that does not name the conversation on screen. */
export const NOT_ON_SCREEN = "That action does not apply to the conversation on screen.";

/** Any action that arrives once DeskPet has started to quit. The session manager and the conversation store refuse with it too. */
export const SHUTTING_DOWN = "DeskPet is shutting down.";

/** A reply's read could not be saved, so it stays unread. Shown instead of the OS's error text. */
export const READ_NOT_SAVED = "DeskPet could not save that the reply was read.";
