/** Cursor CLI/login diagnostics are safe, display-only translations of snapshots. */
export function loginLabel(snapshot) {
  if (!snapshot.cli.available) return "Unavailable until the Cursor CLI is installed.";
  if (!snapshot.auth.checked) return "Checked when you send your first message.";
  if (snapshot.auth.authenticated) return "Logged in with Cursor.";
  if (snapshot.auth.reasonCode === "connection-failed") return "Could not reach Cursor to check. Use Check Cursor to try again.";
  return snapshot.auth.reason || "Cursor CLI is not logged in. Run agent login, then check again.";
}
