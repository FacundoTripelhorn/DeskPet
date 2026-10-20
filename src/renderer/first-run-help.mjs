/**
 * The optional first-run help, as a pure rule over the snapshot.
 * It is a card inside an empty chat. It never replaces the composer, never waits
 * to be dismissed before a message can be sent, and gives way to a connection
 * notice or a starting conversation.
 */
export function welcomeVisible(snapshot, { readOnly = false, noticeVisible = false } = {}) {
  if (!snapshot || readOnly || noticeVisible) return false;
  if (snapshot.firstRun?.helpDismissed !== false) return false;
  if (snapshot.setup) return false;
  return snapshot.messages.length === 0 && snapshot.sessions.length === 0;
}

/**
 * What Dinosaurio can do today, and what it cannot yet. Permission requests are
 * declined automatically; an approval screen is a later milestone, so nothing here
 * says it will ask first.
 */
export const WELCOME = {
  title: "Welcome",
  lines: [
    "I'm Dinosaurio, a desk companion for Cursor. Type below to start: there is nothing to set up first.",
    "Pick a project folder with the chip under the box so I can look around it.",
    "Cursor can read files without asking. Requests to run commands or change files are declined for now, because approvals aren't built yet.",
  ],
  dismiss: "Got it",
};
