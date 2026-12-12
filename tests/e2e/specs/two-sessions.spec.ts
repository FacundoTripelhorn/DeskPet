/**
 * Two live conversations in two project folders, in the real app with real agent processes
 * (docs/agent/verification-matrix.md, "Two concurrent sessions").
 */
import { agentsIn, endProcess, isRunning, runningAgents } from "../support/agents";
import { expect, projectFolder, test, type DeskPet } from "../support/deskpet";

const ALPHA = "Refactor the alpha service";
const BETA = "Write tests for beta";
const GAMMA = "Tidy up gamma";
const Status = Object.freeze({ WORKING: "Working", DISCONNECTED: "Disconnected" });
const CAPACITY_NOTE = "2 of 2 Cursor sessions are running";
const NEEDS_YOU_ELSEWHERE = /Needs you\s*·\s*in another conversation/;

/** The highest "<folder> chunk <n>" the conversation on screen shows. */
async function lastChunk(deskpet: DeskPet, folder: string): Promise<number> {
  const text = await deskpet.transcript().innerText();
  const numbers = [...text.matchAll(new RegExp(`${folder} chunk (\\d+)`, "g"))].map((match) => Number(match[1]));
  return numbers.length ? Math.max(...numbers) : 0;
}

/** Open the panel and start a streaming reply in alpha, then one in beta (on screen). */
async function startBoth(deskpet: DeskPet, alpha: string, beta: string): Promise<void> {
  await deskpet.openPanel();
  await deskpet.startIn(alpha, ALPHA);
  await expect(deskpet.transcript()).toContainText("alpha chunk 2");
  await deskpet.startIn(beta, BETA);
  await expect(deskpet.transcript()).toContainText("beta chunk 2");
}

test("two replies stream at once, and each conversation keeps its own messages and draft", async ({ deskpet, profile }) => {
  const alpha = projectFolder(profile, "alpha");
  const beta = projectFolder(profile, "beta");
  await startBoth(deskpet, alpha, beta);

  const running = runningAgents(profile.agentDir);
  expect(running, "one agent process per conversation").toHaveLength(2);
  expect(agentsIn(profile.agentDir, alpha)).toHaveLength(1);
  expect(agentsIn(profile.agentDir, beta)).toHaveLength(1);

  await deskpet.composer().fill("a draft for beta");
  const betaBefore = await lastChunk(deskpet, "beta");

  await deskpet.switchTo(ALPHA);
  await expect(deskpet.transcript()).toContainText(ALPHA);
  await expect(deskpet.transcript()).not.toContainText("beta chunk");
  await expect(deskpet.composer()).toHaveValue("");
  const alphaShown = await lastChunk(deskpet, "alpha");
  await expect.poll(() => lastChunk(deskpet, "alpha"), { message: "alpha keeps streaming on screen" }).toBeGreaterThan(alphaShown);

  await deskpet.openHistory();
  await expect(deskpet.activeRow(ALPHA)).toContainText(Status.WORKING);
  await expect(deskpet.activeRow(BETA)).toContainText(Status.WORKING);

  await deskpet.switchTo(BETA);
  await expect(deskpet.composer()).toHaveValue("a draft for beta");
  await expect(deskpet.transcript()).not.toContainText("alpha chunk");
  expect(await lastChunk(deskpet, "beta"), "beta kept streaming in the background").toBeGreaterThan(betaBefore);
  expect(runningAgents(profile.agentDir).map((agent) => agent.pid)).toEqual(running.map((agent) => agent.pid));
});

test("Stop and End session act on one conversation only, and a third start at 2/2 starts nothing", async ({ deskpet, profile }) => {
  const alpha = projectFolder(profile, "alpha");
  const beta = projectFolder(profile, "beta");
  const gamma = projectFolder(profile, "gamma");
  await startBoth(deskpet, alpha, beta);
  const [alphaAgent] = agentsIn(profile.agentDir, alpha);
  const [betaAgent] = agentsIn(profile.agentDir, beta);

  await deskpet.panel.getByRole("button", { name: "Cancel current reply" }).click();
  await expect(deskpet.panel.getByRole("button", { name: "Cancel current reply" })).toHaveCount(0);
  await deskpet.openHistory();
  await expect(deskpet.activeRow(ALPHA)).toContainText(Status.WORKING);
  await expect(deskpet.activeRow(BETA)).not.toContainText(Status.WORKING);
  expect(isRunning(alphaAgent.pid) && isRunning(betaAgent.pid), "Stop ends no process").toBe(true);

  await deskpet.panel.getByRole("button", { name: "Back" }).click();
  await deskpet.startIn(gamma, GAMMA);
  await expect(deskpet.panel.getByText(CAPACITY_NOTE)).toBeVisible();
  expect(agentsIn(profile.agentDir, gamma), "no third agent is started").toHaveLength(0);
  expect(runningAgents(profile.agentDir)).toHaveLength(2);

  await deskpet.panel.getByRole("button", { name: "Show Active now in History" }).click();
  await deskpet.activeRow(ALPHA).getByRole("button", { name: /^End session for/ }).click();
  await deskpet.panel.getByRole("group", { name: "Confirm end session" }).getByRole("button", { name: /end/i }).first().click();
  await expect.poll(() => isRunning(alphaAgent.pid), { message: "ending alpha ends its agent" }).toBe(false);
  expect(isRunning(betaAgent.pid), "beta's agent keeps running").toBe(true);
  await deskpet.openHistory();
  await expect(deskpet.activeRow(ALPHA)).toHaveCount(0);
  await expect(deskpet.activeRow(BETA)).toHaveCount(1);
});

