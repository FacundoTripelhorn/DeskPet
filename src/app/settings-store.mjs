import { JsonRecordStore } from "./json-record-store.mjs";
import { parseSettingsRecord } from "./settings.mjs";

const MAX_FILE_BYTES = 4096;

/**
 * The person's preferences in `settings.json` under Electron's `userData`. Only the
 * main process reads and writes it; the renderer asks for validated changes over IPC
 * and never sees the file or its path. It holds no credential, path or message.
 * @extends {JsonRecordStore<import("./settings.mjs").SettingsRecord>}
 */
export class SettingsStore extends JsonRecordStore {
  /**
   * @param {{ file: string, fs?: import("./json-record-store.mjs").JsonFs, log?: (message: string) => void }} options
   */
  constructor({ file, fs, log }) {
    super({
      file,
      fs,
      log,
      parse: parseSettingsRecord,
      maxBytes: MAX_FILE_BYTES,
      label: "settings",
      fallback: "using the defaults and keeping the file",
    });
  }
}
