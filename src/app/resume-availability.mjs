/**
 * Whether a saved conversation can be continued in Cursor, and what its Continue control says.
 */
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { ContextKind } from "./context-kind.mjs";
import { CURSOR_PROVIDER } from "./conversation-status.mjs";
import { RESUME_FAILED, RESUME_MISSING_FOLDER, RESUME_WAITING, SAVED_NO_SESSION, SAVED_READ_ONLY } from "./controller-messages.mjs";

/** Where Continue in Cursor is for one saved conversation (the renderer's `ResumeState`). */
export const ResumeState = Object.freeze({
  IDLE: "idle",
  RESUMING: "resuming",
  UNAVAILABLE: "unavailable",
  FAILED: "failed",
});

/**
 * @typedef {(typeof ResumeState)[keyof typeof ResumeState]} ResumeStateValue
 * @typedef {{ available: boolean, state: ResumeStateValue, reason: string | null }} Availability
 * @typedef {Availability & { note: string | null }} ResumeSnapshot
 * @typedef {{ conversationId: string, state: string, reason: string | null }} ResumeProgress
 * @typedef {{
 *   id: string,
 *   provider?: unknown,
 *   providerSessionId?: unknown,
 *   context?: { kind?: unknown, cwd?: unknown } | null,
 * }} ResumableRecord
 */

/**
 * Whether `directory` exists, is a folder and can be read.
 * @param {string} directory
 */
export function directoryUsable(directory) {
  try {
    const path = resolve(directory);
    if (!existsSync(path) || !statSync(path).isDirectory()) return false;
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    // Any failure to look at the folder means it cannot be used; the reason stays on this machine.
    return false;
  }
}

/** @param {string | null} reason @returns {Availability} */
function unavailable(reason) {
  return { available: false, state: ResumeState.UNAVAILABLE, reason };
}

/**
 * Whether a saved conversation can attempt a real `session/load` (not just show local bubbles).
 * @param {ResumableRecord | null | undefined} record
 * @returns {Availability}
 */
export function resumeAvailability(record) {
  if (!record || record.provider !== CURSOR_PROVIDER) return unavailable(SAVED_NO_SESSION);
  if (typeof record.providerSessionId !== "string" || !record.providerSessionId.trim()) return unavailable(SAVED_NO_SESSION);
  const cwd = typeof record.context?.cwd === "string" ? record.context.cwd.trim() : "";
  if (!cwd) return unavailable(SAVED_NO_SESSION);
  if (record.context?.kind === ContextKind.PROJECT && !directoryUsable(cwd)) return unavailable(RESUME_MISSING_FOLDER);
  return { available: true, state: ResumeState.IDLE, reason: null };
}

/**
 * UI-facing Continue state for a saved conversation. Local History stays browsable without
 * Cursor; `available` means a real `session/load` can be attempted for this record.
 * @param {ResumableRecord} record
 * @param {ResumeProgress | null | undefined} resume the Continue in progress or last failed, if any
 * @returns {ResumeSnapshot}
 */
export function resumeSnapshotFor(record, resume) {
  const progress = resume?.conversationId === record.id ? resume : null;
  if (progress?.state === ResumeState.RESUMING) {
    return { available: true, state: ResumeState.RESUMING, reason: null, note: RESUME_WAITING };
  }
  const base = resumeAvailability(record);
  if (progress?.state === ResumeState.FAILED) {
    // Keep Continue when the record is still eligible so the person can retry.
    return { available: base.available, state: ResumeState.FAILED, reason: progress.reason, note: progress.reason || RESUME_FAILED };
  }
  if (progress?.state === ResumeState.UNAVAILABLE || !base.available) {
    const reason = progress?.reason || base.reason;
    return { available: false, state: ResumeState.UNAVAILABLE, reason, note: reason };
  }
  // The restore takes its own slot: a reply in the focused conversation never holds it back.
  return { available: true, state: ResumeState.IDLE, reason: null, note: SAVED_READ_ONLY };
}
