import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

/** Set by GitHub Actions and most CI systems. */
export const CI_ENV = "CI";

/**
 * Electron's executable, or null when it cannot be loaded. Since Electron 42 the package downloads
 * its binary on first load, so a null here means that download failed or was never possible.
 * @param {(id: string) => unknown} [load]
 * @returns {string | null}
 */
export function electronBinary(load = createRequire(import.meta.url)) {
  try {
    const path = load("electron");
    return typeof path === "string" && existsSync(path) ? path : null;
  } catch {
    // A failed download or a missing package: the caller decides whether that skips or fails.
    return null;
  }
}

/**
 * Electron's executable for a test, or null after skipping it. In CI a skip would hide a failed
 * download, so there a missing binary fails the test instead.
 * @param {{ skip: (reason: string) => void }} t The test context.
 * @param {{ env?: Record<string, string | undefined>, find?: () => string | null }} [options]
 * @returns {string | null}
 */
export function electronForTest(t, { env = process.env, find = electronBinary } = {}) {
  const electron = find();
  if (electron) return electron;
  assert.ok(!env[CI_ENV], "Electron binary missing: CI must run `npx --no install-electron` after `npm ci`.");
  t.skip("Electron binary not installed");
  return null;
}
