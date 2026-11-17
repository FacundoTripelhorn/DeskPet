/**
 * Opt-in diagnostic: can two independent Cursor ACP processes run concurrent sessions?
 * Does not launch DeskPet. Does not store credentials. Prints redacted diagnostics only.
 *
 * Usage:
 *   node scripts/probe-concurrent-sessions.mjs --check-env
 *   node scripts/probe-concurrent-sessions.mjs --live --i-approve-cursor-usage
 *
 * Live mode sends short read-only prompts and may consume Cursor usage. Require explicit approval.
 */

import { spawn, execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve as resolvePath } from "node:path";
import { resolveAgentLaunch } from "../src/providers/cursor/launch.mjs";
import { createAcpProbeClient } from "./probe-concurrent-client.mjs";
import {
  categorizeProbeError,
  classifyCancelIsolation,
  classifyLifecycle,
  classifyOverlap,
  classifyRestore,
  combineQ4,
  decideRecommendation,
  formatAuthFailure,
  formatAuthMethods,
  formatCancelIsolation,
  formatDiscovery,
  formatFatal,
  formatLaunchLine,
  formatLifecycle,
  formatListError,
  formatOverlap,
  formatProcessState,
  formatPromptTiming,
  formatQuestionStatus,
  formatRecommendation,
  formatResourceSample,
  formatRestore,
  formatStderrActivity,
  overlapStatus,
  summarizeDiscovery,
  transportFailure,
} from "./probe-concurrent-sanitize.mjs";

function parseArgs(argv) {
  const flags = new Set(argv.slice(2));
  return {
    checkEnv: flags.has("--check-env") || (!flags.has("--live") && !flags.has("--help")),
    live: flags.has("--live"),
    approveUsage: flags.has("--i-approve-cursor-usage"),
    help: flags.has("--help") || flags.has("-h"),
  };
}

function versionKey(name) {
  const datePart = name.split("-")[0];
  const parts = datePart.split(".");
  if (parts.length !== 3) return -1;
  const [year, month, day] = parts;
  return Number(year + month.padStart(2, "0") + day.padStart(2, "0"));
}

/**
 * Resolve a launch target for the probe only.
 * Prefers production `resolveAgentLaunch`, then walks PATH / LOCALAPPDATA for a
 * Windows wrapper whose sibling `versions/` directory is valid. Needed when PATH
 * lists a non-install layout (for example a cloud-agent worker CLI) ahead of the
 * real `%LOCALAPPDATA%\cursor-agent` install. Does not change production launch.
 */
export function resolveProbeLaunch() {
  try {
    return resolveAgentLaunch();
  } catch {
    /* try alternate Windows wrappers below */
  }

  if (process.platform !== "win32") {
    throw transportFailure(new Error("Cursor ACP launch missing"));
  }

  const names = ["agent.cmd", "agent.ps1", "cursor-agent.cmd", "cursor-agent.ps1"];
  const roots = [];
  for (const entry of (process.env.PATH || "").split(delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = join(entry, name);
      if (existsSync(candidate)) roots.push(dirname(candidate));
    }
  }
  if (process.env.LOCALAPPDATA) {
    roots.push(join(process.env.LOCALAPPDATA, "cursor-agent"));
  }

  const seen = new Set();
  for (const root of roots) {
    if (seen.has(root)) continue;
    seen.add(root);
    const versionsDir = join(root, "versions");
    if (!existsSync(versionsDir)) continue;
    const versions = readdirSync(versionsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d{4}\.\d{1,2}\.\d{1,2}(-\d{2}-\d{2}-\d{2})?-[a-f0-9]+$/.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => versionKey(b) - versionKey(a) || b.localeCompare(a));
    if (versions.length === 0) continue;
    const selected = versions[0];
    const command = join(versionsDir, selected, "node.exe");
    const indexJs = join(versionsDir, selected, "index.js");
    if (!existsSync(command) || !existsSync(indexJs)) continue;
    return { command, args: [indexJs, "acp"], note: `windows-wrapper-resolution:${selected}` };
  }

  throw transportFailure(new Error("Cursor ACP launch missing"));
}

