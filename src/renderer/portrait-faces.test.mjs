import assert from "node:assert/strict";
import test from "node:test";
import { RowFace } from "../pet/portraits.mjs";
import { LiveStatus } from "../app/live-status.mjs";
import { Face, faceForLiveStatus, faceForTone } from "./portrait-faces.mjs";

/* Dinosaurio's face on each surface follows that surface's own state (docs/interface.md 7.2). */

const UNKNOWN = "something-new";
// The header's tone for a finished turn (connection.mjs `panelStatus`).
const COMPLETED_TONE = "completed";

test("every live row shows its own status portrait, and an unknown status stays neutral", () => {
  for (const status of Object.values(LiveStatus)) assert.equal(faceForLiveStatus(status), status);
  assert.deepEqual(Object.values(RowFace), Object.values(LiveStatus));
  assert.equal(faceForLiveStatus(LiveStatus.COMPLETED), RowFace.COMPLETED);
  assert.equal(faceForLiveStatus(UNKNOWN), Face.NEUTRAL);
});

test("the header follows its status tone, and an unknown tone stays neutral", () => {
  assert.equal(faceForTone(COMPLETED_TONE), Face.HAPPY);
  assert.equal(faceForTone(UNKNOWN), Face.NEUTRAL);
});
