/** The options a `DeskPetController` is built with, and the defaults it falls back to. */

/** How long Quit waits for the stores to finish writing. */
export const STORE_CLOSE_MS = 3_000;

/**
 * @typedef {import("./auth-status.mjs").AuthStatus} AuthStatus
 * @typedef {import("./controller-status.mjs").CliState} CliState
 * @typedef {import("./conversation-store.mjs").ConversationStore} ConversationStore
 * @typedef {import("./first-run-store.mjs").FirstRunStore} FirstRunStore
 * @typedef {import("./process-ownership.mjs").ProcessOwnership} ProcessOwnership
 * @typedef {import("../providers/cursor/adapter.mjs").AdapterOptions} AdapterOptions
 * @typedef {{
 *   resolveLaunch?: () => unknown,
 *   spawnImpl?: (cwd: string) => unknown,
 *   timeoutMs?: number,
 *   generalChatDirectory?: string | (() => string) | null,
 *   desktopPreviews?: boolean,
 *   firstRunStore?: FirstRunStore | null,
 *   settingsStore?: import("./settings-store.mjs").SettingsStore | null,
 *   applyTheme?: (themeSource: string) => void,
 *   shortcutRegistry?: import("../desktop/shortcut-registry.mjs").ShortcutRegistry | null,
 *   shutdownWaitMs?: number,
 *   log?: (line: string) => void,
 *   previewMs?: number,
 *   now?: () => number,
 *   permissionTimeoutMs?: number,
 *   permissionTimers?: { setTimer: NonNullable<AdapterOptions["setTimer"]>, clearTimer: NonNullable<AdapterOptions["clearTimer"]> } | null,
 *   conversationStore?: ConversationStore | null,
 *   processOwnership?: ProcessOwnership | null,
 * }} ControllerOptions
 */

export {};
