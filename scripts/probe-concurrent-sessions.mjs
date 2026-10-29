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
import { delimiter, dirname, join } from "node:path";
import { resolveAgentLaunch } from "../src/providers/cursor/launch.mjs";
import { createAcpProbeClient } from "./probe-concurrent-client.mjs";
import {
  categorizeProbeError,
  classifyOverlap,
  formatAuthFailure,
  formatAuthMethods,
  formatCancelIsolation,
  formatFatal,
  formatLaunchLine,
  formatLifecycle,
  formatListError,
  formatListSummary,
  formatOverlap,
  formatProcessState,
  formatPromptTiming,
  formatQuestionStatus,
  formatResourceSample,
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

Live concurrency probe (two ACP processes, short read-only prompts; may consume usage):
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

/**
 * @param {object} options
 * @param {"check-env"|"live"} options.mode
 * @param {boolean} [options.approveUsage]
 * @param {(opts: { cwd: string }) => any} [options.spawnChild]
 * @param {{ note?: string }} [options.launch]
 * @param {(line: string) => void} [options.onLog]
 * @param {(pid: number, phase: string) => Promise<object>} [options.resourceSampler]
 * @param {() => number} [options.now]
 * @param {number} [options.requestTimeoutMs]
 * @param {number} [options.graceMs]
 * @param {number} [options.forceAfterMs]
 * @param {boolean} [options.skipTempDirs] - tests supply cwd via spawnChild closure
 * @param {{ a: string, b: string }} [options.cwds]
 */
export async function runConcurrentProbe(options = {}) {
  const mode = options.mode || "check-env";
  const onLog = options.onLog || log;
  const now = options.now || (() => Date.now());
  const resourceSampler = options.resourceSampler || sampleProcessResources;
  const results = {
    mode,
    q: {
      1: { status: "Inconclusive", note: "" },
      2: { status: "Inconclusive", note: "" },
      3: { status: "Inconclusive", note: "" },
      4: { status: "Inconclusive", note: "" },
      5: { status: "Inconclusive", note: "" },
      6: { status: "Inconclusive", note: "manual-only; probe does not spawn long-running shells" },
      7: { status: "Not measured", note: "" },
    },
    overlap: null,
    recommendation: "INCONCLUSIVE",
  };

  let launch = options.launch;
  if (!launch) {
    try {
      launch = resolveProbeLaunch();
    } catch (error) {
      onLog(formatFatal(error?.transportError ? error : transportFailure(error)));
      results.q[1] = { status: "Failed", note: "launch-missing" };
      results.recommendation = "NO-GO";
      return results;
    }
  }

  onLog(formatLaunchLine({ note: launch.note || "injected", cwdProvided: true }));
  onLog(`mode=${mode}`);
  onLog(`platform=${process.platform}`);

  if (mode === "check-env") {
    onLog("check-env=ok (no ACP spawn; no prompts; no Cursor usage)");
    onLog("live_requires=--live --i-approve-cursor-usage");
    onLog(formatQuestionStatus(1, "Inconclusive", "check-env-only"));
    onLog(formatQuestionStatus(2, "Inconclusive", "check-env-only"));
    onLog(formatQuestionStatus(3, "Inconclusive", "check-env-only"));
    onLog(formatQuestionStatus(4, "Inconclusive", "check-env-only"));
    onLog(formatQuestionStatus(5, "Inconclusive", "check-env-only"));
    onLog(formatQuestionStatus(6, "Inconclusive", "manual-only"));
    onLog(formatQuestionStatus(7, "Not measured", "check-env-only"));
    onLog("recommendation=INCONCLUSIVE");
    return results;
  }

  if (!options.approveUsage) {
    onLog("FATAL kind=approval-required code=none");
    onLog("live prompts require --i-approve-cursor-usage (may consume Cursor usage)");
    results.recommendation = "INCONCLUSIVE";
    return results;
  }

  const spawnChild = options.spawnChild || defaultSpawnChild(launch);
  const temps = [];
  let clientA = null;
  let clientB = null;

  try {
    const cwdA = options.cwds?.a || await makeTempCwd("a");
    const cwdB = options.cwds?.b || await makeTempCwd("b");
    if (!options.cwds) {
      temps.push(cwdA, cwdB);
    }

    clientA = createAcpProbeClient({
      label: "A",
      cwd: cwdA,
      spawnChild,
      requestTimeoutMs: options.requestTimeoutMs,
      onLog,
      now,
    });
    clientB = createAcpProbeClient({
      label: "B",
      cwd: cwdB,
      spawnChild,
      requestTimeoutMs: options.requestTimeoutMs,
      onLog,
      now,
    });

    await Promise.all([clientA.start(), clientB.start()]);
    onLog(`spawn.both=ok independent=${clientA.pid !== clientB.pid || clientA.pid == null}`);

    // Q7 idle samples (one then two)
    const idleA = await resourceSampler(clientA.pid, "idle-one");
    onLog(formatResourceSample("A", idleA));
    const idleB = await resourceSampler(clientB.pid, "idle-two");
    onLog(formatResourceSample("B", idleB));
    if (idleA.available || idleB.available) {
      results.q[7] = { status: "Measured", note: "idle-samples" };
    }

    const [initA, initB] = await Promise.all([clientA.initialize(), clientB.initialize()]);
    onLog(formatAuthMethods(initA?.authMethods));
    onLog(formatAuthMethods(initB?.authMethods));
    onLog(formatProcessState("A", { ...clientA.state(), listCap: clientA.listCap, loadSession: clientA.supportsLoadSession }));
    onLog(formatProcessState("B", { ...clientB.state(), listCap: clientB.listCap, loadSession: clientB.supportsLoadSession }));

    let authOk = true;
    try {
      await Promise.all([clientA.authenticate(), clientB.authenticate()]);
      onLog("authenticate.A=ok");
      onLog("authenticate.B=ok");
    } catch (error) {
      authOk = false;
      onLog(formatAuthFailure(error));
      results.q[1] = { status: "Failed", note: categorizeProbeError(error).kind };
    }

    if (!authOk) {
      results.recommendation = "NO-GO";
      // Still measure lifecycle on whatever started.
    } else {
      try {
        await Promise.all([clientA.createSession(), clientB.createSession()]);
        onLog("session.new.A=ok");
        onLog("session.new.B=ok");
        onLog(formatProcessState("A", clientA.state()));
        onLog(formatProcessState("B", clientB.state()));
        results.q[1] = { status: "Confirmed", note: "two-auth-sessions" };
      } catch (error) {
        onLog(`session.new=ERROR kind=${categorizeProbeError(error).kind}`);
        results.q[1] = { status: "Failed", note: "session-new" };
        results.recommendation = "NO-GO";
      }
    }

    if (results.q[1].status === "Confirmed") {
      // Q2 overlapping prompts — settle each prompt as soon as it starts so a rejection
      // during the stagger (or sampling/cancel delays) cannot become unhandled.
      const promptTimeout = options.promptTimeoutMs ?? 120_000;
      const settlePrompt = (promise) => promise.then(
        (value) => ({ status: "fulfilled", value }),
        (reason) => ({ status: "rejected", reason }),
      );
      const settledA = settlePrompt(clientA.prompt("slow", { timeoutMs: promptTimeout }));
      // Small stagger so both are clearly in flight but B starts while A is pending.
      await new Promise((r) => setTimeout(r, options.staggerMs ?? 50));
      const settledB = settlePrompt(clientB.prompt("slow", { timeoutMs: promptTimeout }));
      const bothPrompts = Promise.all([settledA, settledB]);

      // Resource sample while both should be working
      await new Promise((r) => setTimeout(r, options.workingSampleDelayMs ?? 200));
      const workA = await resourceSampler(clientA.pid, "working");
      const workB = await resourceSampler(clientB.pid, "working");
      onLog(formatResourceSample("A", workA));
      onLog(formatResourceSample("B", workB));
      if (workA.available || workB.available) {
        results.q[7] = { status: "Measured", note: "idle-and-working" };
      }

      // Q3: cancel A while both pending (best-effort)
      let cancelTested = false;
      if (options.skipCancel !== true) {
        await new Promise((r) => setTimeout(r, options.cancelAfterMs ?? 300));
        if (clientA.timing().completedMs == null) {
          try {
            clientA.cancelSession();
            cancelTested = true;
            onLog("cancel.A=sent");
          } catch (error) {
            onLog(`cancel.A=ERROR kind=${categorizeProbeError(error).kind}`);
          }
        } else {
          onLog("cancel.A=skipped already-complete");
        }
      }

      const settled = await bothPrompts;
      onLog(formatPromptTiming("A", clientA.timing()));
      onLog(formatPromptTiming("B", clientB.timing()));

      const overlap = classifyOverlap(clientA.timing(), clientB.timing());
      results.overlap = overlap;
      onLog(formatOverlap(overlap));

      if (overlap.kind === "overlapping-progress") {
        results.q[2] = { status: "Confirmed", note: overlap.detail };
      } else if (overlap.kind === "concurrent-pending-only") {
        results.q[2] = { status: "Inconclusive", note: overlap.detail };
      } else if (overlap.kind === "failed") {
        results.q[2] = { status: "Failed", note: overlap.detail };
      } else {
        results.q[2] = { status: "Inconclusive", note: overlap.detail };
      }

      if (cancelTested) {
        const aStop = clientA.timing().stopReason;
        const bOk = settled[1].status === "fulfilled" && clientB.alive !== false;
        onLog(formatCancelIsolation({
          cancelledLabel: "A",
          otherLabel: "B",
          cancelledStop: aStop,
          otherAlive: clientB.alive,
          otherCompleted: clientB.timing().completedMs != null,
          otherErrorKind: clientB.timing().errorKind,
        }));
        if (aStop === "cancelled" && bOk && clientB.timing().errorKind == null) {
          results.q[3] = { status: "Confirmed", note: "A-cancelled-B-independent" };
        } else if (aStop === "end_turn") {
          results.q[3] = { status: "Inconclusive", note: "A-finished-before-cancel-effect" };
        } else {
          results.q[3] = { status: "Inconclusive", note: "cancel-outcome-unclear" };
        }
      } else {
        results.q[3] = { status: "Inconclusive", note: "cancel-not-tested" };
      }

      // Q4 discovery / load
      try {
        if (clientA.listCap === true) {
          const listedA = await clientA.listSessions({});
          for (const line of formatListSummary("A", listedA, cwdA)) onLog(line);
          const listedB = await clientB.listSessions({});
          for (const line of formatListSummary("B", listedB, cwdB)) onLog(line);
        } else {
          onLog("session/list=NOT ADVERTISED");
        }
        if (clientB.supportsLoadSession === true && clientB.hasSession) {
          await clientB.loadSession();
          onLog("session.load.B=ok");
          results.q[4] = { status: "Confirmed", note: "list-and-load-ok" };
        } else if (clientA.listCap === true) {
          results.q[4] = { status: "Inconclusive", note: "list-ok-load-skipped" };
        } else {
          results.q[4] = { status: "Inconclusive", note: "list-absent" };
        }
      } catch (error) {
        onLog(formatListError("discovery", error));
        results.q[4] = { status: "Failed", note: categorizeProbeError(error).kind };
      }
    }

    // Q5 lifecycle
    const lifeA = await clientA.dispose({
      graceMs: options.graceMs ?? 5_000,
      forceAfterMs: options.forceAfterMs ?? 3_000,
    });
    const lifeB = await clientB.dispose({
      graceMs: options.graceMs ?? 5_000,
      forceAfterMs: options.forceAfterMs ?? 3_000,
    });
    clientA = null;
    clientB = null;
    onLog(formatLifecycle("A", lifeA));
    onLog(formatLifecycle("B", lifeB));
    if (lifeA.exited && lifeB.exited) {
      results.q[5] = {
        status: "Confirmed",
        note: lifeA.forced || lifeB.forced ? "exited-with-force" : "graceful-stdin-eof",
      };
    } else {
      results.q[5] = { status: "Failed", note: "process-still-alive" };
    }

    // Q6 remains manual
    onLog(formatQuestionStatus(6, "Inconclusive", "manual PID procedure only; see TECHNICAL_SPIKE"));

    for (const [id, entry] of Object.entries(results.q)) {
      onLog(formatQuestionStatus(id, entry.status, entry.note));
    }

    const q1 = results.q[1].status;
    const q2 = results.q[2].status;
    const q3 = results.q[3].status;
    if (q1 === "Confirmed" && q2 === "Confirmed" && (q3 === "Confirmed" || q3 === "Inconclusive")) {
      results.recommendation = q3 === "Confirmed" ? "GO" : "INCONCLUSIVE";
      if (q3 === "Inconclusive" && q2 === "Confirmed" && q1 === "Confirmed" && results.q[5].status === "Confirmed") {
        // Overlap confirmed is the feasibility gate; cancel inconclusive is acceptable with note.
        results.recommendation = "GO";
      }
    } else if (q1 === "Failed" || q2 === "Failed") {
      results.recommendation = "NO-GO";
    } else {
      results.recommendation = "INCONCLUSIVE";
    }
    onLog(`recommendation=${results.recommendation}`);
  } catch (error) {
    onLog(formatFatal(error));
    results.recommendation = "NO-GO";
    onLog(`recommendation=${results.recommendation}`);
  } finally {
    try { if (clientA) await clientA.dispose({ graceMs: 2_000, forceAfterMs: 1_000 }); } catch { /* ignore */ }
    try { if (clientB) await clientB.dispose({ graceMs: 2_000, forceAfterMs: 1_000 }); } catch { /* ignore */ }
    for (const dir of temps) {
      try { await rm(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  return results;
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
