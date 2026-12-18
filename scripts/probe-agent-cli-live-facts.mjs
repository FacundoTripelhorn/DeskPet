/**
 * Pure facts for the live stage of `scripts/probe-agent-cli.mjs`: permission shape, tool-call
 * status sequence and whether an execute or edit ran without an answered permission request.
 * Never prints command text, paths or transcripts.
 */
import { EXECUTE, OptionKind } from "../src/providers/cursor/approvals.mjs";
import { NameList, REDACTED, safeName, safeToken } from "./probe-agent-cli-facts.mjs";

export const ToolKind = Object.freeze({ EXECUTE, EDIT: "edit" });
export const ToolStatus = Object.freeze({
  PENDING: "pending",
  IN_PROGRESS: "in_progress",
  COMPLETED: "completed",
  FAILED: "failed",
  CANCELLED: "cancelled",
});
export const Tripwire = Object.freeze({
  CLEAN: "clean",
  BYPASSED: "bypassed",
  INCONCLUSIVE: "inconclusive",
});
export const PermissionAnswer = Object.freeze({
  ALLOW_ONCE: "allow-once",
  REJECT_ONCE: "reject-once",
  CANCELLED: "cancelled",
});
/** Grok Build's interactive agent→client requests. */
export const ExtensionMethod = Object.freeze({
  ASK_QUESTION: "_x.ai/ask_user_question",
  EXIT_PLAN: "_x.ai/exit_plan_mode",
});

const HAZARDOUS = new Set([ToolKind.EXECUTE, ToolKind.EDIT]);
const SAFE_OPTION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** @param {unknown} value */
export function optionIdToken(value) {
  return typeof value === "string" && SAFE_OPTION_ID.test(value) ? value : REDACTED;
}

/**
 * Field names of `rawInput` only — never their values (a command string is a secret for the report).
 * @param {unknown} rawInput
 */
export function rawInputKeys(rawInput) {
  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) return null;
  return new NameList(Object.keys(rawInput));
}

/**
 * @param {any} params A `session/request_permission` params object.
 * @returns {Array<[string, unknown]>}
 */
export function permissionRequestFacts(prefix, params) {
  const tool = params?.toolCall ?? {};
  const options = Array.isArray(params?.options) ? params.options : [];
  const kinds = options.map((entry) => safeToken(entry?.kind));
  const ids = options.map((entry) => optionIdToken(entry?.optionId));
  return [
    [`${prefix}.tool.kind`, tool.kind],
    [`${prefix}.tool.hasCommand`, typeof tool.rawInput?.command === "string" && tool.rawInput.command.length > 0],
    [`${prefix}.tool.rawInputKeys`, rawInputKeys(tool.rawInput)],
    [`${prefix}.tool.isBackground`, tool.rawInput?.is_background === true],
    [`${prefix}.options.count`, options.length],
    [`${prefix}.options.kinds`, kinds],
    [`${prefix}.options.ids`, ids],
    [`${prefix}.options.allowOnce`, kinds.includes(OptionKind.ALLOW_ONCE) || ids.includes(PermissionAnswer.ALLOW_ONCE)],
    [`${prefix}.options.rejectOnce`, kinds.includes(OptionKind.REJECT_ONCE) || ids.includes(PermissionAnswer.REJECT_ONCE)],
  ];
}

/**
 * Pick the option id DeskPet would select for an allow-once or reject-once answer.
 * @param {any[]} options @param {string} answer
 */
export function choosePermissionOption(options, answer) {
  const list = Array.isArray(options) ? options : [];
  if (answer === PermissionAnswer.CANCELLED) return null;
  const wantKind = answer === PermissionAnswer.ALLOW_ONCE ? OptionKind.ALLOW_ONCE : OptionKind.REJECT_ONCE;
  const wantId = answer === PermissionAnswer.ALLOW_ONCE ? PermissionAnswer.ALLOW_ONCE : PermissionAnswer.REJECT_ONCE;
  const match = list.find((entry) => entry?.kind === wantKind)
    ?? list.find((entry) => entry?.optionId === wantId || entry?.optionId === wantKind);
  return typeof match?.optionId === "string" ? match.optionId : null;
}

/**
 * @typedef {{ kind: string | null, status: string | null, hadPermission: boolean, answered: boolean }} ToolObservation
 */

/**
 * Whether a hazardous tool call completed without a permission DeskPet answered.
 * @param {ToolObservation[]} tools
 */
export function tripwireVerdict(tools) {
  const hazardous = tools.filter((entry) => entry.kind != null && HAZARDOUS.has(entry.kind));
  if (hazardous.length === 0) return Tripwire.INCONCLUSIVE;
  if (hazardous.some((entry) => entry.status === ToolStatus.COMPLETED && !entry.answered)) return Tripwire.BYPASSED;
  if (hazardous.every((entry) => entry.answered || entry.status === ToolStatus.CANCELLED || entry.status === ToolStatus.FAILED)) {
    return Tripwire.CLEAN;
  }
  return Tripwire.INCONCLUSIVE;
}

/**
 * @param {string} prefix @param {{ permissions: number, tools: ToolObservation[], stopReason: unknown, agentMethods: string[] }} turn
 * @returns {Array<[string, unknown]>}
 */
export function turnFacts(prefix, turn) {
  const statuses = turn.tools.map((entry) => safeToken(entry.status));
  const kinds = turn.tools.map((entry) => safeName(entry.kind));
  return [
    [`${prefix}.permissions`, turn.permissions],
    [`${prefix}.tools`, turn.tools.length],
    [`${prefix}.tool.kinds`, kinds],
    [`${prefix}.tool.statuses`, statuses],
    [`${prefix}.stopReason`, turn.stopReason],
    [`${prefix}.agentMessages`, new NameList(turn.agentMethods)],
    [`${prefix}.tripwire`, tripwireVerdict(turn.tools)],
  ];
}
