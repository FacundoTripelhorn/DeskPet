import assert from "node:assert/strict";
import test from "node:test";
import { stepLabel, stepSymbol } from "./step-status.mjs";

test("observed tool statuses have precise, accessible labels and symbols", () => {
  assert.deepEqual([
    ["in_progress", "Running", "·"],
    ["completed", "Done", "✓"],
    ["denied", "Denied", "×"],
    ["error", "Error", "×"],
    ["cancelled", "Cancelled", "×"],
    ["updated", "Updated", "·"],
  ].map(([status, label, symbol]) => [stepLabel(status), stepSymbol(status), label, symbol]), [
    ["Running", "·", "Running", "·"],
    ["Done", "✓", "Done", "✓"],
    ["Denied", "×", "Denied", "×"],
    ["Error", "×", "Error", "×"],
    ["Cancelled", "×", "Cancelled", "×"],
    ["Updated", "·", "Updated", "·"],
  ]);
  assert.notEqual(stepLabel("cancelled"), stepLabel("updated"));
});
