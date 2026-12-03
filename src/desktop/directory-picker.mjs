/**
 * The native "choose a project folder" dialog, with Electron and the file system injected so the
 * choice of starting folder is testable. Since Electron 43 the OS no longer reopens the last folder
 * on its own and an open dialog without `defaultPath` starts in Downloads, so the picker says where
 * to start: the current project, else the last folder picked while the app runs, else home.
 */

export const DIRECTORY_PICKER_TITLE = "Choose a project folder";

/** @type {Array<"openDirectory" | "dontAddToRecent">} */
export const DIRECTORY_PICKER_PROPERTIES = ["openDirectory", "dontAddToRecent"];

/**
 * @typedef {{ title: string, defaultPath?: string, properties: Array<"openDirectory" | "dontAddToRecent"> }} PickerOptions
 * @typedef {{ canceled: boolean, filePaths: string[] }} PickerResult
 * @typedef {object} PickerDeps
 * @property {(options: PickerOptions) => Promise<PickerResult>} showOpenDialog The dialog, already bound to its parent window if it has one.
 * @property {() => string | null | undefined} currentDirectory The project folder of the conversation in view, or null in General chat.
 * @property {() => string} homeDirectory
 * @property {(candidate: string) => boolean} isDirectory True only for an existing folder; must not throw.
 */

/**
 * The first usable starting folder, or undefined to leave the choice to the OS.
 * @param {Array<string | null | undefined>} candidates In order of preference.
 * @param {(candidate: string) => boolean} isDirectory
 * @returns {string | undefined}
 */
export function pickerDefaultPath(candidates, isDirectory) {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate !== "" && isDirectory(candidate)) return candidate;
  }
  return undefined;
}

/**
 * @param {PickerDeps} deps
 * @returns {{ choose: () => Promise<string | null> }}
 */
export function createDirectoryPicker(deps) {
  /** @type {string | null} */
  let lastPicked = null;
  return {
    async choose() {
      const defaultPath = pickerDefaultPath([deps.currentDirectory(), lastPicked, deps.homeDirectory()], deps.isDirectory);
      /** @type {PickerOptions} */
      const options = { title: DIRECTORY_PICKER_TITLE, properties: [...DIRECTORY_PICKER_PROPERTIES] };
      if (defaultPath) options.defaultPath = defaultPath;
      const result = await deps.showOpenDialog(options);
      if (result.canceled || result.filePaths.length !== 1) return null;
      const picked = result.filePaths[0] || null;
      if (picked) lastPicked = picked;
      return picked;
    },
  };
}
