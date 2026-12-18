import assert from "node:assert/strict";
import test from "node:test";
import { RowFace } from "../pet/portraits.mjs";
import { LiveStatus } from "../app/live-status.mjs";
import { Face, faceForLiveStatus, faceForTone } from "./portrait-faces.mjs";

/* Dinosaurio's face on each surface follows that surface's own state (docs/interface.md 7.2). */

const UNKNOWN = "something-new";
// The header's tone for a finished turn (connection.mjs `panelStatus`).
const COMPLETED_TONE = "completed";

test("a live row that finished is happy, while a plain ready row stays neutral", () => {
  assert.equal(faceForLiveStatus(LiveStatus.COMPLETED), Face.HAPPY);
  assert.equal(faceForLiveStatus(LiveStatus.READY), Face.NEUTRAL);
  assert.equal(faceForLiveStatus(LiveStatus.WORKING), RowFace.WORKING);
  assert.equal(faceForLiveStatus(LiveStatus.NEEDS_YOU), Face.SURPRISED);
  for (const status of [LiveStatus.FAILED, LiveStatus.START_FAILED, LiveStatus.DISCONNECTED]) {
    assert.equal(faceForLiveStatus(status), Face.GRUMPY, status);
  }
  for (const status of [LiveStatus.STARTING, LiveStatus.RESTORING, LiveStatus.ENDING, UNKNOWN]) {
    assert.equal(faceForLiveStatus(status), Face.NEUTRAL, status);
  }
});

test("the header follows its status tone, and an unknown tone stays neutral", () => {
  assert.equal(faceForTone(COMPLETED_TONE), Face.HAPPY);
  assert.equal(faceForTone(UNKNOWN), Face.NEUTRAL);
});
