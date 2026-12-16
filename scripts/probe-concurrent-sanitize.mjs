/**
 * Shareable redaction and pure verdict logic for `scripts/probe-concurrent-sessions.mjs`.
 * Reuses session-list helpers; never emits paths, session ids, prompts, titles, or credentials.
 */

import {
  categorizeProbeError,
  formatAuthFailure,
  formatAuthMethods,
  formatFatal,
  formatLaunchLine,
  formatListError,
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
  formatNotify,
  formatStderrActivity,
  numericRpcCode,
  scrubText,
  transportFailure,
};

/** Labels for probe processes — never real PIDs or paths. */
export const PROCESS_LABELS = Object.freeze(["A", "B", "C", "D"]);

/** Stop reasons ACP defines; anything else prints as `other`. */
const KNOWN_STOP_REASONS = new Set(["end_turn", "cancelled", "max_tokens", "max_turn_requests", "refusal"]);

export function safeStopReason(value) {
  if (typeof value !== "string" || !value) return "n/a";
  return KNOWN_STOP_REASONS.has(value) ? value : "other";
}

/**
 * Milliseconds since the probe's single time origin. Every timestamp the probe compares comes
 * from one monotonic clock (`performance.now()` by default), so values from different processes
 * are comparable. Never absolute wall-clock time.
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
    `session=${state.hasSession === true ? "present" : "none"}`,
  ];
  if (state.listCap === true) parts.push("list=ADVERTISED");
  else if (state.listCap === false) parts.push("list=ABSENT");
  if (state.loadSession === true) parts.push("load=ADVERTISED");
  else if (state.loadSession === false) parts.push("load=ABSENT");
  return parts.join(" ");
}

/** Prompt timing for one process without echoing the prompt or reply text. */
export function formatPromptTiming(label, timing = {}) {
  return [
    `prompt.${label}.submitted_ms=${formatRelativeMs(timing.submittedMs)}`,
    `first_progress_ms=${formatRelativeMs(timing.firstProgressMs)}`,
    `last_progress_ms=${formatRelativeMs(timing.lastProgressMs)}`,
    `completed_ms=${formatRelativeMs(timing.completedMs)}`,
    `progress_events=${Number.isInteger(timing.progressEvents) ? timing.progressEvents : 0}`,
    `stop=${safeStopReason(timing.stopReason)}`,
    `error=${timing.errorKind || "none"}`,
  ].join(" ");
}

/**
 * Did two prompts make observable progress at the same time?
 *
 * Inputs are `timing()` records measured on ONE shared clock and origin. "Progress" is a
 * provider `session/update` for that session while its prompt was open (message, thought,
 * tool or plan update). A completion is never progress: a prompt that completes without any
 * progress event leaves the result inconclusive.
 *
 * ACP only shows when updates reach the client. Interleaved streams prove both sessions were
 * producing output in the same window; they cannot prove how Cursor schedules work server-side.
 */
export function classifyOverlap(a, b) {
  const aSub = a?.submittedMs;
  const bSub = b?.submittedMs;
  const aDone = a?.completedMs;
  const bDone = b?.completedMs;
  const aProg = a?.firstProgressMs;
  const bProg = b?.firstProgressMs;

  if (![aSub, bSub].every(Number.isFinite)) {
    return { kind: "incomplete", detail: "missing-submit" };
  }
  if (a?.errorKind || b?.errorKind) {
    return { kind: "failed", detail: "prompt-error" };
  }
  if (![aDone, bDone].every(Number.isFinite)) {
    return { kind: "incomplete", detail: "missing-completion" };
  }
  if (a?.stopReason !== "end_turn" || b?.stopReason !== "end_turn") {
    return { kind: "incomplete", detail: "unexpected-stop-reason" };
  }
  if (!(aSub < bDone && bSub < aDone)) {
    return { kind: "sequential-submit", detail: "second-submitted-after-first-done" };
  }
  if (![aProg, bProg].every(Number.isFinite)) {
    return { kind: "incomplete", detail: "missing-progress" };
  }
  if (aProg < bDone && bProg < aDone) {
    return { kind: "overlapping-progress", detail: "both-progressed-before-either-done" };
  }
  return { kind: "concurrent-pending-only", detail: "submitted-together-progress-not-overlapping" };
}

