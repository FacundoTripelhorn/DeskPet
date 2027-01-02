/**
 * Cursor's status in the controller: whether the CLI is there, the login state with its ordering
 * rule, "Check again", and DeskPet's own failure log. Only fixed DeskPet text is shown or logged:
 * never Cursor's or the OS's message, which can name a user's folders.
 */
import { AuthReason, mapAuth, notSignedIn } from "./auth-status.mjs";
import { SHUTTING_DOWN } from "./controller-messages.mjs";
import { asFields } from "./conversation-record.mjs";
import { DIAGNOSTIC } from "./conversation-runtime.mjs";

export const CLI_AVAILABLE = "Cursor CLI is available.";
export const CLI_NOT_ON_PATH = "Cursor CLI (agent) was not found on PATH.";
export const CLI_INCOMPLETE = "Cursor CLI was found, but its install looks incomplete.";
const VERSION_NOTE = /windows-wrapper-resolution:([0-9][^\s]*)/;
const NOT_ON_PATH = /not found on PATH/i;
const REFUSED_INSTALL = /Refusing to install software/i;
const ERROR_CODE = /^E[A-Z0-9_]{1,30}$/;
/** What each failure log line names. */
export const Operation = Object.freeze({
  CLI_LAUNCH: "CLI launch",
  STATUS_CHECK: "status check",
  CONNECTION: "connection",
  SESSION_START: "session start",
  END_SESSION: "end session",
});
const FailureKind = Object.freeze({ RPC: "Cursor returned an error", TRANSPORT: "connection failed", OTHER: "failed" });

/**
 * @typedef {import("./controller.mjs").DeskPetController} Controller
 * @typedef {import("./auth-status.mjs").AuthStatus} AuthStatus
 * @typedef {{ available: boolean, detail: string }} CliState
 */

/**
 * Whether the Cursor CLI can be launched, in DeskPet's own words.
 * @param {Controller} controller
 * @returns {CliState}
 */
export function readCli(controller) {
  try {
    const launch = asFields(controller.resolveLaunch());
    const note = typeof launch?.note === "string" ? launch.note : "";
    const version = VERSION_NOTE.exec(note);
    return { available: true, detail: version ? `Cursor CLI is available (${version[1]}).` : CLI_AVAILABLE };
  } catch (error) {
    const message = String(asFields(error)?.message ?? "");
    // The launcher's own messages name install folders, which can include a user name.
    if (NOT_ON_PATH.test(message)) return { available: false, detail: CLI_NOT_ON_PATH };
    if (REFUSED_INSTALL.test(message)) return { available: false, detail: CLI_INCOMPLETE };
    noteFailure(controller, Operation.CLI_LAUNCH, error);
    return { available: false, detail: DIAGNOSTIC.cliLaunch };
  }
}

/**
 * Apply a login result if its handshake started after the last one applied, so a slow probe
 * cannot overwrite what a newer handshake reported.
 * @param {Controller} controller
 * @param {number} seq
 * @param {AuthStatus} auth
 */
export function applyAuth(controller, seq, auth) {
  if (seq <= controller.authApplied) return false;
  controller.authApplied = seq;
  controller.auth = auth;
  return true;
}

/** One check can finish while a more recent one is still in flight. */
/** @type {WeakMap<Controller, number>} */
const checking = new WeakMap();

/** @param {Controller} controller */
export function checkingCursor(controller) {
  return checking.has(controller);
}

/**
 * "Check again". With a live session, its cached login is reported; while a session is being
 * set up or restored, that setup reads login itself. Otherwise a transient probe owned by the
 * manager runs `initialize` + `authenticate` and is disposed: it is never reused by the next
 * conversation (`docs/design.md`, "Sessions").
 * @param {Controller} controller
 */
export async function refreshStatus(controller) {
  if (controller.closed) throw new Error(SHUTTING_DOWN);
  controller.cli = readCli(controller);
  if (!controller.cli.available) {
    controller.setAuthNow(controller.cliMissingAuth());
    controller.runtime.noteStatusError(controller.cli.detail);
  } else {
    const seq = ++controller.authSeq;
    checking.set(controller, seq);
    try {
      controller.publish();
      await checkLogin(controller, seq);
    } finally {
      if (checking.get(controller) === seq) checking.delete(controller);
    }
  }
  controller.publish();
  return controller.snapshot();
}

/**
 * @param {Controller} controller
 * @param {number} seq the handshake's place in line
 */
async function checkLogin(controller, seq) {
  const manager = controller.manager;
  try {
    let next = null;
    // A first message or a restore is already connecting; it reads login itself.
    if (!controller.sessionInit && !controller.resumeInit && !manager.setupInProgress()) {
      const live = manager.liveAuth();
      next = mapAuth(live ?? await manager.checkStatus(controller.contextDirectory()));
    }
    if (controller.closed) throw new Error(SHUTTING_DOWN);
    if (next && applyAuth(controller, seq, next)) {
      // A check that still finds no login must keep saying so.
      if (next.authenticated) controller.runtime.clearStatusError();
      else controller.runtime.noteStatusError(next.reason ?? DIAGNOSTIC.notLoggedIn);
    }
  } catch (error) {
    if (controller.closed) throw new Error(SHUTTING_DOWN);
    // Cursor could not be reached, which says nothing about whether you are signed in.
    const failed = notSignedIn(AuthReason.CONNECTION_FAILED, DIAGNOSTIC.cliCheck);
    noteFailure(controller, Operation.STATUS_CHECK, error);
    if (applyAuth(controller, seq, failed)) controller.runtime.noteStatusError(DIAGNOSTIC.cliCheck);
  }
}

/**
 * Log that an operation failed, without its message: only whether Cursor answered with an error
 * or the connection failed, and a system code such as ENOENT when there is one.
 * @param {Controller} controller
 * @param {string} operation
 * @param {unknown} error
 */
export function noteFailure(controller, operation, error) {
  const fields = asFields(error);
  const kind = fields?.rpcError === true ? FailureKind.RPC
    : fields?.transportError === true ? FailureKind.TRANSPORT
      : FailureKind.OTHER;
  const code = typeof fields?.code === "string" && ERROR_CODE.test(fields.code) ? ` (${fields.code})` : "";
  try {
    controller.log(`Cursor ${operation}: ${kind}${code}.`);
  } catch {
    // Logging must never change what happens next, and a broken log has nowhere to report to.
  }
}

/**
 * Cursor could not be reached or did not finish its handshake. Like a failed status check, this
 * is a status problem: "Check again" can clear it, and it says nothing about whether you are
 * signed in.
 * @param {Controller} controller
 * @param {unknown} error
 */
export function connectionFailure(controller, error) {
  noteFailure(controller, Operation.CONNECTION, error);
  // An observation made now: it is newer than any result so far.
  applyAuth(controller, ++controller.authSeq, notSignedIn(AuthReason.CONNECTION_FAILED, DIAGNOSTIC.unreachable));
  return Object.assign(new Error(DIAGNOSTIC.unreachable), { statusError: true });
}
