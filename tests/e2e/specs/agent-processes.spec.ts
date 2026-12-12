/**
 * What happens to the agent processes when DeskPet quits or is ended, in the real app
 * (docs/design.md, "Agent processes"; docs/agent/verification-matrix.md).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { agentsIn, describeProcesses, endProcess, isRunning, runningAgents, until } from "../support/agents";
import { DeskPet, expect, projectFolder, test } from "../support/deskpet";

const LEDGER_FILE = "cursor-processes.json";
/** The guard polls DeskPet's PID every second; this leaves room for a slow runner. */
const GUARD_MS = 20_000;

interface LedgerEntry {
  owner?: { pid: number };
  guard?: { pid: number };
  agent?: { pid: number };
}

function ledgerEntries(userData: string): LedgerEntry[] {
  return (JSON.parse(readFileSync(path.join(userData, LEDGER_FILE), "utf8")) as { entries: LedgerEntry[] }).entries;
}

async function startTwo(deskpet: DeskPet, alpha: string, beta: string): Promise<void> {
  await deskpet.openPanel();
  await deskpet.startIn(alpha, "Long work in alpha");
  await expect(deskpet.transcript()).toContainText("alpha chunk 1");
  await deskpet.startIn(beta, "Long work in beta");
  await expect(deskpet.transcript()).toContainText("beta chunk 1");
}

test("quitting during two replies ends both agents", async ({ deskpet, profile }) => {
  await startTwo(deskpet, projectFolder(profile, "alpha"), projectFolder(profile, "beta"));
  const running = runningAgents(profile.agentDir);
  expect(running).toHaveLength(2);

  await deskpet.quit();
  await until(() => running.every((agent) => !isRunning(agent.pid)), "both agents to end");
});

test("DeskPet ended from Task Manager: its guards end both agents", async ({ deskpet, profile }) => {
  await startTwo(deskpet, projectFolder(profile, "alpha"), projectFolder(profile, "beta"));
  const running = runningAgents(profile.agentDir);
  expect(running).toHaveLength(2);

  const entries = ledgerEntries(profile.userData);
  expect(entries.map((entry) => entry.owner?.pid), "the PID ended is the one that owns the agents").toEqual([deskpet.pid, deskpet.pid]);
  const pids = [deskpet.pid, ...entries.flatMap((entry) => [entry.guard?.pid ?? 0, entry.agent?.pid ?? 0])];
  endProcess(deskpet.pid);
  await until(() => running.every((agent) => !isRunning(agent.pid)), "both agents to end", GUARD_MS).catch((error: Error) => {
    throw new Error(`${error.message} DeskPet ${deskpet.pid}, ledger ${JSON.stringify(entries)}\n${describeProcesses(path.basename(profile.root), pids)}`);
  });
});

test("if DeskPet and the guard die together, the next start ends the agent they left", async ({ profile }) => {
  const alpha = projectFolder(profile, "alpha");
  const first = await DeskPet.launch(profile);
  let second: DeskPet | undefined;
  try {
    await first.openPanel();
    await first.startIn(alpha, "Long work in alpha");
    await expect(first.transcript()).toContainText("alpha chunk 1");
    const [agent] = agentsIn(profile.agentDir, alpha);
    const [entry] = ledgerEntries(profile.userData);
    expect(entry.agent?.pid, "the ledger records the agent").toBe(agent.pid);
    const guard = entry.guard?.pid;
    expect(guard, "the ledger records the guard").toBeDefined();

    // The guard first, so it cannot end its agent; then DeskPet, before it can.
    endProcess(guard as number);
    endProcess(first.pid);
    await until(() => !isRunning(first.pid) && !isRunning(guard as number), "DeskPet and the guard to end");
    expect(isRunning(agent.pid), "the agent is left running").toBe(true);

    second = await DeskPet.launch(profile);
    await until(() => !isRunning(agent.pid), "the next start to end the agent left behind", GUARD_MS);
    await expect.poll(() => ledgerEntries(profile.userData).length, { message: "its record is removed" }).toBe(0);
  } finally {
    // Both are cleaned up even if one fails to quit; the first failure is still reported.
    const results = await Promise.allSettled([second?.quit(), first.quit()]);
    for (const agent of runningAgents(profile.agentDir)) endProcess(agent.pid);
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  }
});
