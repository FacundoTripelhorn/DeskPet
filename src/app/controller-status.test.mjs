import assert from "node:assert/strict";
import test from "node:test";
import { AuthReason, mapAuth, notSignedIn } from "./auth-status.mjs";
import { CONTEXT_LOCKED, assertContextChangeAllowed, contextDirectory } from "./controller-context.mjs";
import { CLI_AVAILABLE, CLI_NOT_ON_PATH, checkingCursor, refreshStatus, applyAuth, connectionFailure, noteFailure, readCli } from "./controller-status.mjs";
import { DIAGNOSTIC } from "./conversation-runtime.mjs";

const PRIVATE_PATH = "C:\\Users\\someone\\AppData\\agent.cmd";

/** @param {Record<string, unknown>} fields */
function stubController(fields = {}) {
  const lines = /** @type {string[]} */ ([]);
  const controller = /** @type {import("./controller.mjs").DeskPetController} */ (/** @type {unknown} */ ({
    authSeq: 0,
    authApplied: 0,
    auth: null,
    log: (/** @type {string} */ line) => { lines.push(line); },
    resolveLaunch: () => ({ note: "" }),
    ...fields,
  }));
  return { controller, lines };
}

test("the CLI's state is told in DeskPet's own words, never the launcher's", () => {
  assert.deepEqual(readCli(stubController().controller), { available: true, detail: CLI_AVAILABLE });
  const missing = stubController({ resolveLaunch: () => { throw new Error(`agent not found on PATH (${PRIVATE_PATH})`); } });
  assert.deepEqual(readCli(missing.controller), { available: false, detail: CLI_NOT_ON_PATH });
  const broken = stubController({ resolveLaunch: () => { throw Object.assign(new Error(PRIVATE_PATH), { code: "EACCES" }); } });
  assert.deepEqual(readCli(broken.controller), { available: false, detail: DIAGNOSTIC.cliLaunch });
  assert.deepEqual(broken.lines, ["Cursor CLI launch: failed (EACCES)."]);
});

test("an older handshake's login result never replaces a newer one", () => {
  const { controller } = stubController();
  const signedIn = mapAuth({ authenticated: true });
  assert.equal(applyAuth(controller, 2, signedIn), true);
  assert.equal(applyAuth(controller, 1, notSignedIn(AuthReason.CLI_MISSING, CLI_NOT_ON_PATH)), false);
  assert.equal(controller.auth, signedIn);
});

test("a connection failure is a status problem that logs no message text", () => {
  const { controller, lines } = stubController();
  const failure = connectionFailure(controller, Object.assign(new Error(PRIVATE_PATH), { transportError: true, code: "not-a-code" }));
  assert.equal(failure.message, DIAGNOSTIC.unreachable);
  assert.equal(/** @type {{ statusError?: boolean }} */ (failure).statusError, true);
  assert.equal(controller.auth?.reasonCode, AuthReason.CONNECTION_FAILED);
  assert.deepEqual(lines, ["Cursor connection: connection failed."]);
  noteFailure(stubController({ log: () => { throw new Error("log closed"); } }).controller, "test", null);
});

test("a started conversation keeps its context, and General chat is the default folder", () => {
  const { controller } = stubController({ conversationStarted: () => true, projectDirectory: null, generalChatDirectory: () => process.cwd() });
  assert.throws(() => assertContextChangeAllowed(controller), (error) => error.message === CONTEXT_LOCKED);
  assert.equal(contextDirectory(controller), process.cwd());
});

test("the checking cue lasts only for the active status check", async () => {
  const events = [];
  const { controller } = stubController({
    manager: { setupInProgress: () => false, liveAuth: () => ({ authenticated: true }) },
    runtime: { clearStatusError() {} },
    publish() { events.push(checkingCursor(controller)); },
    snapshot() { return { checkingCursor: checkingCursor(controller) }; },
  });
  assert.equal(checkingCursor(controller), false);
  const check = refreshStatus(controller);
  assert.equal(checkingCursor(controller), true);
  assert.equal((await check).checkingCursor, false);
  assert.deepEqual(events, [true, false]);
});
