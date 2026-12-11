import assert from "node:assert/strict";
import { publicError } from "./ipc.mjs";

/*
 * Shared by the tests where a conversation store's writes fail as a full disk does. No real disk
 * is filled: the store's own `fs` is wrapped, and every other call goes to the real one.
 */

/**
 * @typedef {(file: string, ...rest: unknown[]) => Promise<unknown>} WriteFile
 * @typedef {{ writeFile: WriteFile } & Record<string, unknown>} StoreFs
 * @typedef {{ fs: StoreFs }} StoreWithFs
 * @typedef {typeof HeldOutcome[keyof typeof HeldOutcome]} HeldOutcomeValue
 */

/** How a held write ends: it lands, or it fails as a full disk does. */
export const HeldOutcome = Object.freeze({ OK: "ok", FAIL: "fail" });

/** The fake failure's own text and code: the OS error text a page must never be shown. */
export const DiskFull = Object.freeze({ MESSAGE: "disk full", CODE: "ENOSPC" });

/** What the OS throws on a full disk. */
export function diskFullError() {
  return Object.assign(new Error(DiskFull.MESSAGE), { code: DiskFull.CODE });
}

/**
 * Make every write into the conversations folder fail (disk full) until `restore()`.
 * @param {StoreWithFs} store
 * @param {(file: string) => boolean} [match] which files fail; every one by default
 * @returns {() => void} restore
 */
export function failWrites(store, match = () => true) {
  const real = store.fs;
  store.fs = {
    ...real,
    writeFile: async (file, ...rest) => {
      if (match(String(file))) throw diskFullError();
      return real.writeFile(file, ...rest);
    },
  };
  return () => { store.fs = real; };
}

/**
 * Hold the next write of this conversation's file until `release(outcome)`; `HeldOutcome.FAIL`
 * makes it, and every later write of that file, fail as a full disk does until `heal()`.
 * @param {StoreWithFs} store
 * @param {string} id
 * @returns {{ readonly held: boolean, release: (outcome: HeldOutcomeValue) => void, heal: () => void }}
 */
export function holdWrite(store, id) {
  const real = store.fs;
  let held = false;
  let failing = false;
  /** @type {(outcome: HeldOutcomeValue) => void} */
  let release = () => {};
  /** @type {Promise<HeldOutcomeValue>} */
  const gate = new Promise((resolveGate) => { release = resolveGate; });
  store.fs = {
    ...real,
    writeFile: async (target, ...rest) => {
      if (String(target).includes(id)) {
        if (!held) {
          held = true;
          failing = (await gate) === HeldOutcome.FAIL;
        }
        if (failing) throw diskFullError();
      }
      return real.writeFile(target, ...rest);
    },
  };
  return {
    get held() { return held; },
    release,
    heal: () => { failing = false; store.fs = real; },
  };
}

/**
 * A validator for `assert.rejects`: what the page is shown for the error (`publicError`, as the
 * IPC layer sends it) is exactly `expected`, and holds neither the fake disk error's text nor its
 * code.
 * @param {string} expected
 * @returns {(error: unknown) => true}
 */
export function shownOnlyAs(expected) {
  return (error) => {
    const shown = publicError(error);
    assert.equal(shown.includes(DiskFull.MESSAGE), false, "the OS error text never reaches the page");
    assert.equal(shown.includes(DiskFull.CODE), false, "nor the OS error code");
    assert.equal(shown, expected);
    return true;
  };
}