export function formatOverlap(classification) {
  return `overlap.kind=${classification.kind} detail=${classification.detail}`;
}

/** Q2 status from the overlap classification. Only a rejected prompt is a provider failure. */
export function overlapStatus(classification) {
  if (classification?.kind === "overlapping-progress") return "Confirmed";
  if (classification?.kind === "failed") return "Failed";
  return "Inconclusive";
}

/**
 * Q3 from the cancellation round. A is the cancelled session, B the one that must be unaffected.
 * - A must report `stopReason=cancelled` (sending the notification is not evidence).
 * - B must end with `end_turn`, still be connected, and answer a follow-up prompt.
 * B cancelled, failing or disconnecting is interference (Failed). Anything ambiguous is Inconclusive.
 */
export function classifyCancelIsolation({
  cancelSent = false,
  skipReason = null,
  aStopReason = null,
  aErrorKind = null,
  bStopReason = null,
  bErrorKind = null,
  bAliveAfter = false,
  bFollowUpStopReason = null,
  bFollowUpErrorKind = null,
} = {}) {
  if (!cancelSent) return { status: "Inconclusive", detail: skipReason || "cancel-not-sent" };
  if (bStopReason === "cancelled") return { status: "Failed", detail: "B-cancelled-by-A-cancel" };
  if (bErrorKind) return { status: "Failed", detail: `B-prompt-error-${bErrorKind}` };
  if (!bAliveAfter) return { status: "Failed", detail: "B-disconnected" };
  if (bStopReason !== "end_turn") return { status: "Inconclusive", detail: "B-unexpected-stop-reason" };
  if (bFollowUpErrorKind || bFollowUpStopReason === "cancelled") {
    return { status: "Failed", detail: "B-unusable-after-A-cancel" };
  }
  if (aErrorKind) return { status: "Inconclusive", detail: `A-prompt-error-${aErrorKind}` };
  if (aStopReason === "end_turn") return { status: "Inconclusive", detail: "A-finished-or-ignored-cancel" };
  if (aStopReason !== "cancelled") return { status: "Inconclusive", detail: "A-unexpected-stop-reason" };
  if (bFollowUpStopReason !== "end_turn") return { status: "Inconclusive", detail: "B-follow-up-unverified" };
  return { status: "Confirmed", detail: "A-cancelled-B-completed-and-usable" };
}

export function formatCancelIsolation(facts = {}, classification = classifyCancelIsolation(facts)) {
  return [
    `cancel.sent=${facts.cancelSent === true}`,
    `cancel.A.stop=${safeStopReason(facts.aStopReason)}`,
    `cancel.A.error=${facts.aErrorKind || "none"}`,
    `cancel.B.stop=${safeStopReason(facts.bStopReason)}`,
    `cancel.B.error=${facts.bErrorKind || "none"}`,
    `cancel.B.alive_after=${facts.bAliveAfter === true}`,
    `cancel.B.follow_up=${safeStopReason(facts.bFollowUpStopReason)}`,
    `cancel.verdict=${classification.status} detail=${classification.detail}`,
  ].join(" ");
}

/**
 * Compare `session/list` pages against the probe's own session ids, internally.
 * `pages` is the list of results in order; `exhausted` means the last page had no nextCursor.
 * Returns only booleans and counts.
 */
