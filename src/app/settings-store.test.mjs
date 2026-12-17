import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LoadStatus } from "./json-record-store.mjs";
import { SETTINGS_FILE, SETTINGS_VERSION, Theme } from "./settings.mjs";
import { SettingsStore } from "./settings-store.mjs";

const RECORD = Object.freeze({ version: SETTINGS_VERSION, theme: Theme.DAY, desktopPreviews: true, previewSeconds: 15, petWalks: true, shortcuts: {} });
const OVERSIZED_BYTES = 5000;

function settingsFile() {
  const dir = mkdtempSync(join(tmpdir(), "deskpet-settings-"));
  return { dir, file: join(dir, SETTINGS_FILE) };
}

test("a missing file loads as missing, with no record", async () => {
  assert.deepEqual(await new SettingsStore({ file: settingsFile().file }).load(), { status: LoadStatus.MISSING, record: null });
});

test("saved settings survive a restart, with no temporary file left behind", async () => {
  const { dir, file } = settingsFile();
  assert.equal(await new SettingsStore({ file }).save(RECORD), true);
  assert.deepEqual(await new SettingsStore({ file }).load(), { status: LoadStatus.OK, record: RECORD });
  assert.deepEqual(readdirSync(dir), [SETTINGS_FILE]);
});

test("an invalid record is never written", async () => {
  const { dir, file } = settingsFile();
  assert.equal(await new SettingsStore({ file }).save({ ...RECORD, theme: "sepia" }), false);
  assert.deepEqual(readdirSync(dir), []);
});

test("a corrupt, oversized or foreign file loads as a failure and is left as it is", async () => {
  const { file } = settingsFile();
  const logs = /** @type {string[]} */ ([]);
  const store = new SettingsStore({ file, log: (line) => logs.push(line) });
  for (const [text, status] of [
    ["{not json", LoadStatus.CORRUPT],
    [JSON.stringify({ ...RECORD, version: SETTINGS_VERSION + 1 }), LoadStatus.INVALID],
    [" ".repeat(OVERSIZED_BYTES), LoadStatus.INVALID],
  ]) {
    writeFileSync(file, text);
    assert.deepEqual(await store.load(), { status, record: null });
    assert.equal(readFileSync(file, "utf8"), text, "the file is kept");
  }
  assert.equal(logs.length, 3);
  assert.ok(logs.every((line) => line.includes("keeping the file")));
});