function printHelp() {
  process.stdout.write(`DeskPet concurrent ACP probe (Issue #30 Phase 2)

Harmless environment check (no prompts, no Cursor usage):
  node scripts/probe-concurrent-sessions.mjs --check-env

Live concurrency probe (up to 4 probe-owned ACP processes, 2 at a time; 7 short read-only
prompts; may consume usage):
  node scripts/probe-concurrent-sessions.mjs --live --i-approve-cursor-usage

Safety: denies tool permissions; no filesystem write/terminal client caps; cleans up only
probe-owned children by process handle (never by image name).
`);
}

function defaultSpawnChild(launch) {
  return ({ cwd }) => {
    const child = spawn(launch.command, launch.args, {
      cwd,
      env: {
        ...process.env,
        CURSOR_INVOKED_AS: process.env.CURSOR_INVOKED_AS || "agent",
      },
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.on("error", () => { /* surfaced via request failures */ });
    return child;
  };
}

function log(line) {
  process.stdout.write(`${line}\n`);
}

/**
 * Sample working set / CPU for a PID on Windows. Observation only — not a benchmark.
 * Returns integers/floats or unavailable; never command lines or paths.
 */
export function sampleProcessResources(pid, phase = "idle") {
  return new Promise((resolve) => {
    if (process.platform !== "win32" || !Number.isInteger(pid) || pid <= 0) {
      resolve({ available: false, reason: process.platform !== "win32" ? "not-win32" : "no-pid", phase });
      return;
    }
    const ps = [
      `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue;`,
      `if (-not $p) { Write-Output 'missing'; exit 0 };`,
      `Write-Output (($p.WorkingSet64/1MB).ToString('0.0') + '|' + $p.CPU)`,
    ].join(" ");
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", ps],
      { timeout: 5_000, windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve({ available: false, reason: "sample-failed", phase });
          return;
        }
        const text = String(stdout || "").trim();
        if (!text || text === "missing") {
          resolve({ available: false, reason: "missing", phase });
          return;
        }
        const [ws, cpu] = text.split("|");
        const workingSetMb = Number.parseFloat(ws);
        const cpuSeconds = Number.parseFloat(cpu);
        resolve({
          available: true,
          workingSetMb: Number.isFinite(workingSetMb) ? workingSetMb : null,
          cpuSeconds: Number.isFinite(cpuSeconds) ? cpuSeconds : null,
          phase,
        });
      },
    );
  });
}

async function makeTempCwd(label) {
  const dir = await mkdtemp(join(tmpdir(), `deskpet-concurrent-${label}-`));
  await writeFile(join(dir, "README.txt"), "DeskPet concurrent ACP probe temporary workspace. Safe to delete.\n", "utf8");
  return dir;
}

