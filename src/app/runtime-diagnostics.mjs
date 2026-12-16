/**
 * The fixed messages a conversation shows when Cursor, the operating system or the launcher fails.
 */
import { asFields } from "./conversation-record.mjs";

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

/**
 * What the panel says about a failed turn, by its ACP stop reason.
 * @param {unknown} stopReason
 * @returns {string}
 */
export function stopReasonText(stopReason) {
  if (typeof stopReason === "string" && Object.hasOwn(STOP_REASON_TEXT, stopReason)) {
    return STOP_REASON_TEXT[/** @type {keyof typeof STOP_REASON_TEXT} */ (stopReason)];
  }
  return DIAGNOSTIC.turnFailed;
}

/**
 * An error that carries text from Cursor or the OS rather than from DeskPet.
 * @param {unknown} error
 */
export function fromProvider(error) {
  const fields = asFields(error);
  return fields?.rpcError === true || fields?.transportError === true;
}

/**
 * The message never reached Cursor, so the renderer may put the draft back.
 * @param {string} message
 */
export function unsentError(message) {
  const error = /** @type {Error & { unsent?: boolean }} */ (new Error(message));
  error.unsent = true;
  return error;
}
