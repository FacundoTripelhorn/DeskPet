import { DIAGNOSTIC } from "./conversation-runtime.mjs";

/**
 * Cursor's login status as the snapshot carries it: a fixed DeskPet reason, never Cursor's own text.
 * @param {{ authenticated?: boolean, method?: string | null, reason?: string } | null | undefined} auth
 */
export function mapAuth(auth) {
  const method = auth?.method === "cursor_login" ? "cursor_login" : null;
  if (auth?.authenticated === true) {
    return { checked: true, authenticated: true, method, reasonCode: null, reason: null };
  }
  const reasonCode = auth?.reason === "terminal-login-required" ? "terminal-login-required" : "not-authenticated";
  const reason = reasonCode === "terminal-login-required" ? DIAGNOSTIC.terminalLogin : DIAGNOSTIC.notLoggedIn;
  return { checked: true, authenticated: false, method, reasonCode, reason };
}
