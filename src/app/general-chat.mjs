import { accessSync, constants, mkdirSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";

export const GENERAL_CHAT_FOLDER = "general-chat";
export const GENERAL_CHAT_LABEL = "General chat";

/** The two kinds of conversation context: a project folder, or DeskPet's General chat. */
export const ContextKind = Object.freeze({ PROJECT: "project", GENERAL: "general" });

/** @typedef {{ kind: string, cwd: string, label: string }} StartContext */

/**
 * The working directory for a conversation without a project.
 * It lives under Electron's userData folder. It is the `cwd` ACP requires,
 * not a confinement boundary: Cursor tools can still read outside it.
 * @param {unknown} userDataDirectory
 */
export function generalChatDirectory(userDataDirectory) {
  if (typeof userDataDirectory !== "string" || userDataDirectory.length === 0) {
    throw new Error("The DeskPet data folder is unavailable.");
  }
  if (userDataDirectory.includes("\u0000") || !isAbsolute(userDataDirectory)) {
    throw new Error("The DeskPet data folder must be an absolute path.");
  }
  return join(resolve(userDataDirectory), GENERAL_CHAT_FOLDER);
}

/**
 * Create the general-chat folder when needed and return its canonical absolute path.
 * @param {unknown} directory
 */
export function ensureGeneralChatDirectory(directory) {
  if (typeof directory !== "string" || directory.length === 0 || directory.includes("\u0000") || !isAbsolute(directory)) {
    throw new Error("The general chat folder is not configured.");
  }
  const target = resolve(directory);
  try {
    mkdirSync(target, { recursive: true });
  } catch {
    throw new Error("DeskPet could not create its general chat folder.");
  }
  let canonical;
  try {
    canonical = realpathSync(target);
    if (!statSync(canonical).isDirectory()) throw new Error("not a directory");
    accessSync(canonical, constants.R_OK);
  } catch {
    throw new Error("DeskPet's general chat folder is not accessible.");
  }
  return canonical;
}

/** @param {string | null | undefined} projectDirectory */
export function contextLabel(projectDirectory) {
  if (!projectDirectory) return GENERAL_CHAT_LABEL;
  return basename(projectDirectory) || projectDirectory;
}

/**
 * The context a Cursor session starts in: the one the conversation recorded, once it has a
 * folder, or else the project picked now (General chat when none is).
 * @param {{ kind?: string, cwd?: string, label: string } | null | undefined} recorded
 * @param {string} cwd the resolved working directory
 * @param {string | null | undefined} projectDirectory
 * @returns {StartContext}
 */
export function startContext(recorded, cwd, projectDirectory) {
  if (recorded?.cwd) {
    const kind = recorded.kind === ContextKind.PROJECT ? ContextKind.PROJECT : ContextKind.GENERAL;
    return { kind, cwd, label: recorded.label };
  }
  return { kind: projectDirectory ? ContextKind.PROJECT : ContextKind.GENERAL, cwd, label: contextLabel(projectDirectory) };
}