export function summarizeDiscovery({ pages = [], exhausted = false, expected = {}, samePath = (x, y) => x === y } = {}) {
  const found = {};
  const cwdMatch = {};
  let rows = 0;
  for (const page of pages) {
    const sessions = Array.isArray(page?.sessions) ? page.sessions : [];
    rows += sessions.length;
    for (const row of sessions) {
      for (const [label, entry] of Object.entries(expected)) {
        if (typeof row?.sessionId === "string" && row.sessionId === entry.sessionId) {
          found[label] = true;
          cwdMatch[label] = typeof row.cwd === "string" && samePath(row.cwd, entry.cwd);
        }
      }
    }
  }
  const labels = Object.keys(expected);
  const allFound = labels.length > 0 && labels.every((label) => found[label] === true);
  const allCwd = allFound && labels.every((label) => cwdMatch[label] === true);
  let status;
  let detail;
  if (allFound && allCwd) {
    status = "Confirmed";
    detail = "all-probe-sessions-listed-with-cwd";
  } else if (allFound) {
    status = "Inconclusive";
    detail = "listed-cwd-mismatch";
  } else if (exhausted) {
    status = "Inconclusive";
    detail = "probe-session-missing-from-list";
  } else {
    status = "Inconclusive";
    detail = "page-limit-reached";
  }
  return { status, detail, pages: pages.length, rows, found, cwdMatch, exhausted };
}

export function formatDiscovery(summary) {
  const parts = [
    `discovery.status=${summary.status}`,
    `detail=${summary.detail}`,
    `pages=${summary.pages}`,
    `rows=${summary.rows}`,
    `exhausted=${summary.exhausted === true}`,
  ];
  for (const label of ["A", "B"]) {
    parts.push(`found.${label}=${summary.found[label] === true}`, `cwd.${label}=${summary.cwdMatch[label] === true}`);
  }
  return parts.join(" ");
}

/**
 * One restoration attempt in a fresh process: `session/load` of a probe session id in the
 * original cwd, history replay observed, and (live) a harmless follow-up prompt.
 */
export function classifyRestore({
  setupErrorKind = null,
  loadAdvertised = false,
  loadErrorKind = null,
  loaded = false,
  replayEvents = 0,
  followUpStopReason = null,
  followUpErrorKind = null,
} = {}) {
  // The fresh process could not start, initialize or log in: no restoration evidence either way.
  if (setupErrorKind) return { status: "Inconclusive", detail: `setup-error-${setupErrorKind}` };
  if (loadErrorKind) {
    // Missing auth, an unadvertised method or a dead pipe is the environment, not corruption.
    const environmental = ["auth-required", "unsupported", "timeout", "transport"].includes(loadErrorKind);
    return { status: environmental ? "Inconclusive" : "Failed", detail: `load-error-${loadErrorKind}` };
  }
  if (!loadAdvertised) return { status: "Inconclusive", detail: "load-not-advertised" };
  if (!loaded) return { status: "Inconclusive", detail: "load-not-attempted" };
  if (followUpErrorKind) return { status: "Failed", detail: `follow-up-error-${followUpErrorKind}` };
  if (replayEvents <= 0) return { status: "Inconclusive", detail: "no-history-replay" };
  if (followUpStopReason !== "end_turn") return { status: "Inconclusive", detail: "follow-up-unverified" };
  return { status: "Confirmed", detail: "loaded-replayed-and-answered" };
}

export function formatRestore(label, source, facts, classification) {
  return [
    `restore.${label}.session=${source}`,
    `cwd=original`,
    `setup=${facts.setupErrorKind ? `error-${facts.setupErrorKind}` : "ok"}`,
    `load=${facts.loaded ? "ok" : facts.loadErrorKind ? `error-${facts.loadErrorKind}` : "not-run"}`,
    `replay_events=${Number.isInteger(facts.replayEvents) ? facts.replayEvents : 0}`,
    `follow_up=${safeStopReason(facts.followUpStopReason)}`,
    `verdict=${classification.status} detail=${classification.detail}`,
  ].join(" ");
}

