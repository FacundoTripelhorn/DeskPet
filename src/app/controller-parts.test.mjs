import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { draftContextProjection, ownedContext } from "./controller-context.mjs";
import { abandonResume, whenResumeAbandoned } from "./controller-continue.mjs";
import { RESUME_FAILED, RESUME_MISSING_FOLDER, RESUME_WAITING, SAVED_NO_SESSION, SAVED_READ_ONLY } from "./controller-messages.mjs";
import { ConversationRuntime } from "./conversation-runtime.mjs";
import { GENERAL_CHAT_LABEL } from "./general-chat.mjs";
import { ResumeState, resumeAvailability, resumeSnapshotFor } from "./resume-availability.mjs";

/** @param {{ kind: string, cwd: string }} context */
function saved(context) {
  return { id: "c1", provider: "cursor", providerSessionId: "s1", context };
}

test("only a Cursor record with a session and a usable folder can be continued", () => {
  const folder = mkdtempSync(join(tmpdir(), "deskpet-resume-"));
  assert.deepEqual(resumeAvailability(saved({ kind: "project", cwd: folder })), { available: true, state: ResumeState.IDLE, reason: null });
  assert.equal(resumeAvailability(saved({ kind: "project", cwd: join(folder, "gone") })).reason, RESUME_MISSING_FOLDER);
  assert.equal(resumeAvailability({ ...saved({ kind: "general", cwd: folder }), provider: "other" }).reason, SAVED_NO_SESSION);
  assert.equal(resumeAvailability({ ...saved({ kind: "general", cwd: folder }), providerSessionId: " " }).reason, SAVED_NO_SESSION);
  assert.equal(resumeAvailability(null).available, false);
});

test("Continue shows its own progress only for the record it is about", () => {
  const folder = mkdtempSync(join(tmpdir(), "deskpet-resume-"));
  const record = saved({ kind: "project", cwd: folder });
  assert.equal(resumeSnapshotFor(record, null).note, SAVED_READ_ONLY);
  assert.equal(resumeSnapshotFor(record, { conversationId: "c1", state: ResumeState.RESUMING, reason: null }).note, RESUME_WAITING);
  assert.equal(resumeSnapshotFor(record, { conversationId: "other", state: ResumeState.RESUMING, reason: null }).state, ResumeState.IDLE);
  const failed = resumeSnapshotFor(record, { conversationId: "c1", state: ResumeState.FAILED, reason: null });
  assert.deepEqual([failed.available, failed.note], [true, RESUME_FAILED]);
});

test("a draft owns no context, and the draft folder decides the shown kind", () => {
  assert.equal(ownedContext(new ConversationRuntime()), null);
  assert.equal(ownedContext(null), null);
  assert.deepEqual(draftContextProjection(null), { projectDirectory: null, context: { kind: "general", label: GENERAL_CHAT_LABEL } });
  assert.equal(draftContextProjection("/work/app").context.kind, "project");
});

test("abandoning Continue wakes every wait on it, and a settled wait leaves nothing behind", async () => {
  const controller = /** @type {import("./controller.mjs").DeskPetController} */ (/** @type {unknown} */ ({
    resume: { conversationId: "c1", state: ResumeState.RESUMING, reason: null },
    resumeInit: Promise.resolve(),
    resumeToken: 1,
    resumeWaiters: new Set(),
    restoreRuntime: null,
    closed: false,
  }));
  const settled = whenResumeAbandoned(controller, 1);
  settled.dispose();
  assert.equal(controller.resumeWaiters.size, 0);
  const waiting = whenResumeAbandoned(controller, 1);
  assert.equal(controller.resumeWaiters.size, 1);
  abandonResume(controller);
  await waiting.promise;
  assert.deepEqual([controller.resumeToken, controller.resume, controller.resumeWaiters.size], [2, null, 0]);
  await whenResumeAbandoned(controller, 1).promise;
});
