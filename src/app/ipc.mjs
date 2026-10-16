import { assertEmpty, validateMove, validateOpen, validatePreviews, validatePrompt } from "./validate.mjs";

/**
 * Narrow action list for the Electron bridge.
 * The renderer never names a shell command, a filesystem path, or an ACP method.
 * Directory selection comes from the main-process folder dialog (`chooseDirectory`).
 * `placePet` lets the main process clamp a drag target before it is stored.
 */
const ACTIONS = new Set([
  "get-snapshot",
  "refresh-status",
  "pick-directory",
  "create-session",
  "send-prompt",
  "cancel",
  "set-panel-open",
  "set-desktop-previews",
  "move-pet",
  "quit",
]);

export function knownIpcActions() {
  return [...ACTIONS];
}

export async function dispatchIpc(controller, action, payload, deps = {}) {
  if (typeof action !== "string" || !ACTIONS.has(action)) {
    throw new Error("Unknown IPC action.");
  }
  switch (action) {
    case "get-snapshot":
      assertEmpty(payload);
      return controller.snapshot();
    case "refresh-status":
      assertEmpty(payload);
      return controller.refreshStatus();
    case "pick-directory": {
      assertEmpty(payload);
      if (typeof deps.chooseDirectory !== "function") {
        throw new Error("Directory selection is unavailable.");
      }
      const picked = await deps.chooseDirectory();
      if (picked == null || picked === "") return controller.snapshot();
      return controller.setProjectDirectory(picked);
    }
    case "create-session":
      assertEmpty(payload);
      return controller.createSession();
    case "send-prompt":
      return controller.sendPrompt(validatePrompt(payload));
    case "cancel":
      assertEmpty(payload);
      return controller.cancel();
    case "set-panel-open":
      controller.setPanelOpen(validateOpen(payload));
      return controller.snapshot();
    case "set-desktop-previews":
      return controller.setDesktopPreviews(validatePreviews(payload));
    case "move-pet": {
      const requested = validateMove(payload);
      const placed = typeof deps.placePet === "function" ? validateMove(deps.placePet(requested)) : requested;
      controller.movePet(placed);
      return controller.snapshot();
    }
    case "quit":
      assertEmpty(payload);
      return controller.shutdown();
    default:
      throw new Error("Unknown IPC action.");
  }
}
