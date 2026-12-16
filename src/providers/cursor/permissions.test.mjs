import assert from "node:assert/strict";
import test from "node:test";
import { AcpOutcome, OptionKind } from "./approvals.mjs";
import { Decision, decidePermission } from "./permissions.mjs";

test("the permission outcomes and option kinds keep ACP's own spelling", () => {
  // These are wire values defined by ACP; spelling them here is the point of the test.
  assert.deepEqual({ ...AcpOutcome }, { SELECTED: "selected", CANCELLED: "cancelled" });
  assert.deepEqual({ ...OptionKind }, { ALLOW_ONCE: "allow_once", REJECT_ONCE: "reject_once" });
});

test("a request with no reject option is cancelled with ACP's cancelled outcome", () => {
  const decided = decidePermission({ options: [] }, {});
  assert.deepEqual(decided.outcome, { outcome: AcpOutcome.CANCELLED });
  assert.equal(decided.decision, Decision.CANCELLED_NO_REJECT_OPTION);
});