/** Q4: discovery and both restorations must hold; any restore failure is a failure. */
export function combineQ4(discovery, restores = []) {
  const failed = restores.find((restore) => restore.status === "Failed");
  if (failed) return { status: "Failed", note: failed.detail };
  if (discovery?.status === "Confirmed" && restores.length === 2 && restores.every((restore) => restore.status === "Confirmed")) {
    return { status: "Confirmed", note: "listed-and-restored-in-fresh-processes" };
  }
  const reason = discovery?.status !== "Confirmed"
    ? `discovery-${discovery?.detail || "not-run"}`
    : `restore-${restores.find((restore) => restore.status !== "Confirmed")?.detail || "not-run"}`;
  return { status: "Inconclusive", note: reason };
}

/**
 * Q5 over every probe-owned process: exit on stdin EOF within the grace period.
 * Forced termination that worked is safe cleanup but not the property asked for (Inconclusive);
 * a process still alive after forced termination is Failed.
 */
export function classifyLifecycle(results = []) {
  const started = results.filter((result) => result && result.started !== false);
  if (started.length === 0) return { status: "Inconclusive", note: "no-process-started" };
  if (started.some((result) => result.exited !== true)) return { status: "Failed", note: "probe-process-still-alive" };
  // A process that had already exited (crash) says nothing about exit on stdin EOF.
  const early = started.filter((result) => result.exitedBeforeDispose === true).length;
  if (early > 0) return { status: "Inconclusive", note: `exited-before-dispose ${early}/${started.length}` };
  const forced = started.filter((result) => result.forced === true).length;
  if (forced > 0) return { status: "Inconclusive", note: `exit-required-forced-termination ${forced}/${started.length}` };
  return { status: "Confirmed", note: `graceful-stdin-eof ${started.length}/${started.length}` };
}

export function formatLifecycle(label, result = {}) {
  return [
    `lifecycle.${label}.stdin_closed=${result.stdinClosed === true}`,
    `graceful_ms=${formatRelativeMs(result.gracefulMs)}`,
    `forced=${result.forced === true}`,
    `exit=${result.exited === true ? "exited" : "alive"}`,
  ].join(" ");
}

/** Resource sample: numbers only, no command lines. */
export function formatResourceSample(label, sample = {}) {
  if (!sample || sample.available !== true) {
    return `resource.${label}=unavailable reason=${sample?.reason || "none"} phase=${sample?.phase || "n/a"}`;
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
 * The probe's go/no-go decision. Conservative by construction:
 * - GO only when Q1–Q5 are all Confirmed (real overlap, auth, cancel isolation, discovery +
 *   restoration, and graceful exit of every probe-owned process).
 * - NO-GO when any of Q1–Q5 is Failed (a required property is conclusively broken).
 * - INCONCLUSIVE otherwise: missing, ambiguous, unsupported or interrupted evidence, including
 *   an unauthenticated environment.
 * Q6 is a separate manual risk and never changes the outcome; it is always reported next to it.
 * Q7 is an observation without thresholds and never changes the outcome.
 */
export function decideRecommendation(q = {}) {
  const required = [1, 2, 3, 4, 5];
  const statuses = required.map((id) => q[id]?.status ?? "Inconclusive");
  let decision;
  if (statuses.includes("Failed")) decision = "NO-GO";
  else if (statuses.every((status) => status === "Confirmed")) decision = "GO";
  else decision = "INCONCLUSIVE";
  const blocking = required.filter((id) => (q[id]?.status ?? "Inconclusive") !== "Confirmed").map((id) => `Q${id}`);
  return {
    decision,
    blocking,
    q6: q[6]?.status === "Confirmed" ? "verified" : "manual-risk-open",
  };
}

export function formatRecommendation(result) {
  return `recommendation=${result.decision} blocking=${result.blocking.length ? result.blocking.join(",") : "none"} q6=${result.q6}`;
}
