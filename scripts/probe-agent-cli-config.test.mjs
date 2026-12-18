import assert from "node:assert/strict";
import test from "node:test";
import { FileState, configFacts } from "./probe-agent-cli-config.mjs";
import { formatFacts } from "./probe-agent-cli-facts.mjs";
import { TargetId, buildTargets, grokEnv } from "./probe-agent-cli-targets.mjs";
import { GROK_BIN, LEGACY_LAUNCH, PROJECT, USER, fakeWindowsIo, freshGrokMachine, switchedMachine } from "../tests/support/agent-cli-io.mjs";

const CLAUDE_SETTINGS = JSON.stringify({
  permissions: { defaultMode: "auto", allow: ["Bash(npm test)", "Read(**)"], deny: ["Bash(rm -rf *)"] },
  hooks: { PreToolUse: [], PostToolUse: [] },
});

function configuredMachine() {
  return fakeWindowsIo({
    files: {
      [`${USER}\\.claude\\settings.json`]: CLAUDE_SETTINGS,
      [`${USER}\\.claude.json`]: JSON.stringify({ mcpServers: { private_server_name: {} } }),
      [`${USER}\\.claude\\skills\\one\\SKILL.md`]: "",
      [`${USER}\\.cursor\\cli-config.json`]: JSON.stringify({ permissions: { allow: ["Shell(ls)"], deny: [] } }),
      [`${USER}\\.cursor\\hooks.json`]: "{ not json",
      [`${PROJECT}\\.claude\\settings.local.json`]: JSON.stringify({ permissions: { allow: ["Bash(git push)"] } }),
    },
    env: { XAI_API_KEY: "not-a-real-key" },
  });
}

test("configFacts reports permission modes and rule counts, never the rules", () => {
  const facts = Object.fromEntries(configFacts(configuredMachine()));
  assert.equal(facts["claude.settings"], FileState.PRESENT);
  assert.equal(facts["claude.settings.defaultMode"], "auto");
  assert.equal(facts["claude.settings.allowRules"], 2);
  assert.equal(facts["claude.settings.denyRules"], 1);
  assert.equal(facts["claude.settings.hookEvents"], 2);
  assert.equal(facts["claude.json.mcpServers"], 1);
  assert.equal(facts["claude.skills"], true);
  assert.equal(facts["cursor.cliConfig.allowRules"], 1);
  assert.equal(facts["cursor.hooks"], FileState.UNREADABLE);
  assert.equal(facts["project.claude.local.allowRules"], 1);
  assert.equal(facts["project.claude.settings"], FileState.ABSENT);
  assert.equal(facts["env.XAI_API_KEY"], true);
  assert.equal(facts["env.GROK_HOME"], false);
});

test("config output holds no rule text, server name or secret", () => {
  const text = formatFacts(configFacts(configuredMachine())).join("\n");
  for (const secret of ["npm test", "git push", "private_server_name", "not-a-real-key", "Shell(ls)"]) {
    assert.ok(!text.includes(secret), `does not print ${secret}`);
  }
});

test("buildTargets: DeskPet's launcher plus both Grok Build launches on a switched machine", () => {
  const io = switchedMachine();
  const targets = Object.fromEntries(buildTargets(io, () => ({ ...LEGACY_LAUNCH, env: io.env })).map((target) => [target.id, target]));
  assert.equal(targets[TargetId.DESKPET].available, true);
  assert.deepEqual(targets[TargetId.DESKPET].args.at(-1), "acp");
  assert.equal(targets[TargetId.GROK_STDIO].command.toLowerCase(), `${GROK_BIN}\\grok.exe`.toLowerCase());
  assert.deepEqual(targets[TargetId.GROK_STDIO].args, ["agent", "--no-leader", "stdio"]);
  assert.equal(targets[TargetId.AGENT_ACP].command.toLowerCase(), `${GROK_BIN}\\agent.exe`.toLowerCase());
  assert.deepEqual(targets[TargetId.AGENT_ACP].args, ["acp"]);
  assert.equal("XAI_API_KEY" in targets[TargetId.GROK_STDIO].env, false, "the probe tests the CLI's own login");
});

test("buildTargets: nothing for DeskPet on a fresh Grok install, and nothing at all on an empty machine", () => {
  const missing = () => {
    throw new Error("not found");
  };
  const fresh = buildTargets(freshGrokMachine(), missing);
  assert.deepEqual(fresh.map((target) => [target.id, target.available]), [
    [TargetId.DESKPET, false], [TargetId.GROK_STDIO, true], [TargetId.AGENT_ACP, true],
  ]);
  assert.ok(buildTargets(fakeWindowsIo(), missing).every((target) => !target.available));
});

test("grokEnv strips the API key and keeps everything else", () => {
  assert.deepEqual(grokEnv({ XAI_API_KEY: "k", PATH: "p" }), { PATH: "p" });
});

test("mergeSpawnArgs keeps a Node script first and puts flags before a direct binary command", async () => {
  const { mergeSpawnArgs } = await import("./probe-agent-cli-targets.mjs");
  assert.deepEqual(mergeSpawnArgs(["C:\\v\\index.js", "acp"], ["--trust"]), ["C:\\v\\index.js", "--trust", "acp"]);
  assert.deepEqual(mergeSpawnArgs(["acp"], ["--trust", "--permission-mode", "default"]), ["--trust", "--permission-mode", "default", "acp"]);
  assert.deepEqual(
    mergeSpawnArgs(["agent", "--no-leader", "stdio"], ["--trust"]),
    ["--trust", "agent", "--no-leader", "stdio"],
  );
});
