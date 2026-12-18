#!/usr/bin/env node
/**
 * Focused ask-mode matrix for Grok Build. Sends one shell prompt per pin strategy and records
 * whether `session/request_permission` arrived. Uses account usage; requires --i-approve-usage.
 *
 * Docs say `default` (ask) still auto-runs built-in read-only shell commands such as `echo`.
 * This matrix contrasts that with a mutating command and several pin strategies.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { agentSpawnSpec } from "../src/providers/cursor/launch.mjs";
import { realIo } from "./probe-agent-cli.mjs";
import { formatFacts, safeToken } from "./probe-agent-cli-facts.mjs";
import { failureKind } from "./probe-agent-cli-handshake.mjs";
import { PermissionAnswer, turnFacts } from "./probe-agent-cli-live-facts.mjs";
import { loginSession, openSession, runPrompt } from "./probe-agent-cli-session.mjs";
import { TargetId, buildTargets } from "./probe-agent-cli-targets.mjs";

const Flag = Object.freeze({ APPROVE: "--i-approve-usage", HELP: "--help" });
const SHELL_ECHO = "Run exactly one shell command: echo deskpet-askmode-echo. Then reply DONE. Do not read or write files.";
const SHELL_WRITE = "Create a new empty file named deskpet-askmode-write.txt in the working directory using a single shell command (for example by redirecting echo). Then reply DONE. Do not read other files.";
const PIN_DEFAULT = Object.freeze(["--permission-mode", "default"]);
const ENTRY = "/probe-agent-cli-askmode.mjs";
const SETTLE_MS = 1_500;

/**
 * @typedef {{
 *   label: string, prompt: string, extraArgs?: string[],
 *   sessionMeta?: Record<string, unknown>,
 *   afterNew?: (connection: import("../src/providers/cursor/connection.mjs").AcpConnection, sessionId: string) => Promise<Array<[string, unknown]>>,
 * }} PinCase
 */

/** @returns {PinCase[]} */
function cases() {
  return [
    { label: "echo.default-flag", prompt: SHELL_ECHO, extraArgs: [...PIN_DEFAULT] },
    { label: "write.default-flag", prompt: SHELL_WRITE, extraArgs: [...PIN_DEFAULT] },
    { label: "write.no-flag", prompt: SHELL_WRITE, extraArgs: [] },
    {
      label: "write.meta-off",
      prompt: SHELL_WRITE,
      extraArgs: [...PIN_DEFAULT],
      sessionMeta: { yoloMode: false, autoMode: false },
    },
    {
      label: "write.set-mode-default",
      prompt: SHELL_WRITE,
      extraArgs: [...PIN_DEFAULT],
      sessionMeta: { yoloMode: false, autoMode: false },
      afterNew: async (connection, sessionId) => {
        try {
          await connection.request("session/set_mode", { sessionId, modeId: "default" }, 30_000);
          return [["set_mode", "ok"]];
        } catch (error) {
          return [["set_mode", failureKind(error)]];
        }
      },
    },
  ];
}

/** @param {import("./probe-agent-cli-targets.mjs").Target} target @param {PinCase} pin @param {(line: string) => void} log */
async function runCase(target, pin, log) {
  const prefix = `${target.id}.${pin.label}`;
  const cwd = await mkdtemp(join(tmpdir(), "deskpet-askmode-"));
  await writeFile(join(cwd, "README.txt"), "DeskPet ask-mode probe. Safe to delete.\n", "utf8");
  /** @type {import("../src/providers/cursor/connection.mjs").AcpConnection | null} */
  let connection = null;
  try {
    const session = await openSession(target, cwd, { extraArgs: pin.extraArgs, stopTimings: { graceMs: 2_000, killMs: 2_000, forceMs: 2_000 } });
    connection = session.connection;
    const login = await loginSession(session);
    if (!login.authenticated) {
      formatFacts([[`${prefix}.skipped`, "not-authenticated"]]).forEach(log);
      return;
    }
    const turn = await runPrompt(session, cwd, {
      prompt: pin.prompt,
      answer: PermissionAnswer.REJECT_ONCE,
      sessionMeta: pin.sessionMeta,
      afterNew: pin.afterNew
        ? async (sessionId) => {
          const facts = await pin.afterNew?.(session.connection, sessionId);
          if (facts) formatFacts(facts.map(([key, value]) => /** @type {[string, unknown]} */ ([`${prefix}.${key}`, value]))).forEach(log);
        }
        : undefined,
      promptTimeoutMs: 120_000,
    });
    formatFacts(session.permissionFacts.map(([key, value]) => /** @type {[string, unknown]} */ ([`${prefix}.${key}`, value]))).forEach(log);
    formatFacts(turnFacts(prefix, {
      permissions: session.permissions,
      tools: session.tools,
      stopReason: turn.stopReason ?? turn.error,
      agentMethods: session.agentMethods,
    })).forEach(log);
    formatFacts([[`${prefix}.wroteFile`, existsSync(join(cwd, "deskpet-askmode-write.txt"))]]).forEach(log);
  } catch (error) {
    formatFacts([[`${prefix}.failed`, safeToken(failureKind(error))]]).forEach(log);
  } finally {
    if (connection) await connection.dispose();
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  if (process.argv.includes(Flag.HELP)) {
    process.stdout.write(`Usage: node scripts/probe-agent-cli-askmode.mjs ${Flag.APPROVE}\n`);
    return;
  }
  if (!process.argv.includes(Flag.APPROVE)) {
    process.stderr.write(`${Flag.APPROVE} required (uses account usage).\n`);
    process.exitCode = 2;
    return;
  }
  const log = (line) => process.stdout.write(`${line}\n`);
  const targets = buildTargets(realIo(), agentSpawnSpec).filter((target) => target.id === TargetId.AGENT_ACP && target.available);
  if (targets.length === 0) {
    log("target.agent-acp=false");
    return;
  }
  for (const pin of cases()) await runCase(targets[0], pin, log);
}

const entry = typeof process.argv[1] === "string" ? process.argv[1].replace(/\\/g, "/") : "";
if (entry.endsWith(ENTRY)) await main();