test("a background agent that dies shows Disconnected and ends nothing else", async ({ deskpet, profile }) => {
  const alpha = projectFolder(profile, "alpha");
  const beta = projectFolder(profile, "beta");
  await startBoth(deskpet, alpha, beta);
  const [alphaAgent] = agentsIn(profile.agentDir, alpha);
  const [betaAgent] = agentsIn(profile.agentDir, beta);

  endProcess(alphaAgent.pid);
  const strip = deskpet.panel.locator(".attention-strip");
  await expect(strip).toContainText(Status.DISCONNECTED);
  await expect(strip).toContainText(ALPHA);
  await expect(strip.getByRole("button", { name: `Open “${ALPHA}”` })).toBeVisible();
  expect(isRunning(betaAgent.pid)).toBe(true);
  const betaNow = await lastChunk(deskpet, "beta");
  await expect.poll(() => lastChunk(deskpet, "beta"), { message: "beta keeps streaming" }).toBeGreaterThan(betaNow);
});

test("a request in the background conversation shows Needs you elsewhere, and is answered there", async ({ deskpet, profile }) => {
  const alpha = projectFolder(profile, "alpha");
  const beta = projectFolder(profile, "beta");
  await deskpet.openPanel();
  await deskpet.startIn(alpha, `${ALPHA}, ask first`);
  await expect(deskpet.panel.getByRole("button", { name: "Deny" })).toBeVisible();

  await deskpet.startIn(beta, BETA);
  await expect(deskpet.transcript()).toContainText("beta chunk 1");
  const strip = deskpet.panel.locator(".needs-you-strip");
  await expect(strip).toContainText("Cursor is waiting for an answer in");
  await expect(strip).toContainText("alpha");

  // With the panel closed, Dinosaurio says so on the desktop, and the Quick Bubble too.
  await deskpet.panel.getByRole("button", { name: "Close panel" }).click();
  await expect(deskpet.pet.getByRole("button", { name: NEEDS_YOU_ELSEWHERE })).toBeVisible();
  await deskpet.pet.locator("canvas.dino").click();
  await expect(deskpet.pet.getByText(NEEDS_YOU_ELSEWHERE)).toBeVisible();

  await deskpet.openPanel();
  await strip.getByRole("button", { name: /^Review/ }).click();
  await expect(deskpet.transcript()).toContainText(ALPHA);
  await deskpet.panel.getByRole("button", { name: "Deny" }).click();
  await expect(deskpet.panel.getByRole("button", { name: "Deny" })).toHaveCount(0);
  await expect(deskpet.pet.getByRole("button", { name: NEEDS_YOU_ELSEWHERE })).toHaveCount(0);
  expect(runningAgents(profile.agentDir), "answering ends no process").toHaveLength(2);
});

test("Continue in Cursor while another reply runs starts a second agent and stops nothing", async ({ deskpet, profile }) => {
  const alpha = projectFolder(profile, "alpha");
  const beta = projectFolder(profile, "beta");
  const shortAlpha = `${ALPHA}, short`;
  await deskpet.openPanel();
  await deskpet.startIn(alpha, shortAlpha);
  await expect(deskpet.transcript()).toContainText("alpha chunk 3");
  await expect(deskpet.panel.getByRole("button", { name: "Cancel current reply" })).toHaveCount(0);
  await deskpet.startIn(beta, BETA);
  await expect(deskpet.transcript()).toContainText("beta chunk 1");

  await deskpet.openHistory();
  await deskpet.activeRow(shortAlpha).getByRole("button", { name: /^End session for/ }).click();
  await deskpet.panel.getByRole("group", { name: "Confirm end session" }).getByRole("button", { name: "End session" }).click();
  const [firstAlpha] = agentsIn(profile.agentDir, alpha);
  await expect.poll(() => isRunning(firstAlpha.pid), { message: "ending alpha ends its agent" }).toBe(false);

  // Ending shows alpha; back on beta, alpha is a saved conversation in History.
  await deskpet.switchTo(BETA);
  await deskpet.openHistory();
  await deskpet.panel.locator(".history-list:not(.active-now-list) .history-open").filter({ hasText: shortAlpha }).click();
  const betaNow = await runningAgents(profile.agentDir);
  await deskpet.panel.getByRole("button", { name: "Continue in Cursor" }).click();
  await expect.poll(() => agentsIn(profile.agentDir, alpha).length, { message: "Continue starts a new agent in alpha" }).toBe(2);
  expect(runningAgents(profile.agentDir).map((agent) => agent.cwd)).toHaveLength(2);
  expect(betaNow.every((agent) => isRunning(agent.pid)), "beta's agent keeps running").toBe(true);

  await deskpet.openHistory();
  await expect(deskpet.activeRow(BETA)).toContainText(Status.WORKING);
  await expect(deskpet.panel.locator(".active-now li.active-row")).toHaveCount(2);
});
