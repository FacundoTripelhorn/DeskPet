import assert from "node:assert/strict";
import { mkdtempSync, promises as fsPromises, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { StoreErrorCode, readJson } from "./conversation-files.mjs";

/** The file system's own code for a missing file. */
const MISSING = "ENOENT";

/**
 * A file with `text` in a fresh folder.
 * @param {string} text
 * @returns {string} its path
 */
function fileWith(text) {
  const file = join(mkdtempSync(join(tmpdir(), "deskpet-conversation-files-")), "saved.json");
  writeFileSync(file, text);
  return file;
}

test("readJson parses a file within the size limit", async () => {
  assert.deepEqual(await readJson(fsPromises, fileWith('{"id":"a"}'), 1024), { id: "a" });
});

test("readJson tells a file over the limit, text that is not JSON, and a missing file apart", async () => {
  await assert.rejects(readJson(fsPromises, fileWith('{"id":"a"}'), 4), { code: StoreErrorCode.TOO_LARGE });
  await assert.rejects(readJson(fsPromises, fileWith("{ not json"), 1024), { code: StoreErrorCode.NOT_JSON });
  const missing = join(mkdtempSync(join(tmpdir(), "deskpet-conversation-files-")), "gone.json");
  await assert.rejects(readJson(fsPromises, missing, 1024), { code: MISSING });
});
