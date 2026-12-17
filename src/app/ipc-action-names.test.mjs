import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readRouteTable, withIpcLiterals } from "../../tests/support/ipc-routes.mjs";
import { IpcAction, knownIpcActions } from "./ipc.mjs";

/**
 * @param {string} source
 * @returns {string} the code without its comments, so prose can neither satisfy nor trip a check
 */
const code = (source) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const main = code(readFileSync(new URL("../main/index.ts", import.meta.url), "utf8"));
const ipc = code(readFileSync(new URL("./ipc.mjs", import.meta.url), "utf8"));

/**
 * Test data: each production channel and the action main dispatches for it (`null` when main
 * handles it itself). Naming the actions must not change one of these.
 * @type {Readonly<Record<string, string | null>>}
 */
const ROUTE_ACTIONS = Object.freeze({
  "deskpet:get-snapshot": "get-snapshot",
  "deskpet:refresh-status": "refresh-status",
  "deskpet:pick-directory": "pick-directory",
  "deskpet:use-general-chat": "use-general-chat",
  "deskpet:switch-project-context": "switch-project-context",
  "deskpet:switch-general-context": "switch-general-context",
  "deskpet:new-conversation": "new-conversation",
  "deskpet:list-conversations": "list-conversations",
  "deskpet:select-conversation": "select-conversation",
  "deskpet:continue-conversation": "continue-conversation",
  "deskpet:rename-conversation": "rename-conversation",
  "deskpet:delete-conversation": "delete-conversation",
  "deskpet:send-prompt": "send-prompt",
  "deskpet:cancel": "cancel",
  "deskpet:remove-queued": "remove-queued",
  "deskpet:dismiss-failed-start": "dismiss-failed-start",
  "deskpet:end-session": "end-session",
  "deskpet:close-panel": "set-panel-open",
  "deskpet:set-panel-docked": null,
  "deskpet:update-settings": "update-settings",
  "deskpet:change-shortcut": "change-shortcut",
  "deskpet:set-shortcut-recording": "set-shortcut-recording",
  "deskpet:mark-seen": "mark-seen",
  "deskpet:answer-permission": "answer-permission",
  "deskpet:mark-read": "mark-conversation-read",
  "deskpet:mark-all-read": "mark-all-read",
  "deskpet:dismiss-first-run-help": "dismiss-first-run-help",
  "deskpet:open-install-guide": "open-install-guide",
  "deskpet:open-panel": "set-panel-open",
  "deskpet:pet-close-panel": "set-panel-open",
  "deskpet:set-quick-bubble": "set-quick-bubble",
  "deskpet:quick-send": "quick-send-prompt",
  "deskpet:quick-cancel": "quick-cancel",
  "deskpet:quick-mark-seen": "quick-mark-seen",
  "deskpet:open-unread": "open-unread",
  "deskpet:review-request": "review-request",
  "deskpet:open-problem": "open-problem",
  "deskpet:move-pet": "move-pet",
  "deskpet:quit": null,
  "deskpet:set-passthrough": null,
  "deskpet:panel-draft": null,
  "deskpet:approval-presented": "approval-presented",
});

/** Test data: the actions only `dispatchIpc`'s own callers name, never a channel of main's. */
const UNROUTED_ACTIONS = ["quit"];

/**
 * Each route and one-way handler of main, with the actions its code dispatches.
 * @param {string} source main's code with the shared names resolved
 * @returns {Map<string, string[]>} each channel → the actions it passes to `dispatchIpc`
 */
function dispatchedByChannel(source) {
  const starts = [...source.matchAll(/(?:channel: |ipcMain\.on\()"(deskpet:[a-z-]+)"/g)];
  /** @type {Map<string, string[]>} */
  const found = new Map();
  starts.forEach((match, index) => {
    const end = starts[index + 1]?.index ?? source.indexOf("for (const route of routes)");
    const block = source.slice(match.index, end);
    found.set(match[1], [...block.matchAll(/dispatchIpc\(controller, "([a-z-]+)"/g)].map((action) => action[1]));
  });
  return found;
}

test("the action names are frozen, each defined once under its own name", () => {
  assert.ok(Object.isFrozen(IpcAction));
  const names = Object.values(IpcAction);
  assert.equal(new Set(names).size, names.length);
  for (const [key, action] of Object.entries(IpcAction)) {
    assert.match(action, /^[a-z]+(-[a-z]+)*$/);
    assert.equal(key, action.toUpperCase().replaceAll("-", "_"), action);
  }
});

test("dispatchIpc accepts exactly the named actions, the ones the production app has always used", () => {
  assert.deepEqual(knownIpcActions(), Object.values(IpcAction));
  const routed = Object.values(ROUTE_ACTIONS).filter((action) => action !== null);
  assert.deepEqual([...new Set([...routed, ...UNROUTED_ACTIONS])].sort(), Object.values(IpcAction).toSorted());
});

test("main and the dispatcher name every action through IpcAction, never as a literal", () => {
  const actions = Object.values(IpcAction).map((action) => action.replace(/-/g, "\\-")).join("|");
  const literal = new RegExp(`["'\`](${actions})["'\`]`);
  assert.doesNotMatch(main.slice(main.indexOf("function installPassthrough"), main.indexOf("for (const route of routes)")), literal);
  assert.doesNotMatch(main, /dispatchIpc\(controller, ["'`]/);
  assert.equal([...main.matchAll(/dispatchIpc\(controller, IpcAction\.\w+/g)].length, [...main.matchAll(/dispatchIpc\(/g)].length);
  const dispatcher = ipc.slice(ipc.indexOf("async function routeIpc"));
  assert.doesNotMatch(dispatcher, literal);
  assert.equal([...dispatcher.matchAll(/case IpcAction\.\w+:/g)].length, Object.keys(IpcAction).length, "one case per action");
  assert.doesNotMatch(dispatcher, /case ["'`]/);
});

test("each channel still dispatches the same action, and every route was read", () => {
  const resolved = withIpcLiterals(main);
  const dispatched = dispatchedByChannel(resolved.slice(resolved.indexOf("function installPassthrough")));
  assert.equal(dispatched.size, readRouteTable(main).size + [...main.matchAll(/ipcMain\.on\(/g)].length, "every route and one-way handler was read");
  for (const [channel, action] of Object.entries(ROUTE_ACTIONS)) {
    assert.deepEqual(dispatched.get(channel), action === null ? [] : [action], channel);
  }
  assert.equal(dispatched.size, Object.keys(ROUTE_ACTIONS).length);
});
