import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { bootTag, evidenceFile, unresolvedEvidence } from "./ledger-evidence.mjs";
import { AgentSearch, SweepResult, endAgentsOfExitedGuard, endUnrecordedAgents, sweepEntries } from "./process-sweep.mjs";

const GUARD = { pid: 200, at: 1_000, start: null, token: "a".repeat(32) };

test("evidence names carry a safe boot tag, and only an earlier boot's evidence is resolved", () => {
  assert.equal(bootTag("boot-1"), "boot-1");
  assert.equal(bootTag("../x"), "unknown");
  assert.equal(bootTag(null), "unknown");
  const folder = mkdtempSync(join(tmpdir(), "deskpet-evidence-"));
  const file = join(folder, "ledger.json");
  writeFileSync(evidenceFile(file, 5, "old-boot"), "");
  writeFileSync(evidenceFile(file, 6, "this-boot"), "");
  writeFileSync(`${file}.corrupt`, "");
  const notes = [];
  const left = unresolvedEvidence({ file, bootId: "this-boot", readDir: readdirSync, note: (message) => notes.push(message) });
  assert.deepEqual(left?.sort(), ["ledger.json.corrupt", "ledger.json.corrupt-6-this-boot"]);
  assert.equal(notes.length, 1);
});

test("an unlistable folder is unknown, and a missing one is empty", () => {
  const denied = Object.assign(new Error("denied"), { code: "EACCES" });
  const missing = Object.assign(new Error("missing"), { code: "ENOENT" });
  const notes = [];
  assert.equal(unresolvedEvidence({ file: "/x/ledger.json", bootId: null, readDir: () => { throw denied; }, note: (m) => notes.push(m) }), null);
  assert.deepEqual(unresolvedEvidence({ file: "/x/ledger.json", bootId: null, readDir: () => { throw missing; }, note: (m) => notes.push(m) }), []);
  assert.equal(notes.length, 1);
});

test("off Windows, an unrecorded agent cannot be proven, and an exited guard's agent cannot be confirmed", async () => {
  const ops = { platform: "linux", query: async () => assert.fail("no query") };
  assert.equal(await endUnrecordedAgents(GUARD, ops), AgentSearch.UNPROVABLE);
  assert.equal(await endAgentsOfExitedGuard(GUARD, ops, { authorizedAt: 1, guardExitAt: 2 }), AgentSearch.UNCONFIRMED);
});

test("a failed query or an empty child listing decides nothing on Windows", async () => {
  const failing = { platform: "win32", clock: () => 5_000, query: async () => { throw new Error("query failed"); } };
  assert.equal(await endUnrecordedAgents(GUARD, failing), AgentSearch.UNCONFIRMED);
  assert.equal(await endAgentsOfExitedGuard(GUARD, failing, { authorizedAt: 1_100, guardExitAt: 2_000 }), AgentSearch.UNCONFIRMED);
});

test("an entry whose recorded PIDs are all gone is gone without any query", async () => {
  const entry = { id: "e1", run: "r", owner: { pid: 1, at: 1, start: null }, guard: GUARD, agent: { pid: 300, at: 1_100, start: null } };
  const results = await sweepEntries([entry], { exists: () => false, query: async () => assert.fail("no query") });
  assert.equal(results.get("e1"), SweepResult.GONE);
});
