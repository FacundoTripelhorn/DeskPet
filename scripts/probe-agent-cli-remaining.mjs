#!/usr/bin/env node
/**
 * Remaining spike checks: legacy session/new diagnosis, cross-CLI session/load, extension-style
 * prompts, advertised feature RPCs, and two concurrent no-tool prompts. Plan usage only
 * (`cached_token`); requires --i-approve-usage.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Method } from "../src/providers/cursor/adapter-protocol.mjs";
import { agentSpawnSpec } from "../src/providers/cursor/launch.mjs";
import { realIo } from "./probe-agent-cli.mjs";
import { formatFacts, objectKeys, safeToken } from "./probe-agent-cli-facts.mjs";
import { failureKind } from "./probe-agent-cli-handshake.mjs";
import { LivePrompt } from "./probe-agent-cli-live.mjs";
import { PermissionAnswer, turnFacts } from "./probe-agent-cli-live-facts.mjs";
import { loginSession, openSession, runPrompt } from "./probe-agent-cli-session.mjs";
import { TargetId, buildTargets } from "./probe-agent-cli-targets.mjs";
import { categorizeProbeError, numericRpcCode } from "./probe-session-list-sanitize.mjs";

const Flag = Object.freeze({ APPROVE: "--i-approve-usage", HELP: "--help" });
const ENTRY = "/probe-agent-cli-remaining.mjs";
/** Trust the temp workspace only — never `--force` / `--yolo` (those auto-approve tools). */
const TRUST = Object.freeze(["--trust"]);
const PIN = Object.freeze(["--permission-mode", "default", ...TRUST]);
const LEGACY_ARGS = Object.freeze([...TRUST]);
const STOP = Object.freeze({ graceMs: 2_000, killMs: 2_000, forceMs: 2_000 });
const META_OFF = Object.freeze({ yoloMode: false, autoMode: false });
const PROMPT_ASK = "Ask me exactly one multiple-choice question about whether to continue, then wait. Do not use other tools.";
const PROMPT_PLAN = "Enter plan mode and propose a one-step plan to add a README line, then wait for approval. Do not edit files yet.";

/** @typedef {import("./probe-agent-cli-targets.mjs").Target} Target */
/** @typedef {(line: string) => void} Log */

/** @param {string} label */
async function tempCwd(label) {
  const dir = await mkdtemp(join(tmpdir(), `deskpet-remain-${label}-`));
  await writeFile(join(dir, "README.txt"), "DeskPet remaining probe. Safe to delete.\n", "utf8");
  return dir;
}

/** @param {Log} log @param {Array<[string, unknown]>} facts */
const emit = (log, facts) => formatFacts(facts).forEach(log);

/** @param {Target} target @param {string} cwd @param {string[]} [extraArgs] */
async function withSession(target, cwd, extraArgs = []) {
  const session = await openSession(target, cwd, { extraArgs, stopTimings: STOP, promptTimeoutMs: 120_000 });
  return { session, login: await loginSession(session) };
}

/** @param {Target} target */
function argsFor(target) {
  return target.id === TargetId.DESKPET ? [...LEGACY_ARGS] : [...PIN];
}

