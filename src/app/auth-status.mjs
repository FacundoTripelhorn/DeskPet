import { CURSOR_LOGIN, TERMINAL_LOGIN_REQUIRED } from "../providers/cursor/adapter-protocol.mjs";
import { asFields } from "./conversation-record.mjs";
import { DIAGNOSTIC } from "./conversation-runtime.mjs";

/** Why the snapshot says Cursor is not signed in, or could not tell. */
export const AuthReason = Object.freeze({
  TERMINAL_LOGIN: TERMINAL_LOGIN_REQUIRED,
  NOT_AUTHENTICATED: "not-authenticated",
  CLI_MISSING: "cli-missing",
  CONNECTION_FAILED: "connection-failed",
});

/**
 * @typedef {{ checked: boolean, authenticated: boolean, method: string | null, reasonCode: string | null, reason: string | null }} AuthStatus
 */

/**
 * A login state that is not signed in, with one of DeskPet's own reasons.
 * @param {string} reasonCode one of `AuthReason`
 * @param {string} reason
 * @returns {AuthStatus}
 */
export function notSignedIn(reasonCode, reason) {
  return { checked: true, authenticated: false, method: null, reasonCode, reason };
}

/**
 * Cursor's login status as the snapshot carries it: a fixed DeskPet reason, never Cursor's own text.
 * @param {unknown} reported what the adapter reported: `{ authenticated, method, reason }`
 * @returns {AuthStatus}
 */
export function mapAuth(reported) {
  const auth = asFields(reported);
  const method = auth?.method === CURSOR_LOGIN ? CURSOR_LOGIN : null;
  if (auth?.authenticated === true) {
    return { checked: true, authenticated: true, method, reasonCode: null, reason: null };
  }
  const reasonCode = auth?.reason === AuthReason.TERMINAL_LOGIN ? AuthReason.TERMINAL_LOGIN : AuthReason.NOT_AUTHENTICATED;
  const reason = reasonCode === AuthReason.TERMINAL_LOGIN ? DIAGNOSTIC.terminalLogin : DIAGNOSTIC.notLoggedIn;
  return { checked: true, authenticated: false, method, reasonCode, reason };
}
