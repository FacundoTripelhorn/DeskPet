import assert from "node:assert/strict";
import test from "node:test";
import { formatFacts } from "./probe-agent-cli-facts.mjs";
import { layoutFacts, tomlOutline, wrapperKind, WrapperKind } from "./probe-agent-cli-layout.mjs";
import {
  GROK_BIN, LEGACY_VERSION, LEGACY_WRAPPER, SWITCHED_WRAPPER, USER, fakeWindowsIo, freshGrokMachine, legacyMachine, switchedMachine,
} from "../tests/support/agent-cli-io.mjs";

/** @param {import("./probe-agent-cli-layout.mjs").LayoutIo} io */
const factsOf = (io) => Object.fromEntries(layoutFacts(io));

test("wrapperKind tells the legacy wrapper from one the channel switch rewrote", () => {
  assert.equal(wrapperKind(LEGACY_WRAPPER), WrapperKind.LEGACY);
  assert.equal(wrapperKind(SWITCHED_WRAPPER), WrapperKind.SWITCHED);
  assert.equal(wrapperKind("@echo off"), WrapperKind.OTHER);
  assert.equal(wrapperKind(null), WrapperKind.ABSENT);
});

test("a legacy-only machine: DeskPet runs the newest node.exe, PATH finds the legacy wrapper", () => {
  const facts = factsOf(legacyMachine());
  assert.equal(facts["deskpet.launcher"], "resolved");
  assert.equal(facts["deskpet.launcher.runs"], "node-index");
  assert.equal(facts["deskpet.launcher.version"], LEGACY_VERSION);
  assert.equal(facts["legacy.wrapper.cursor-agent.cmd"], WrapperKind.LEGACY);
  assert.equal(facts["legacy.versions"], 2);
  assert.equal(facts["grok.home.exists"], false);
  assert.deepEqual(facts["grok.bin"], []);
  assert.equal(facts["path.agent"], "cursor-agent-dir.cmd");
  assert.equal(facts["path.grok"], null);
});

test("a switched machine: the wrappers point at Grok but DeskPet still resolves the frozen legacy build", () => {
  const facts = factsOf(switchedMachine());
  assert.equal(facts["legacy.wrapper.cursor-agent.cmd"], WrapperKind.SWITCHED);
  assert.equal(facts["legacy.versions"], 1, "helper folders are not versions");
  assert.equal(facts["deskpet.launcher.runs"], "node-index");
  assert.deepEqual(facts["grok.bin"], ["agent-host", "grok", "agent"]);
  assert.equal(facts["grok.sessions"], 1);
  assert.equal(facts["path.agent"], "grok-bin.exe");
  assert.equal(facts["grok.config.permission_mode"], "ask");
  assert.deepEqual(facts["grok.config.names"], ["api_key", "enabled", "permission_mode", "section:compat.claude"]);
});

test("a fresh Grok install: DeskPet's launcher finds nothing", () => {
  const facts = factsOf(freshGrokMachine());
  assert.equal(facts["deskpet.launcher"], "not-found");
  assert.equal(facts["legacy.root"], false);
  assert.equal(facts["path.agent"], "grok-bin.exe");
  assert.equal(facts["path.cursor-agent"], null);
});

test("GROK_HOME moves the Grok install the probe looks at", () => {
  const home = "D:\\tools\\grok";
  const facts = factsOf(fakeWindowsIo({ files: { [`${home}\\bin\\grok.exe`]: "" }, env: { GROK_HOME: home } }));
  assert.equal(facts["grok.home"], "env");
  assert.deepEqual(facts["grok.bin"], ["grok"]);
});

test("tomlOutline prints values only for mode-like settings", () => {
  const outline = tomlOutline("token = \"abc def\"\nuse_leader = false\n[profiles.\"C:\\\\x\"]\n# comment = 1\n");
  assert.deepEqual(outline.names, ["[redacted]", "token", "use_leader"]);
  assert.deepEqual(outline.values, [["use_leader", "false"]]);
});

test("no layout fact contains a path, a user name or a config value", () => {
  for (const io of [legacyMachine(), switchedMachine(), freshGrokMachine()]) {
    const text = formatFacts(layoutFacts(io)).join("\n");
    assert.ok(!text.includes("\\"), "no Windows path");
    assert.ok(!text.includes(USER) && !text.includes("Pat"), "no user name");
    assert.ok(!text.includes(GROK_BIN), "no install path");
    assert.ok(!text.includes("not-a-real-key"), "no config value");
  }
});