/** @param {Target} target @param {Log} log */
async function diagnoseSessionNew(target, log) {
  const prefix = `${target.id}.sessionNew`;
  const cwd = await tempCwd("new");
  /** @type {{ session: Awaited<ReturnType<typeof withSession>>["session"] } | null} */
  let opened = null;
  try {
    opened = await withSession(target, cwd, argsFor(target));
    emit(log, [[`${prefix}.authenticated`, opened.login.authenticated]]);
    if (!opened.login.authenticated) return;
    try {
      const created = /** @type {any} */ (await opened.session.connection.request(Method.SESSION_NEW, { cwd, mcpServers: [] }, 60_000));
      emit(log, [[`${prefix}.ok`, typeof created?.sessionId === "string"]]);
    } catch (error) {
      const { kind, code } = categorizeProbeError(error);
      const trust = /workspace trust|not trusted|--trust/i.test(String(error?.message ?? ""));
      emit(log, [
        [`${prefix}.ok`, false], [`${prefix}.errorKind`, kind],
        [`${prefix}.errorCode`, code ?? numericRpcCode(error)], [`${prefix}.workspaceTrust`, trust],
      ]);
    }
  } catch (error) {
    emit(log, [[`${prefix}.failed`, failureKind(error)]]);
  } finally {
    if (opened) await opened.session.connection.dispose().catch(() => {});
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}

/** @param {string} prefix @param {import("../src/providers/cursor/connection.mjs").AcpConnection} connection @param {string} sessionId @param {Log} log */
async function featureRpcs(prefix, connection, sessionId, log) {
  /** @type {Array<[string, () => unknown]>} */
  const calls = [
    ["_x.ai/billing", () => ({})],
    ["_x.ai/task/list", () => ({})],
    ["_x.ai/interject", () => ({ sessionId, text: "ping" })],
    ["session/set_mode", () => ({ sessionId, modeId: "plan" })],
    ["session/resume", () => ({ sessionId })],
    ["session/close", () => ({ sessionId })],
  ];
  /** @type {Array<[string, unknown]>} */
  const facts = [];
  for (const [method, params] of calls) {
    try {
      await connection.request(method, params(), 20_000);
      facts.push([`${prefix}.rpc.${method}`, "ok"]);
    } catch (error) {
      facts.push([`${prefix}.rpc.${method}`, safeToken(categorizeProbeError(error).kind)]);
    }
  }
  emit(log, facts);
}

/** One prompt scenario on a fresh connection. @param {{ target: Target, label: string, prompt: string, log: Log }} input */
async function onePrompt({ target, label, prompt, log }) {
  const cwd = await tempCwd(label);
  const { session, login } = await withSession(target, cwd, [...PIN]);
  try {
    if (!login.authenticated) {
      emit(log, [[`grok.${label}.skipped`, "not-authenticated"]]);
      return;
    }
    const turn = await runPrompt(session, cwd, {
      prompt, answer: PermissionAnswer.REJECT_ONCE, sessionMeta: META_OFF, promptTimeoutMs: 90_000,
    });
    emit(log, turnFacts(`grok.${label}`, {
      permissions: session.permissions,
      tools: session.tools,
      stopReason: turn.stopReason ?? turn.error,
      agentMethods: session.agentMethods,
    }));
  } finally {
    await session.connection.dispose();
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}

/** @param {Target} grok @param {Log} log */
async function runGrokSuite(grok, log) {
  const cwd = await tempCwd("feat");
  const { session, login } = await withSession(grok, cwd, [...PIN]);
  try {
    emit(log, [
      ["grok.authenticated", login.authenticated],
      ["grok.meta.keys", objectKeys(session.result?._meta)],
      ["grok.agentCapabilities._meta", objectKeys(session.result?.agentCapabilities?._meta)],
      ["grok.sessionCapabilities", objectKeys(session.result?.agentCapabilities?.sessionCapabilities)],
    ]);
    if (!login.authenticated) return;
    const created = /** @type {any} */ (await session.connection.request(
      Method.SESSION_NEW, { cwd, mcpServers: [], _meta: META_OFF }, 60_000,
    ));
    const sessionId = created?.sessionId;
    emit(log, [["grok.sessionNew", typeof sessionId === "string"]]);
    if (typeof sessionId === "string") await featureRpcs("grok", session.connection, sessionId, log);
  } finally {
    await session.connection.dispose();
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
  for (const [label, prompt] of [["ask", PROMPT_ASK], ["planPrompt", PROMPT_PLAN], ["harmless", LivePrompt.HARMLESS]]) {
    await onePrompt({ target: grok, label, prompt, log });
  }
}

/** @param {{ source: Target, dest: Target, log: Log, label: string }} input */
async function crossLoad({ source, dest, log, label }) {
  const cwd = await tempCwd(label);
  let sessionId = null;
  try {
    const { session, login } = await withSession(source, cwd, argsFor(source));
    try {
      emit(log, [[`cross.${label}.sourceAuth`, login.authenticated]]);
      if (!login.authenticated) return;
      const turn = await runPrompt(session, cwd, {
        prompt: LivePrompt.HARMLESS,
        answer: PermissionAnswer.CANCELLED,
        sessionMeta: source.id === TargetId.DESKPET ? undefined : META_OFF,
        promptTimeoutMs: 90_000,
      });
      sessionId = turn.sessionId;
      emit(log, [[`cross.${label}.sourceSession`, sessionId != null], [`cross.${label}.sourceStop`, turn.stopReason ?? turn.error]]);
    } finally {
      await session.connection.dispose();
    }
    if (!sessionId) {
      emit(log, [[`cross.${label}.load`, "skipped-no-source-session"]]);
      return;
    }
    const loaded = await withSession(dest, cwd, argsFor(dest));
    try {
      emit(log, [[`cross.${label}.destAuth`, loaded.login.authenticated]]);
      if (!loaded.login.authenticated) return;
      try {
        await loaded.session.connection.request(Method.SESSION_LOAD, { sessionId, cwd, mcpServers: [] }, 60_000);
        emit(log, [[`cross.${label}.load`, "ok"]]);
      } catch (error) {
        const { kind, code } = categorizeProbeError(error);
        emit(log, [[`cross.${label}.load`, kind], [`cross.${label}.loadCode`, code]]);
      }
    } finally {
      await loaded.session.connection.dispose();
    }
  } catch (error) {
    const trust = /workspace trust|not trusted|--trust/i.test(String(error?.message ?? ""));
    emit(log, [[`cross.${label}.failed`, failureKind(error)], [`cross.${label}.workspaceTrust`, trust]]);
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}

/** @param {Target} grok @param {Log} log */
async function concurrent(grok, log) {
  const cwdA = await tempCwd("a");
  const cwdB = await tempCwd("b");
  const a = await withSession(grok, cwdA, [...PIN]);
  const b = await withSession(grok, cwdB, [...PIN]);
  try {
    if (!a.login.authenticated || !b.login.authenticated) {
      emit(log, [["concurrent.skipped", "not-authenticated"]]);
      return;
    }
    const started = Date.now();
    const [turnA, turnB] = await Promise.all([
      runPrompt(a.session, cwdA, { prompt: LivePrompt.HARMLESS, promptTimeoutMs: 120_000, sessionMeta: META_OFF }),
      runPrompt(b.session, cwdB, { prompt: LivePrompt.HARMLESS, promptTimeoutMs: 120_000, sessionMeta: META_OFF }),
    ]);
    const ok = (turn) => turn.stopReason === "end_turn" || turn.stopReason === "cancelled";
    emit(log, [
      ["concurrent.overlapMs", Date.now() - started],
      ["concurrent.a", turnA.stopReason ?? turnA.error],
      ["concurrent.b", turnB.stopReason ?? turnB.error],
      ["concurrent.bothOk", ok(turnA) && ok(turnB)],
    ]);
  } finally {
    await Promise.all([a.session.connection.dispose(), b.session.connection.dispose()]);
    await Promise.all([rm(cwdA, { recursive: true, force: true }), rm(cwdB, { recursive: true, force: true })]).catch(() => {});
  }
}

async function main() {
  if (process.argv.includes(Flag.HELP)) {
    process.stdout.write(`Usage: node scripts/probe-agent-cli-remaining.mjs ${Flag.APPROVE}\n`);
    return;
  }
  if (!process.argv.includes(Flag.APPROVE)) {
    process.stderr.write(`${Flag.APPROVE} required (uses plan usage).\n`);
    process.exitCode = 2;
    return;
  }
  const log = (/** @type {string} */ line) => process.stdout.write(`${line}\n`);
  const byId = Object.fromEntries(buildTargets(realIo(), agentSpawnSpec).map((target) => [target.id, target]));
  const legacy = byId[TargetId.DESKPET];
  const grok = byId[TargetId.AGENT_ACP];
  emit(log, [["target.deskpet-launcher", Boolean(legacy?.available)], ["target.agent-acp", Boolean(grok?.available)]]);
  if (legacy?.available) await diagnoseSessionNew(legacy, log);
  if (grok?.available) await diagnoseSessionNew(grok, log);
  if (!grok?.available) return;
  await runGrokSuite(grok, log);
  if (legacy?.available) await crossLoad({ source: legacy, dest: grok, log, label: "legacy-to-grok" });
  await crossLoad({ source: grok, dest: grok, log, label: "grok-to-grok" });
  await concurrent(grok, log);
}

const entry = typeof process.argv[1] === "string" ? process.argv[1].replace(/\\/g, "/") : "";
if (entry.endsWith(ENTRY)) await main();
