/**
 * IPC channel names that the sandboxed preloads and the main process both use. Pure, with no
 * imports and no Node or Electron access, so a preload bundle can include it. Each channel is
 * defined here once; the preload sends on it and main registers its route under it. The
 * visual-test harness contract keeps its own copy as test data, and the harness boundary test
 * checks that main's routes match it.
 */

/** Every channel named here. The panel calls `DISMISS_FAILED_START` with `{ conversationId }`. */
export const IpcChannel = Object.freeze({
  DISMISS_FAILED_START: "deskpet:dismiss-failed-start",
});
