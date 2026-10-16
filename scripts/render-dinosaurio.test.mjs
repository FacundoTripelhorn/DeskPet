import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(root, "scripts/render-dinosaurio.mjs");
const spriteDir = path.join(root, "src/pet/sprites/dinosaurio");
const spriteUrls = path.join(root, "src/renderer/sprite-urls.ts");

function digest() {
  const hash = createHash("sha256");
  for (const name of readdirSync(spriteDir).sort()) {
    hash.update(name);
    hash.update(readFileSync(path.join(spriteDir, name)));
  }
  hash.update(readFileSync(spriteUrls));
  return hash.digest("hex");
}

function run(args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
}

test("missing --reference leaves committed sprites byte-identical", () => {
  const before = digest();
  const result = run([]);
  const output = `${result.stdout}\n${result.stderr}`;
  assert.notEqual(result.status, 0);
  assert.match(output, /--reference/);
  assert.match(output, /committed sprites/);
  assert.equal(digest(), before);
});

test("a missing concept image leaves committed sprites byte-identical", () => {
  const before = digest();
  const missing = path.join(root, "no-such-concept-sheet.jpg");
  const result = run(["--reference", missing]);
  const output = `${result.stdout}\n${result.stderr}`;
  assert.notEqual(result.status, 0);
  assert.match(output, /not found/);
  assert.equal(digest(), before);
});

test("--out inside the repo is refused before sprites change", () => {
  const before = digest();
  const result = run(["--out", spriteDir, "--reference", path.join(root, "no-such-concept-sheet.jpg")]);
  const output = `${result.stdout}\n${result.stderr}`;
  assert.notEqual(result.status, 0);
  assert.match(output, /outside this repo/);
  assert.equal(digest(), before);
});
