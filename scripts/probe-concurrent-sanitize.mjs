/**
 * Shareable redaction for `scripts/probe-concurrent-sessions.mjs`.
 * Reuses session-list helpers; never emits paths, session ids, prompts, titles, or credentials.
 */

import {
  categorizeProbeError,
  formatAuthFailure,
  formatAuthMethods,
  formatFatal,
  formatLaunchLine,
  formatListError,
  formatListSummary,
  formatNotify,
  formatStderrActivity,
  numericRpcCode,
  scrubText,
  transportFailure,
} from "./probe-session-list-sanitize.mjs";

export {
  categorizeProbeError,
  formatAuthFailure,
  formatAuthMethods,
  formatFatal,
  formatLaunchLine,
  formatListError,
  formatListSummary,
  formatNotify,
  formatStderrActivity,
  numericRpcCode,
  scrubText,
  transportFailure,
};

/** Labels for the two probe processes — never real PIDs or paths. */
export const PROCESS_LABELS = Object.freeze(["A", "B"]);

/**
 * Relative timing in milliseconds from probe start. Never absolute wall-clock timestamps
 * that could correlate with private activity elsewhere on the machine.
 */
export function formatRelativeMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "n/a";
  return String(Math.round(ms));
}

/** Process line: label + alive/auth/session shape — never PID, cwd, or session id. */
export function formatProcessState(label, state = {}) {
  const parts = [
    `process.${label}`,
    `alive=${state.alive === true}`,
    `auth=${state.authenticated === true ? "ok" : state.authKind || "none"}`,
    `session=${state.hasSession === true ? "created" : "none"}`,
  ];
  if (state.listCap === true) parts.push("list=ADVERTISED");
  else if (state.listCap === false) parts.push("list=ABSENT");
  if (state.loadSession === true) parts.push("load=true");
  else if (state.loadSession === false) parts.push("load=false");
  return parts.join(" ");
}

/** Prompt timing for one process without echoing the prompt text. */
export function formatPromptTiming(label, timing = {}) {
  return [
    `prompt.${label}.submitted_ms=${formatRelativeMs(timing.submittedMs)}`,
    `prompt.${label}.first_activity_ms=${formatRelativeMs(timing.firstActivityMs)}`,
    `prompt.${label}.completed_ms=${formatRelativeMs(timing.completedMs)}`,
    `prompt.${label}.stop=${typeof timing.stopReason === "string" && timing.stopReason ? scrubText(timing.stopReason).slice(0, 40) : "n/a"}`,
    `prompt.${label}.error=${timing.errorKind || "none"}`,
  ].join(" ");
}

/**
 * Decide whether two prompts show observable overlap.
 * Genuine overlap: both had first activity before either completed.
 */
export function classifyOverlap(a, b) {
  const aSub = a?.submittedMs;
  const bSub = b?.submittedMs;
  const aAct = a?.firstActivityMs;
  const bAct = b?.firstActivityMs;
  const aDone = a?.completedMs;
  const bDone = b?.completedMs;

  if (![aSub, bSub].every(Number.isFinite)) {
    return { kind: "incomplete", detail: "missing-submit" };
  }
  if (a?.errorKind || b?.errorKind) {
    return { kind: "failed", detail: "prompt-error" };
  }
  if (![aAct, bAct, aDone, bDone].every(Number.isFinite)) {
    return { kind: "incomplete", detail: "missing-activity-or-completion" };
  }
  // Both submitted while the other was still open (submitted before the other completed).
  const bothSubmittedPending = aSub < bDone && bSub < aDone;
  if (!bothSubmittedPending) {
    return { kind: "sequential-submit", detail: "second-after-first-done" };
  }
  // Both made progress before either finished.
  if (aAct < bDone && bAct < aDone) {
    return { kind: "overlapping-progress", detail: "both-active-before-either-done" };
  }
  return { kind: "concurrent-pending-only", detail: "submitted-together-without-dual-activity" };
}

export function formatOverlap(classification) {
  return `overlap.kind=${classification.kind} detail=${classification.detail}`;
}

export function formatCancelIsolation({ cancelledLabel, otherLabel, cancelledStop, otherAlive, otherCompleted, otherErrorKind }) {
  return [
    `cancel.target=${cancelledLabel}`,
    `cancel.stop=${cancelledStop ? scrubText(cancelledStop).slice(0, 40) : "n/a"}`,
    `cancel.other=${otherLabel}`,
    `cancel.other_alive=${otherAlive === true}`,
    `cancel.other_completed=${otherCompleted === true}`,
    `cancel.other_error=${otherErrorKind || "none"}`,
  ].join(" ");
}

export function formatLifecycle(label, result = {}) {
  return [
    `lifecycle.${label}.stdin_closed=${result.stdinClosed === true}`,
    `lifecycle.${label}.graceful_ms=${formatRelativeMs(result.gracefulMs)}`,
    `lifecycle.${label}.forced=${result.forced === true}`,
    `lifecycle.${label}.exit=${result.exited === true ? "exited" : "alive"}`,
  ].join(" ");
}

/** Resource sample: integers only, no command lines. */
export function formatResourceSample(label, sample = {}) {
  if (!sample || sample.available !== true) {
    return `resource.${label}=unavailable reason=${sample?.reason || "none"}`;
  }
  const ws = Number.isFinite(sample.workingSetMb) ? sample.workingSetMb.toFixed(1) : "n/a";
  const cpu = Number.isFinite(sample.cpuSeconds) ? sample.cpuSeconds.toFixed(2) : "n/a";
  return `resource.${label} ws_mb=${ws} cpu_s=${cpu} phase=${sample.phase || "n/a"}`;
}

export function formatQuestionStatus(id, status, note = "") {
  const safe = scrubText(note).slice(0, 120);
  return `Q${id}.status=${status}${safe ? ` note=${safe}` : ""}`;
}

/**
 * Assemble a representative shareable concurrent-probe transcript for regression tests.
 */
export function assembleShareableConcurrentLines({
  launchNote = "windows-wrapper-resolution:2026.09.15-d2fe57e",
  mode = "check-env",
  authenticated = false,
  overlap = { kind: "incomplete", detail: "missing-submit" },
  qStatuses = {},
} = {}) {
  const lines = [
    formatLaunchLine({ note: launchNote, cwdProvided: true }),
    `mode=${mode}`,
    `platform=${process.platform}`,
    formatProcessState("A", { alive: true, authenticated, hasSession: authenticated, listCap: true, loadSession: true }),
    formatProcessState("B", { alive: true, authenticated, hasSession: authenticated, listCap: true, loadSession: true }),
    formatOverlap(overlap),
  ];
  for (const [id, status] of Object.entries(qStatuses)) {
    lines.push(formatQuestionStatus(id, status.status, status.note));
  }
  return lines;
}
