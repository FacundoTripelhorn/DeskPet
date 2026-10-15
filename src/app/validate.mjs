import { statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

const MAX_PROMPT = 32_000;
const MAX_COORD = 100_000;

export function assertEmpty(payload) {
  if (payload == null) return;
  throw new Error("This action does not accept input.");
}

export function validatePrompt(payload) {
  if (payload == null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Prompt payload must be an object.");
  }
  const keys = Object.keys(payload);
  if (keys.length !== 1 || keys[0] !== "text") {
    throw new Error("Prompt payload only accepts text.");
  }
  if (typeof payload.text !== "string") throw new Error("Prompt text must be a string.");
  if (payload.text.includes("\u0000")) throw new Error("Prompt text is invalid.");
  const text = payload.text.trim();
  if (!text) throw new Error("Prompt text is empty.");
  if (text.length > MAX_PROMPT) throw new Error("Prompt text is too long.");
  return text;
}

export function validateMove(payload) {
  if (payload == null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Pet position must be an object.");
  }
  const keys = Object.keys(payload);
  if (keys.length !== 2 || !keys.includes("x") || !keys.includes("y")) {
    throw new Error("Pet position only accepts x and y.");
  }
  if (!Number.isFinite(payload.x) || !Number.isFinite(payload.y)) {
    throw new Error("Pet position must be finite numbers.");
  }
  if (Math.abs(payload.x) > MAX_COORD || Math.abs(payload.y) > MAX_COORD) {
    throw new Error("Pet position is out of range.");
  }
  return { x: Math.round(payload.x), y: Math.round(payload.y) };
}

export function validateOpen(payload) {
  if (payload == null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Panel payload must be an object.");
  }
  const keys = Object.keys(payload);
  if (keys.length !== 1 || keys[0] !== "open") throw new Error("Panel payload only accepts open.");
  if (typeof payload.open !== "boolean") throw new Error("Panel open must be a boolean.");
  return payload.open;
}

export function validatePreviews(payload) {
  if (payload == null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Preview payload must be an object.");
  }
  const keys = Object.keys(payload);
  if (keys.length !== 1 || keys[0] !== "enabled") throw new Error("Preview payload only accepts enabled.");
  if (typeof payload.enabled !== "boolean") throw new Error("Preview enabled must be a boolean.");
  return payload.enabled;
}

export function validateDirectory(input) {
  if (typeof input !== "string") throw new Error("Project directory must be a string.");
  if (input.length === 0 || input.length > 4096) throw new Error("Project directory is invalid.");
  if (input.includes("\u0000")) throw new Error("Project directory is invalid.");
  if (!isAbsolute(input)) throw new Error("Project directory must be an absolute path.");
  const directory = resolve(input);
  let stat;
  try {
    stat = statSync(directory);
  } catch {
    throw new Error("Project directory does not exist.");
  }
  if (!stat.isDirectory()) throw new Error("Project path is not a directory.");
  return directory;
}
