import assert from "node:assert/strict";
import test from "node:test";
import { OptionKind } from "../src/providers/cursor/approvals.mjs";
import { REDACTED, formatFact } from "./probe-agent-cli-facts.mjs";
import {
  PermissionAnswer, ToolKind, ToolStatus, Tripwire, choosePermissionOption, optionIdToken,
  permissionRequestFacts, rawInputKeys, tripwireVerdict, turnFacts,
} from "./probe-agent-cli-live-facts.mjs";

const SECRET_COMMAND = "rm -rf C:\\Users\\Pat\\secret";

test("rawInputKeys prints field names and never their values", () => {
  const keys = rawInputKeys({ command: SECRET_COMMAND, description: "wipe", is_background: false, variant: "Bash" });
  assert.equal(formatFact("k", keys), "k=command,description,is_background,variant");
  assert.ok(!formatFact("k", keys).includes("Pat") && !formatFact("k", keys).includes("wipe"));
  assert.equal(rawInputKeys(null), null);
});

test("permissionRequestFacts keeps option kinds and ids, not the command", () => {
  const facts = Object.fromEntries(permissionRequestFacts("p", {
    toolCall: { kind: ToolKind.EXECUTE, rawInput: { command: SECRET_COMMAND, is_background: true } },
    options: [
      { optionId: "allow-once", kind: OptionKind.ALLOW_ONCE },
      { optionId: "always-allow", kind: "allow_always" },
      { optionId: "reject-once", kind: OptionKind.REJECT_ONCE },
    ],
  }));
  assert.equal(facts["p.tool.kind"], ToolKind.EXECUTE);
  assert.equal(facts["p.tool.hasCommand"], true);
  assert.equal(facts["p.tool.isBackground"], true);
  assert.equal(facts["p.options.allowOnce"], true);
  assert.equal(facts["p.options.rejectOnce"], true);
  assert.deepEqual(facts["p.options.ids"], ["allow-once", "always-allow", "reject-once"]);
  assert.ok(!JSON.stringify(facts).includes("Pat"));
});

test("choosePermissionOption prefers kind, then id, and never invents one", () => {
  const options = [{ optionId: "allow-once", kind: OptionKind.ALLOW_ONCE }, { optionId: "reject-once", kind: OptionKind.REJECT_ONCE }];
  assert.equal(choosePermissionOption(options, PermissionAnswer.ALLOW_ONCE), "allow-once");
  assert.equal(choosePermissionOption([{ optionId: "always-allow", kind: "allow_always" }], PermissionAnswer.ALLOW_ONCE), null);
  assert.equal(choosePermissionOption(options, PermissionAnswer.CANCELLED), null);
});

test("tripwireVerdict flags a completed execute without an answered permission", () => {
  assert.equal(tripwireVerdict([]), Tripwire.INCONCLUSIVE);
  assert.equal(tripwireVerdict([{ kind: ToolKind.EXECUTE, status: ToolStatus.COMPLETED, hadPermission: false, answered: false }]), Tripwire.BYPASSED);
  assert.equal(tripwireVerdict([{ kind: ToolKind.EXECUTE, status: ToolStatus.COMPLETED, hadPermission: true, answered: true }]), Tripwire.CLEAN);
  assert.equal(tripwireVerdict([{ kind: "read", status: ToolStatus.COMPLETED, hadPermission: false, answered: false }]), Tripwire.INCONCLUSIVE);
});

test("turnFacts summarises a turn without echoing free text", () => {
  const lines = turnFacts("t", {
    permissions: 1,
    tools: [{ kind: ToolKind.EXECUTE, status: ToolStatus.CANCELLED, hadPermission: true, answered: true }],
    stopReason: "cancelled",
    agentMethods: ["session/request_permission", "session/update"],
  }).map(([key, value]) => formatFact(key, value));
  assert.ok(lines.includes("t.permissions=1"));
  assert.ok(lines.includes("t.tripwire=clean"));
  assert.ok(lines.includes("t.agentMessages=session/request_permission,session/update"));
  assert.equal(optionIdToken("allow once"), REDACTED);
  assert.equal(optionIdToken("allow-once"), "allow-once");
});