function samePath(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = resolvePath(a);
  const right = resolvePath(b);
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function delay(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

/**
 * @param {object} options
 * @param {"check-env"|"live"} options.mode
 * @param {boolean} [options.approveUsage]
 * @param {(opts: { cwd: string }) => any} [options.spawnChild]
 * @param {{ note?: string }} [options.launch]
 * @param {(line: string) => void} [options.onLog]
 * @param {(pid: number, phase: string) => Promise<object>} [options.resourceSampler]
 * @param {() => number} [options.now] - one monotonic clock for every client (default performance.now)
 * @param {number} [options.requestTimeoutMs]
 * @param {number} [options.promptTimeoutMs]
 * @param {number} [options.cancelWaitMs] - how long Q3 waits for both sessions to progress
 * @param {number} [options.maxListPages]
 * @param {number} [options.graceMs]
 * @param {number} [options.forceAfterMs]
 * @param {{ a: string, b: string }} [options.cwds] - tests supply cwds; no temp dirs are created
 */
export async function runConcurrentProbe(options = {}) {
  const mode = options.mode || "check-env";
  const onLog = options.onLog || log;
  const now = options.now || (() => performance.now());
  const resourceSampler = options.resourceSampler || sampleProcessResources;
  const disposeOptions = { graceMs: options.graceMs ?? 5_000, forceAfterMs: options.forceAfterMs ?? 3_000 };
  const promptTimeoutMs = options.promptTimeoutMs ?? 120_000;
  const results = {
    mode,
    q: {
      1: { status: "Inconclusive", note: "not-run" },
      2: { status: "Inconclusive", note: "not-run" },
      3: { status: "Inconclusive", note: "not-run" },
      4: { status: "Inconclusive", note: "not-run" },
      5: { status: "Inconclusive", note: "not-run" },
      6: { status: "Inconclusive", note: "manual-only; probe does not spawn long-running shells" },
      7: { status: "Not measured", note: "" },
    },
    overlap: null,
    cancel: null,
    discovery: null,
    restores: {},
    lifecycle: {},
    recommendation: "INCONCLUSIVE",
    blocking: ["Q1", "Q2", "Q3", "Q4", "Q5"],
    interrupted: false,
  };

  function finish() {
    for (const [id, entry] of Object.entries(results.q)) {
      onLog(formatQuestionStatus(id, entry.status, entry.note));
    }
    const decision = decideRecommendation(results.q);
    results.recommendation = decision.decision;
    results.blocking = decision.blocking;
    onLog(formatRecommendation(decision));
    return results;
  }

  let launch = options.launch;
  if (!launch) {
    try {
      launch = resolveProbeLaunch();
    } catch (error) {
      onLog(formatFatal(error?.transportError ? error : transportFailure(error)));
      // A missing CLI is the environment, not evidence about concurrency.
      results.q[1] = { status: "Inconclusive", note: "launch-missing" };
      return finish();
    }
  }

  onLog(formatLaunchLine({ note: launch.note || "injected", cwdProvided: true }));
  onLog(`mode=${mode}`);
  onLog(`platform=${process.platform}`);

  if (mode === "check-env") {
    onLog("check-env=ok (no ACP spawn; no prompts; no Cursor usage)");
    onLog("live_requires=--live --i-approve-cursor-usage");
    for (const id of [1, 2, 3, 4, 5]) results.q[id] = { status: "Inconclusive", note: "check-env-only" };
    results.q[6] = { status: "Inconclusive", note: "manual-only" };
    results.q[7] = { status: "Not measured", note: "check-env-only" };
    return finish();
  }

  if (!options.approveUsage) {
    onLog("FATAL kind=approval-required code=none");
    onLog("live prompts require --i-approve-cursor-usage (may consume Cursor usage)");
    return finish();
  }

  const spawnChild = options.spawnChild || defaultSpawnChild(launch);
  const origin = now();
  const temps = [];
  const clients = [];
  let measured = false;

  const makeClient = (label, cwd) => {
    const client = createAcpProbeClient({
      label,
      cwd,
      spawnChild,
      requestTimeoutMs: options.requestTimeoutMs,
      onLog,
      now,
    });
    clients.push(client);
    return client;
  };

  const sample = async (client, phase) => {
    const result = await resourceSampler(client.pid, phase);
    onLog(formatResourceSample(client.label, result));
    if (result?.available) measured = true;
  };

  const disposeClient = async (client) => {
    const result = await client.dispose(disposeOptions);
    if (!result.repeated) {
      results.lifecycle[client.label] = result;
      onLog(formatLifecycle(client.label, result));
    }
    return result;
  };

  /** start + initialize; returns an error kind or null. Never throws. */
  const handshake = async (client) => {
    try {
      await client.start();
      const init = await client.initialize();
      onLog(formatAuthMethods(init?.authMethods));
      return null;
    } catch (error) {
      const { kind } = categorizeProbeError(error);
      onLog(`initialize.${client.label}=ERROR kind=${kind}`);
      return kind;
    }
  };

  const authenticate = async (client) => {
    try {
      await client.authenticate();
      onLog(`authenticate.${client.label}=ok`);
      return null;
    } catch (error) {
      onLog(`${formatAuthFailure(error)} process=${client.label}`);
      return categorizeProbeError(error).kind;
    }
  };

  try {
    const cwdA = options.cwds?.a || await makeTempCwd("a");
    const cwdB = options.cwds?.b || await makeTempCwd("b");
    if (!options.cwds) temps.push(cwdA, cwdB);

    // ---- Q1: two processes, both authenticated, two distinct sessions --------------------------
    const clientA = makeClient("A", cwdA);
    const clientB = makeClient("B", cwdB);
    const initA = await handshake(clientA);
    if (!initA) await sample(clientA, "idle-one");
    const initB = await handshake(clientB);
    onLog(`spawn.both=${clientA.started && clientB.started} independent=${clientA.pid !== clientB.pid || clientA.pid == null}`);

    let q1Ready = false;
    if (initA || initB) {
      results.q[1] = { status: "Inconclusive", note: `initialize-${initA || initB}` };
    } else {
      // Authenticate both at the same time: the case most likely to expose shared-login conflicts.
      const [authA, authB] = await Promise.all([authenticate(clientA), authenticate(clientB)]);
      if (!authA && !authB) {
        q1Ready = true;
      } else if (authA && authB) {
        // Both refused: the machine is not logged in (or similar). Not evidence against concurrency.
        results.q[1] = { status: "Inconclusive", note: `environment-${authA}` };
      } else {
        // One of two simultaneous logins failed while the other succeeded.
        results.q[1] = { status: "Failed", note: `one-process-auth-failed-${authA || authB}` };
      }
    }

    if (q1Ready) {
      const created = await Promise.allSettled([clientA.createSession(), clientB.createSession()]);
      const errors = created.filter((entry) => entry.status === "rejected").map((entry) => categorizeProbeError(entry.reason).kind);
      onLog(`session.new.A=${created[0].status === "fulfilled" ? "ok" : "error"} session.new.B=${created[1].status === "fulfilled" ? "ok" : "error"}`);
      if (errors.length > 0) {
        results.q[1] = { status: "Inconclusive", note: `session-new-${errors[0]}` };
        q1Ready = false;
      } else if (clientA.sessionId === clientB.sessionId) {
        results.q[1] = { status: "Failed", note: "sessions-not-distinct" };
        q1Ready = false;
      } else {
        results.q[1] = { status: "Confirmed", note: "two-processes-authenticated-distinct-sessions" };
      }
    }
    onLog(formatProcessState("A", clientA.state()));
    onLog(formatProcessState("B", clientB.state()));

    if (q1Ready) {
      await sample(clientA, "idle-two");
      await sample(clientB, "idle-two");

      // ---- Q2: two prompts in flight; progress compared on one clock -------------------------
      const promptA = clientA.prompt("slow", { timeoutMs: promptTimeoutMs });
      await delay(options.staggerMs ?? 50);
      const promptB = clientB.prompt("slow", { timeoutMs: promptTimeoutMs });
      // Sample "working" only once both sessions are visibly streaming (bounded wait); a fixed
      // delay can land before the provider starts and measure waiting instead of work.
      const sampleWaitStart = now();
      while (now() - sampleWaitStart < (options.workingSampleWaitMs ?? 30_000)) {
        if (!clientA.promptOpen || !clientB.promptOpen) break;
        if (clientA.progressEvents >= 1 && clientB.progressEvents >= 1) break;
        await delay(options.pollMs ?? 25);
      }
      const streaming = clientA.promptOpen && clientB.promptOpen && clientA.progressEvents >= 1 && clientB.progressEvents >= 1;
      await sample(clientA, streaming ? "working" : "working-unconfirmed");
      await sample(clientB, streaming ? "working" : "working-unconfirmed");
      await Promise.all([promptA, promptB]);
      const timingA = clientA.timing(origin);
      const timingB = clientB.timing(origin);
      onLog(formatPromptTiming("q2.A", timingA));
      onLog(formatPromptTiming("q2.B", timingB));
      const overlap = classifyOverlap(timingA, timingB);
      results.overlap = overlap;
      onLog(formatOverlap(overlap));
      results.q[2] = { status: overlapStatus(overlap), note: overlap.detail };

      // ---- Q3: cancel A's turn mid-flight; B must finish and stay usable ---------------------
      if (clientA.alive && clientB.alive) {
        const cancelA = clientA.prompt("long", { timeoutMs: promptTimeoutMs });
        const cancelB = clientB.prompt("long", { timeoutMs: promptTimeoutMs });
        const waitStart = now();
        const cancelWaitMs = options.cancelWaitMs ?? 30_000;
        while (now() - waitStart < cancelWaitMs) {
          if (!clientA.promptOpen || !clientB.promptOpen) break;
          if (clientA.progressEvents >= 1 && clientB.progressEvents >= 1) break;
          await delay(options.pollMs ?? 25);
        }
        const facts = { cancelSent: false, skipReason: null };
        if (!clientA.promptOpen) facts.skipReason = "A-finished-before-cancel";
        else if (!clientB.promptOpen) facts.skipReason = "B-finished-before-cancel";
        else if (clientA.progressEvents < 1 || clientB.progressEvents < 1) facts.skipReason = "no-progress-before-cancel";
        else {
          try {
            clientA.cancelSession();
            facts.cancelSent = true;
            onLog("cancel.A=sent");
          } catch (error) {
            facts.skipReason = `cancel-send-${categorizeProbeError(error).kind}`;
          }
        }
        if (!facts.cancelSent) {
          // Do not leave a 300-line turn running: cancel only the probe's own open sessions.
          for (const client of [clientA, clientB]) {
            if (client.promptOpen) {
              try { client.cancelSession(); } catch { /* gone */ }
            }
          }
        }
        const turnA = await cancelA;
        const turnB = await cancelB;
        onLog(formatPromptTiming("q3.A", clientA.timing(origin)));
        onLog(formatPromptTiming("q3.B", clientB.timing(origin)));
        facts.aStopReason = turnA.stopReason;
        facts.aErrorKind = turnA.errorKind;
        facts.bStopReason = turnB.stopReason;
        facts.bErrorKind = turnB.errorKind;
        facts.bAliveAfter = clientB.alive;
        if (facts.cancelSent && clientB.alive) {
          const followUp = await clientB.prompt("harmless", { timeoutMs: promptTimeoutMs });
          onLog(formatPromptTiming("q3.B-follow-up", clientB.timing(origin)));
          facts.bFollowUpStopReason = followUp.stopReason;
          facts.bFollowUpErrorKind = followUp.errorKind;
          facts.bAliveAfter = clientB.alive;
        }
        const cancel = classifyCancelIsolation(facts);
        results.cancel = cancel;
        onLog(formatCancelIsolation(facts, cancel));
        results.q[3] = { status: cancel.status, note: cancel.detail };
      } else {
        results.q[3] = { status: "Inconclusive", note: "process-not-alive-after-q2" };
      }

      // ---- Q4a: discovery of both probe sessions, bounded pagination -------------------------
      const expected = {
        A: { sessionId: clientA.sessionId, cwd: cwdA },
        B: { sessionId: clientB.sessionId, cwd: cwdB },
      };
      let discovery;
      if (clientA.listCap !== true) {
        discovery = { status: "Inconclusive", detail: "list-not-advertised", pages: 0, rows: 0, found: {}, cwdMatch: {}, exhausted: false };
      } else if (!clientA.alive) {
        discovery = { status: "Inconclusive", detail: "process-not-alive", pages: 0, rows: 0, found: {}, cwdMatch: {}, exhausted: false };
      } else {
        const pages = [];
        const cursors = new Set();
        let cursor = null;
        let exhausted = false;
        let listError = null;
        const maxPages = options.maxListPages ?? 10;
        for (let page = 0; page < maxPages; page += 1) {
          let result;
          try {
            result = await clientA.listSessions(cursor ? { cursor } : {});
          } catch (error) {
            listError = error;
            break;
          }
          pages.push(result);
          const next = typeof result?.nextCursor === "string" && result.nextCursor ? result.nextCursor : null;
          if (!next) {
            exhausted = true;
            break;
          }
          if (summarizeDiscovery({ pages, expected, samePath }).status === "Confirmed") break;
          if (cursors.has(next)) break; // a repeating cursor would loop forever
          cursors.add(next);
          cursor = next;
        }
        if (listError) {
          onLog(formatListError("discovery", listError));
          discovery = { status: "Inconclusive", detail: `list-error-${categorizeProbeError(listError).kind}`, pages: pages.length, rows: 0, found: {}, cwdMatch: {}, exhausted: false };
        } else {
          discovery = summarizeDiscovery({ pages, exhausted, expected, samePath });
        }
      }
      results.discovery = discovery;
      onLog(formatDiscovery(discovery));
    }

    // ---- Q5 (originals): close stdin, measure exit ---------------------------------------------
    const sessionsToRestore = q1Ready ? [["C", "A", clientA.sessionId, cwdA], ["D", "B", clientB.sessionId, cwdB]] : [];
    const originals = await Promise.all([disposeClient(clientA), disposeClient(clientB)]);
    // dispose() can report exited=false when a child survives stdin EOF, kill() and SIGKILL.
    const originalsExited = originals.every((life) => life.exited === true)
      && clientA.exited && clientB.exited;

    // ---- Q4b: restore each session in a FRESH process, in its original cwd ---------------------
    // Only once A and B have actually exited, so a session never has two live owners. If either
    // original may still be alive, no restorer is spawned and no session/load is sent.
    if (sessionsToRestore.length === 2 && !originalsExited) {
      onLog("restore=skipped reason=original-process-still-alive");
      results.q[4] = { status: "Inconclusive", note: "restore-skipped-original-process-still-alive" };
    } else if (sessionsToRestore.length === 2) {
      const restorers = [];
      for (const [label, , , cwd] of sessionsToRestore) {
        const client = makeClient(label, cwd);
        const initError = await handshake(client);
        const authError = initError ? null : await authenticate(client);
        restorers.push({ client, initError, authError });
      }
      if (restorers[0].client.started && !restorers[0].initError) await sample(restorers[0].client, "restored-idle");
      const facts = await Promise.all(restorers.map(async ({ client, initError, authError }, index) => {
        const sessionId = sessionsToRestore[index][2];
        const record = { setupErrorKind: initError || authError, loadAdvertised: client.supportsLoadSession, loaded: false, replayEvents: 0 };
        if (record.setupErrorKind || !record.loadAdvertised) return record;
        try {
          const loaded = await client.loadSession(sessionId);
          record.loaded = true;
          record.replayEvents = loaded.replayEvents;
        } catch (error) {
          record.loadErrorKind = categorizeProbeError(error).kind;
          return record;
        }
        const followUp = await client.prompt("harmless", { timeoutMs: promptTimeoutMs });
        record.followUpStopReason = followUp.stopReason;
        record.followUpErrorKind = followUp.errorKind;
        return record;
      }));
      const restores = facts.map((record, index) => {
        const [label, source] = sessionsToRestore[index];
        const classification = classifyRestore(record);
        results.restores[label] = classification;
        onLog(formatRestore(label, source, record, classification));
        return classification;
      });
      await Promise.all(restorers.map(({ client }) => disposeClient(client)));
      const q4 = combineQ4(results.discovery, restores);
      results.q[4] = q4;
    } else if (q1Ready) {
      results.q[4] = { status: "Inconclusive", note: "restore-not-run" };
    } else {
      results.q[4] = { status: "Inconclusive", note: "q1-not-confirmed" };
    }
  } catch (error) {
    results.interrupted = true;
    onLog(formatFatal(error));
  } finally {
    // Cleanup runs on every path, and only for children this probe spawned.
    for (const client of clients) {
      try { await disposeClient(client); } catch { /* ignore */ }
    }
    for (const dir of temps) {
      try { await rm(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  for (const client of clients) {
    const counters = client.counters;
    const stderr = formatStderrActivity(client.stderrBytes);
    onLog(
      `transport.${client.label} malformed_lines=${counters.malformedLines} unknown_responses=${counters.unknownResponses}`
      + ` foreign_updates=${counters.foreignUpdates} permission_denials=${counters.permissionDenials}${stderr ? ` ${stderr}` : ""}`,
    );
  }

  const lifecycle = classifyLifecycle(Object.values(results.lifecycle));
  results.q[5] = lifecycle;
  if (measured) results.q[7] = { status: "Measured", note: "observation-only-no-thresholds" };
  results.q[6] = { status: "Inconclusive", note: "manual PID procedure only; see docs/design.md, Agent processes" };
  if (results.interrupted) {
    for (const id of [1, 2, 3, 4]) {
      if (results.q[id].status === "Inconclusive" && results.q[id].note === "not-run") results.q[id].note = "interrupted";
    }
  }
  return finish();
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    printHelp();
    return;
  }
  if (args.live) {
    await runConcurrentProbe({ mode: "live", approveUsage: args.approveUsage });
    return;
  }
  await runConcurrentProbe({ mode: "check-env" });
}

const entry = typeof process.argv[1] === "string" ? process.argv[1].replace(/\\/g, "/") : "";
const isDirect = entry.endsWith("/probe-concurrent-sessions.mjs")
  || entry.endsWith("probe-concurrent-sessions.mjs");

if (isDirect) {
  try {
    await main();
  } catch (error) {
    process.stdout.write(`${formatFatal(error)}\n`);
    process.exitCode = 1;
  }
}
