/**
 * The parts of a Cursor adapter that tell whether its process is gone.
 * @typedef {{
 *   connection?: {
 *     abandoned?: { size: number } | null,
 *     child?: { pid?: number | null, exitCode?: number | null, signalCode?: string | null } | null,
 *     exitSettled?: boolean,
 *   } | null,
 * }} AdapterProcess
 */

/**
 * Whether an adapter's process is known to be gone. `adapter.disposed` and a resolved
 * `dispose()` prove nothing: `CursorAdapter.dispose()` sets `disposed` before it waits, and
 * `AcpConnection.dispose()` resolves after its kill timers even if no exit was seen. Only an
 * observed exit counts, or a child that never became an OS process (no pid: the spawn failed).
 * A child the connection dropped without a confirmed exit (a guarded child whose agent could not
 * be confirmed stopped) keeps the adapter "not gone".
 * @param {AdapterProcess | null | undefined} adapter
 * @returns {boolean}
 */
export function processGone(adapter) {
  const connection = adapter?.connection;
  if (!connection) return false;
  if ((connection.abandoned?.size ?? 0) > 0) return false;
  const child = connection.child;
  if (!child) return true;
  if (child.pid == null) return true;
  return connection.exitSettled === true || typeof child.exitCode === "number" || typeof child.signalCode === "string";
}
